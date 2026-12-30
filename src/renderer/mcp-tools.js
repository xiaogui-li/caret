// MCP 工具在渲染进程中的实现：直接操作当前窗口里的真实标签页与侧边栏
// 由 app.js 在初始化时通过 createMcpHandler(ctx) 注入编辑器能力
import { EditorSelection } from '@codemirror/state';
import { LANGUAGE_KEYS, getLanguageInfo } from './languages.js';
import mcpToolsPkg from '../mcp/tools.js';

const RUN_ACTIONS = (mcpToolsPkg && mcpToolsPkg.RUN_ACTIONS) || [];
const ENCODINGS = ['UTF-8', 'UTF-8 BOM', 'GB18030', 'GBK', 'UTF-16LE', 'UTF-16BE', 'Big5', 'ISO-8859-1', 'Windows-1252'];
const EOLS = ['LF', 'CRLF', 'CR'];
const CONTENT_LIMIT = 20000;
const MAX_REPLACEMENTS = 5000;

const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff', '.psd', '.icns',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.rar', '.7z', '.tar', '.dmg', '.pkg', '.iso',
  '.mp3', '.mp4', '.mov', '.avi', '.mkv', '.wav', '.flac', '.ogg', '.webm',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.so', '.dylib', '.dll', '.exe', '.o', '.a', '.class', '.jar', '.wasm', '.node', '.bin', '.dat', '.db', '.sqlite', '.lockb'
]);

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '.idea', '.vscode', '__pycache__', '.cache', 'dist', 'build', '.next', '.nuxt'
]);

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toInt(value, name) {
  const n = typeof value === 'number' ? value : parseInt(String(value), 10);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`参数 ${name} 必须是整数`);
  return n;
}

function requireString(value, name) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`参数 ${name} 必须是非空字符串`);
  return value;
}

/** 取路径的父目录，兼容 Windows 反斜杠与 POSIX 斜杠。 */
function parentDir(p) {
  const s = String(p).replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  if (i < 0) return '';
  if (/^[A-Za-z]:\/$/.test(s)) return s;
  return i === 0 ? '/' : s.slice(0, i);
}

function buildRegex(query, opts = {}) {
  const flags = 'g' + (opts.case_sensitive ? '' : 'i');
  let source = opts.regex ? query : escapeRegExp(query);
  if (opts.whole_word) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, flags);
  } catch (err) {
    throw new Error(`正则表达式无效：${err.message}`);
  }
}

function parseGlobs(text) {
  if (!text) return null;
  const parts = String(text).split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  return parts.map(glob => {
    const src = escapeRegExp(glob).replace(/\\\*/g, '.*').replace(/\\\?/g, '.');
    return new RegExp(`^${src}$`, 'i');
  });
}

export function createMcpHandler(ctx) {
  const { state, np } = ctx;

  function normalizePath(input) {
    const raw = String(input == null ? '' : input).trim();
    if (!raw) return '';
    if (typeof np.resolvePath === 'function') return np.resolvePath(raw);
    return raw;
  }

  function docFor(tab) {
    if (tab.id === state.activeId && state.view) return state.view.state.doc;
    return tab.state.doc;
  }

  function resolveTab(args) {
    const idArg = args && args.tab_id;
    if (idArg == null || idArg === '') {
      const tab = ctx.activeTab();
      if (!tab) throw new Error('当前没有活动标签页，请先使用 open_file 或 new_file 打开文件');
      return tab;
    }
    const id = Number(idArg);
    const tab = state.tabs.find(t => t.id === id);
    if (!tab) {
      const list = state.tabs.map(t => `${t.id}:${t.name}`).join('、') || '无';
      throw new Error(`找不到 id 为 ${idArg} 的标签页。当前标签页：${list}`);
    }
    return tab;
  }

  function syncAfterChange(tab) {
    if (tab.id === state.activeId) {
      ctx.updateStatus();
      ctx.updateWindowTitle();
    }
    tab.lastDirty = ctx.isDirty(tab);
    ctx.refreshTabBar();
    ctx.renderTree();
  }

  function applyToTab(tab, spec) {
    if (tab.id === state.activeId && state.view) {
      state.view.dispatch(spec);
      tab.state = state.view.state;
    } else {
      tab.state = tab.state.update(spec).state;
    }
    syncAfterChange(tab);
  }

  function tabSummary(tab) {
    const doc = docFor(tab);
    const st = tab.id === state.activeId && state.view ? state.view.state : tab.state;
    const sel = st.selection ? st.selection.main : null;
    const head = sel ? Math.min(sel.head, doc.length) : 0;
    const line = doc.lineAt(head);
    let selection = null;
    if (sel && !sel.empty) {
      const fl = doc.lineAt(sel.from);
      const tl = doc.lineAt(sel.to);
      selection = {
        from_line: fl.number,
        from_column: sel.from - fl.from + 1,
        to_line: tl.number,
        to_column: sel.to - tl.from + 1,
        text: doc.sliceString(sel.from, sel.to).slice(0, 500)
      };
    }
    return {
      id: tab.id,
      name: tab.name,
      path: tab.path,
      active: tab.id === state.activeId,
      language: tab.language,
      language_mode: tab.languageMode,
      encoding: tab.encoding,
      eol: tab.eol,
      dirty: ctx.isDirty(tab),
      lines: doc.lines,
      chars: doc.length,
      cursor: { line: line.number, column: head - line.from + 1 },
      selection
    };
  }

  function lineColAt(doc, pos) {
    const clamped = Math.max(0, Math.min(pos, doc.length));
    const line = doc.lineAt(clamped);
    return { line: line.number, column: clamped - line.from + 1 };
  }

  function posAt(doc, lineNo, colNo) {
    if (lineNo < 1 || lineNo > doc.lines) {
      throw new Error(`行号超出范围：${lineNo}（共 ${doc.lines} 行）`);
    }
    const line = doc.line(lineNo);
    const col = Math.max(1, Math.min(colNo, line.text.length + 1));
    return line.from + col - 1;
  }

  // ---------- 工具实现 ----------

  function toolGetState() {
    const active = ctx.activeTab();
    return {
      app: 'caret',
      active_tab_id: state.activeId,
      active_tab: active ? tabSummary(active) : null,
      tabs: state.tabs.map(tabSummary),
      roots: state.roots.slice(),
      editor: { theme: state.theme, wrap: state.wrap, sidebar_open: state.sidebarOpen },
      preview: ctx.getPreviewState ? ctx.getPreviewState() : { open: false, mode: 'split', visible: false, supported: false, stats: null },
      available_languages: ['auto', ...LANGUAGE_KEYS],
      available_encodings: ENCODINGS,
      available_eols: EOLS,
      note: '所有编辑类工具只修改编辑器内存中的标签页，写入磁盘请调用 save_file 或 save_all。'
    };
  }

  async function toolOpenFile(args) {
    const rawPath = requireString(args.path, 'path');
    const filePath = normalizePath(rawPath);
    const shouldActivate = args.activate !== false || !ctx.activeTab();
    const tab = await ctx.openFilePath(filePath, args.encoding || undefined, false, shouldActivate);
    if (!tab) throw new Error(`无法打开文件：${filePath}（文件不存在、无权限或读取失败）`);
    if (args.line != null) {
      gotoLineOnTab(tab, toInt(args.line, 'line'), 1);
    }
    const doc = docFor(tab);
    const content = ctx.tabDoc(tab);
    return {
      tab: tabSummary(tab),
      total_lines: doc.lines,
      truncated: content.length > CONTENT_LIMIT,
      content: content.slice(0, CONTENT_LIMIT)
    };
  }

  function toolNewFile(args) {
    const name = args.name ? String(args.name) : '未命名';
    const activate = args.activate !== false;
    const langKey = args.language ? resolveLanguageKey(String(args.language)) : null;
    const tab = ctx.addTab({ name, content: args.content == null ? '' : String(args.content) }, activate, false);
    if (langKey) applyLanguage(tab, langKey);
    return { tab: tabSummary(tab), total_lines: docFor(tab).lines };
  }

  function toolReadContent(args) {
    const tab = resolveTab(args);
    const doc = docFor(tab);
    const total = doc.lines;
    const start = args.start_line != null ? toInt(args.start_line, 'start_line') : 1;
    let end = args.end_line != null ? toInt(args.end_line, 'end_line') : total;
    if (start < 1) throw new Error('start_line 必须 >= 1');
    if (start > total) throw new Error(`start_line 超出范围：文件共 ${total} 行`);
    if (end < start) throw new Error('end_line 不能小于 start_line');
    if (end > total) end = total;
    const content = doc.sliceString(doc.line(start).from, doc.line(end).to);
    return {
      tab_id: tab.id,
      name: tab.name,
      path: tab.path,
      total_lines: total,
      start_line: start,
      end_line: end,
      dirty: ctx.isDirty(tab),
      content
    };
  }

  function toolReplaceText(args) {
    const search = requireString(args.search, 'search');
    const replace = args.replace == null ? '' : String(args.replace);
    const all = args.all !== false;
    const tab = resolveTab(args);
    const re = buildRegex(search, {
      regex: !!args.regex,
      case_sensitive: args.case_sensitive !== false,
      whole_word: !!args.whole_word
    });
    const doc = docFor(tab);
    const text = doc.toString();
    const changes = [];
    let count = 0;
    let m;
    const expandRe = args.regex ? new RegExp(re.source, re.flags.replace('g', '')) : null;
    while ((m = re.exec(text)) !== null) {
      const from = m.index;
      const to = from + m[0].length;
      const insert = args.regex ? m[0].replace(expandRe, replace) : replace;
      changes.push({ from, to, insert });
      count++;
      if (!all) break;
      if (m[0].length === 0) re.lastIndex++;
      if (count >= MAX_REPLACEMENTS) {
        throw new Error(`匹配项超过 ${MAX_REPLACEMENTS} 个，已取消替换，请使用更精确的查找内容`);
      }
    }
    if (!count) return { tab_id: tab.id, replaced: 0, dirty: ctx.isDirty(tab) };
    applyToTab(tab, { changes });
    return { tab_id: tab.id, replaced: count, dirty: ctx.isDirty(tab), lines: docFor(tab).lines };
  }

  function toolReplaceLines(args) {
    const tab = resolveTab(args);
    const doc = docFor(tab);
    const start = toInt(args.start_line, 'start_line');
    const end = toInt(args.end_line, 'end_line');
    if (start < 1) throw new Error('start_line 必须 >= 1');
    if (end < start) throw new Error('end_line 不能小于 start_line');
    if (end > doc.lines) throw new Error(`结束行超出范围：${end}（共 ${doc.lines} 行）`);
    const from = doc.line(start).from;
    const to = doc.line(end).to;
    const current = doc.sliceString(from, to);
    if (args.expected_text != null && current !== String(args.expected_text)) {
      throw new Error(`内容校验失败：第 ${start}-${end} 行当前内容与 expected_text 不一致，未做修改。当前内容：\n${current.slice(0, 500)}`);
    }
    const insert = args.text == null ? '' : String(args.text);
    applyToTab(tab, { changes: { from, to, insert } });
    const nextDoc = docFor(tab);
    const pos = lineColAt(nextDoc, from + insert.length);
    return {
      tab_id: tab.id,
      replaced_lines: [start, end],
      total_lines: nextDoc.lines,
      cursor: pos,
      dirty: ctx.isDirty(tab)
    };
  }

  function toolInsertText(args) {
    const tab = resolveTab(args);
    const doc = docFor(tab);
    const text = args.text == null ? '' : String(args.text);
    let pos;
    if (args.line == null) {
      pos = doc.length;
    } else {
      const lineNo = toInt(args.line, 'line');
      if (lineNo < 1 || lineNo > doc.lines) throw new Error(`行号超出范围：${lineNo}（共 ${doc.lines} 行）`);
      const line = doc.line(lineNo);
      const col = args.column == null ? line.text.length + 1 : toInt(args.column, 'column');
      if (col < 1 || col > line.text.length + 1) {
        throw new Error(`列号超出范围：${col}（第 ${lineNo} 行共 ${line.text.length} 列，可插入列 1..${line.text.length + 1}）`);
      }
      pos = line.from + col - 1;
    }
    const after = pos + text.length;
    applyToTab(tab, {
      changes: { from: pos, insert: text },
      selection: EditorSelection.single(after),
      scrollIntoView: true
    });
    const nextDoc = docFor(tab);
    return {
      tab_id: tab.id,
      inserted_chars: text.length,
      cursor: lineColAt(nextDoc, after),
      total_lines: nextDoc.lines,
      dirty: ctx.isDirty(tab)
    };
  }

  function toolSetSelection(args) {
    const tab = resolveTab(args);
    const doc = docFor(tab);
    const fromLine = toInt(args.from_line, 'from_line');
    const fromCol = args.from_column == null ? 1 : toInt(args.from_column, 'from_column');
    const toLine = args.to_line == null ? fromLine : toInt(args.to_line, 'to_line');
    let toCol;
    if (args.to_column != null) toCol = toInt(args.to_column, 'to_column');
    else if (args.to_line == null) toCol = fromCol;
    else toCol = doc.line(Math.min(Math.max(toLine, 1), doc.lines)).text.length + 1;
    const fromPos = posAt(doc, fromLine, fromCol);
    const toPos = posAt(doc, toLine, toCol);
    applyToTab(tab, { selection: EditorSelection.single(fromPos, toPos), scrollIntoView: true });
    return { tab_id: tab.id, selection: tabSummary(tab).selection, cursor: tabSummary(tab).cursor };
  }

  function gotoLineOnTab(tab, lineNo, colNo, scroll = true) {
    const doc = docFor(tab);
    if (lineNo < 1 || lineNo > doc.lines) throw new Error(`行号超出范围：${lineNo}（共 ${doc.lines} 行）`);
    const line = doc.line(lineNo);
    const col = Math.max(1, Math.min(colNo || 1, line.text.length + 1));
    const pos = line.from + col - 1;
    applyToTab(tab, { selection: EditorSelection.single(pos), scrollIntoView: scroll });
    return { line: line.number, column: col, line_text: line.text.slice(0, 500) };
  }

  function toolGotoLine(args) {
    const tab = resolveTab(args);
    const lineNo = toInt(args.line, 'line');
    const colNo = args.column == null ? 1 : toInt(args.column, 'column');
    const info = gotoLineOnTab(tab, lineNo, colNo, true);
    return { tab_id: tab.id, cursor: { line: info.line, column: info.column }, line_text: info.line_text, total_lines: docFor(tab).lines };
  }

  /**
   * 保存标签页到指定路径，必要时自动创建父目录并同步标签名与语言模式。
   * @author xiaogui
   * @since 2026-12-29 18:03:03
   */
  async function toolSaveFile(args) {
    const tab = resolveTab(args);
    if (args.path != null && String(args.path).trim()) {
      const target = normalizePath(args.path);
      if (target !== tab.path) {
        if (args.create_dirs !== false && typeof np.ensureDir === 'function') {
          const res = await np.ensureDir(parentDir(target));
          if (res && res.ok === false) throw new Error(`无法创建目录 ${parentDir(target)}：${res.error}`);
        }
        tab.path = target;
        const normalized = String(target).replace(/\\/g, '/');
        tab.name = normalized.slice(normalized.lastIndexOf('/') + 1) || target;
        if (tab.languageMode === 'auto') {
          tab.language = ctx.detectLanguage(tab.name);
          if (tab.id === state.activeId && state.view) {
            state.view.dispatch({ effects: state.comp.language.reconfigure(ctx.languageExtension(tab.language)) });
          } else {
            tab.state = tab.state.update({ effects: state.comp.language.reconfigure(ctx.languageExtension(tab.language)) }).state;
          }
        }
      }
    } else if (!tab.path) {
      throw new Error('未命名标签页没有文件路径，请提供 path 参数（绝对路径）后再保存');
    }
    const ok = await ctx.saveTab(tab);
    if (!ok) throw new Error(`保存失败：${tab.name}`);
    return { saved: true, tab: tabSummary(tab), size: tab.size };
  }

  async function toolSaveAll() {
    const saved = [];
    const skipped = [];
    for (const tab of state.tabs.slice()) {
      if (!ctx.isDirty(tab)) continue;
      if (!tab.path) {
        skipped.push({ tab_id: tab.id, name: tab.name, reason: '未命名标签页没有路径，请使用 save_file 并提供 path' });
        continue;
      }
      const ok = await ctx.saveTab(tab);
      if (ok) saved.push({ tab_id: tab.id, name: tab.name, path: tab.path });
      else skipped.push({ tab_id: tab.id, name: tab.name, reason: '保存失败' });
    }
    return { saved_count: saved.length, saved, skipped };
  }

  async function toolCloseTab(args) {
    const tab = resolveTab(args);
    if (ctx.isDirty(tab)) {
      if (args.save) {
        const ok = await ctx.saveTab(tab);
        if (!ok) throw new Error(`保存失败，未关闭标签页「${tab.name}」`);
      } else if (!args.discard) {
        throw new Error(`标签页「${tab.name}」有未保存的修改。请传 save: true 保存后关闭，或 discard: true 放弃修改后关闭。`);
      }
    }
    const info = { id: tab.id, name: tab.name, path: tab.path };
    ctx.removeTabs([tab]);
    const active = ctx.activeTab();
    return { closed: info, remaining: state.tabs.length, active_tab_id: state.activeId, active_tab: active ? active.name : null };
  }

  function toolActivateTab(args) {
    const id = toInt(args.tab_id, 'tab_id');
    const tab = state.tabs.find(t => t.id === id);
    if (!tab) throw new Error(`找不到 id 为 ${id} 的标签页`);
    ctx.activateTab(tab, false);
    return { active_tab_id: state.activeId, tab: tabSummary(tab) };
  }

  function toolFind(args) {
    const query = requireString(args.query, 'query');
    const scope = args.scope || 'active';
    let tabs;
    if (scope === 'all_tabs') tabs = state.tabs.slice();
    else if (scope === 'tab') tabs = [resolveTab(args)];
    else {
      const active = ctx.activeTab();
      tabs = active ? [active] : [];
    }
    if (!tabs.length) throw new Error('没有可搜索的标签页，请先打开或新建文件');
    const re = buildRegex(query, {
      regex: !!args.regex,
      case_sensitive: !!args.case_sensitive,
      whole_word: !!args.whole_word
    });
    const max = args.max_results != null ? toInt(args.max_results, 'max_results') : 200;
    const limit = Math.max(1, Math.min(max, 5000));
    const matches = [];
    let total = 0;
    let truncated = false;
    outer:
    for (const tab of tabs) {
      const doc = docFor(tab);
      const text = doc.toString();
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        total++;
        if (matches.length < limit) {
          const line = doc.lineAt(m.index);
          matches.push({
            tab_id: tab.id,
            tab_name: tab.name,
            line: line.number,
            column: m.index - line.from + 1,
            length: m[0].length,
            match: m[0],
            line_text: line.text.length > 300 ? line.text.slice(0, 300) + '…' : line.text
          });
        } else {
          truncated = true;
        }
        if (m[0].length === 0) re.lastIndex++;
        if (total > 200000) { truncated = true; break outer; }
      }
    }
    return { query, scope, total_found: total, returned: matches.length, truncated, matches };
  }

  async function toolFindInFiles(args) {
    const query = requireString(args.query, 'query');
    let root = args.path ? normalizePath(args.path) : null;
    if (!root) {
      const tab = ctx.activeTab();
      if (tab && tab.path) root = parentDir(tab.path);
      else if (state.roots.length) root = state.roots[0];
    }
    if (!root) throw new Error('未指定搜索目录，且没有已打开的文件或工作区文件夹，请提供 path');
    const first = await np.listDir(root);
    if (!Array.isArray(first)) throw new Error(`无法读取目录 ${root}：${(first && first.error) || '未知错误'}`);
    const re = buildRegex(query, {
      regex: !!args.regex,
      case_sensitive: !!args.case_sensitive,
      whole_word: !!args.whole_word
    });
    const max = args.max_results != null ? Math.max(1, Math.min(toInt(args.max_results, 'max_results'), 5000)) : 200;
    const maxFileSize = (args.max_file_size_kb != null ? Math.max(1, toInt(args.max_file_size_kb, 'max_file_size_kb')) : 1024) * 1024;
    const globs = parseGlobs(args.file_glob);
    const matches = [];
    let filesScanned = 0;
    let truncated = false;
    let dirsVisited = 0;

    const walk = async (dir, depth, preloaded) => {
      if (truncated) return;
      if (depth > 12 || dirsVisited >= 800) { truncated = true; return; }
      dirsVisited++;
      const entries = preloaded || await np.listDir(dir);
      if (!Array.isArray(entries)) return;
      const subdirs = [];
      // 先处理当前目录下的文件，再递归子目录：避免大目录树在到达文件前就触达上限
      for (const entry of entries) {
        if (truncated) return;
        if (entry.name.startsWith('.')) continue;
        if (entry.isDir) {
          if (!SKIP_DIRS.has(entry.name)) subdirs.push(entry);
          continue;
        }
        if (filesScanned >= 5000) { truncated = true; return; }
        if (entry.size > maxFileSize) continue;
        if (globs && !globs.some(rx => rx.test(entry.name))) continue;
        const extMatch = entry.name.match(/\.[^.]+$/);
        if (extMatch && BINARY_EXT.has(extMatch[0].toLowerCase())) continue;
        const doc = await np.readFile(entry.path);
        if (!doc || doc.error) continue;
        const text = doc.content || '';
        if (text.includes('\u0000')) continue;
        filesScanned++;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          re.lastIndex = 0;
          let m;
          while ((m = re.exec(lines[i])) !== null) {
            if (matches.length >= max) { truncated = true; break; }
            matches.push({
              path: entry.path,
              line: i + 1,
              column: m.index + 1,
              match: m[0],
              line_text: lines[i].length > 300 ? lines[i].slice(0, 300) + '…' : lines[i].trim()
            });
            if (m[0].length === 0) re.lastIndex++;
          }
          if (truncated) break;
        }
      }
      for (const dirEntry of subdirs) {
        if (truncated) return;
        await walk(dirEntry.path, depth + 1, null);
      }
    };
    await walk(root, 0, first);
    return { query, root, files_scanned: filesScanned, returned: matches.length, truncated, matches };
  }

  function resolveLanguageKey(input) {
    const raw = String(input || '').trim();
    if (!raw) throw new Error(`请提供语言键。可用语言：${LANGUAGE_KEYS.join(', ')}`);
    if (raw === 'auto') return 'auto';
    const norm = raw.toLowerCase();
    const key = LANGUAGE_KEYS.find(k => k === norm)
      || LANGUAGE_KEYS.find(k => getLanguageInfo(k).label.toLowerCase() === norm);
    if (!key) throw new Error(`不支持的语言：${raw}。可用语言键：${LANGUAGE_KEYS.join(', ')}`);
    return key;
  }

  function applyLanguage(tab, key) {
    ctx.setTabLanguage(tab, key, false);
    if (!(tab.id === state.activeId && state.view)) {
      tab.state = tab.state.update({ effects: state.comp.language.reconfigure(ctx.languageExtension(tab.language)) }).state;
    }
    ctx.refreshTabBar();
    ctx.updateStatus();
  }

  function toolSetLanguage(args) {
    const tab = resolveTab(args);
    const key = resolveLanguageKey(args.language);
    applyLanguage(tab, key);
    return { tab: tabSummary(tab) };
  }

  function toolSetFormat(args) {
    const tab = resolveTab(args);
    let changed = false;
    if (args.encoding != null) {
      const enc = String(args.encoding).trim();
      if (!ENCODINGS.includes(enc)) throw new Error(`不支持的编码：${enc}。可用编码：${ENCODINGS.join(', ')}`);
      tab.encoding = enc;
      changed = true;
    }
    if (args.eol != null) {
      const eol = String(args.eol).trim().toUpperCase();
      if (!EOLS.includes(eol)) throw new Error(`不支持的行尾格式：${args.eol}。可用值：${EOLS.join(', ')}`);
      tab.eol = eol;
      changed = true;
    }
    if (!changed) throw new Error('请至少提供 encoding 或 eol');
    if (tab.id === state.activeId) ctx.updateStatus();
    return { tab: tabSummary(tab), note: '编码与行尾格式将在下次保存时生效' };
  }

  async function toolAddFolder(args) {
    const dir = normalizePath(requireString(args.path, 'path'));
    const listing = await np.listDir(dir);
    if (!Array.isArray(listing)) throw new Error(`无法打开文件夹 ${dir}：${(listing && listing.error) || '目录不存在或不可读'}`);
    const clean = dir.length > 1 ? dir.replace(/\/+$/, '') : dir;
    ctx.addRootFolder(clean);
    await ctx.expandAncestors(clean, false);
    return { added: clean, roots: state.roots.slice() };
  }

  /**
   * 列出目录内容（可选递归），返回兼容 Windows 与 POSIX 分隔符的相对路径。
   * @author xiaogui
   * @since 2026-12-29 18:03:55
   */
  async function toolListDir(args) {
    let dir = args.path ? normalizePath(args.path) : null;
    if (!dir) {
      const tab = ctx.activeTab();
      if (tab && tab.path) dir = parentDir(tab.path);
      else if (state.roots.length) dir = state.roots[0];
    }
    if (!dir) throw new Error('未指定目录，且没有已打开的文件或工作区文件夹，请提供 path');
    const recursive = !!args.recursive;
    const maxDepth = args.max_depth != null ? Math.max(1, toInt(args.max_depth, 'max_depth')) : 3;
    const includeHidden = !!args.include_hidden;
    const maxEntries = args.max_entries != null ? Math.max(1, toInt(args.max_entries, 'max_entries')) : 1000;
    const entries = [];
    let truncated = false;
    const base = String(dir).replace(/\\/g, '/').replace(/\/+$/, '');
    const walk = async (d, depth) => {
      if (truncated) return;
      const list = await np.listDir(d, { includeHidden });
      if (!Array.isArray(list)) {
        if (depth === 0) throw new Error(`无法读取目录 ${d}：${(list && list.error) || '目录不存在或不可读'}`);
        return;
      }
      for (const item of list) {
        if (entries.length >= maxEntries) { truncated = true; return; }
        const relPath = String(item.path || '').replace(/\\/g, '/');
        entries.push({
          name: item.name,
          path: item.path,
          relative: relPath.startsWith(base + '/') ? relPath.slice(base.length + 1) : item.name,
          is_dir: item.isDir,
          size: item.isDir ? 0 : item.size,
          depth
        });
        if (item.isDir && recursive && depth + 1 <= maxDepth) await walk(item.path, depth + 1);
      }
    };
    await walk(dir, 0);
    return { path: dir, recursive, max_depth: recursive ? maxDepth : 0, returned: entries.length, truncated, entries };
  }

  async function toolCreateFolder(args) {
    const parent = normalizePath(requireString(args.parent, 'parent'));
    const name = String(args.name == null ? '' : args.name).trim();
    if (!name) throw new Error('请提供文件夹名称 name');
    const res = await np.mkdir(parent, name);
    if (!res || !res.ok) throw new Error(`创建文件夹失败：${(res && res.error) || '未知错误'}`);
    ctx.invalidateTreeCache(parentDir(parent));
    await ctx.expandAncestors(res.path, false);
    ctx.renderTree();
    return { created: res.path, name: res.name, relative: res.relative, existed: !!res.existed, roots: state.roots.slice() };
  }

  async function toolRunAction(args) {
    const action = String(args.action || '');
    if (!RUN_ACTIONS.includes(action)) {
      throw new Error(`不支持的命令：${action}。可用命令：${RUN_ACTIONS.join(', ')}`);
    }
    if (action.startsWith('edit:') && !ctx.activeTab()) throw new Error('当前没有活动标签页，无法执行编辑命令');
    await ctx.handleAction(action, args.payload || {});
    const tab = ctx.activeTab();
    return { ok: true, action, active_tab: tab ? tabSummary(tab) : null };
  }

  async function toolSetPreview(args) {
    const mode = args.mode;
    if (mode != null && !['split', 'only', 'off'].includes(mode)) {
      throw new Error('参数 mode 只能是 split、only 或 off');
    }
    if (args.open != null && typeof args.open !== 'boolean') {
      throw new Error('参数 open 必须是布尔值');
    }
    const active = ctx.activeTab();
    const wantsOpen = mode === 'off' ? false : (mode === 'split' || mode === 'only' ? true : args.open !== false);
    if (wantsOpen && !ctx.isMarkdownTab(active)) {
      throw new Error('当前活动标签页不是 Markdown 文档，无法打开 Markdown 预览；请先打开或新建 .md 文件');
    }
    const preview = ctx.applyPreviewOptions({ open: args.open, mode });
    const tab = ctx.activeTab();
    return {
      ok: true,
      preview,
      active_tab: tab ? tabSummary(tab) : null,
      note: preview.visible
        ? '预览已渲染在当前窗口中'
        : (preview.open ? '当前标签页不是 Markdown 文档，预览暂不显示' : '预览已关闭')
    };
  }

  function listResources() {
    return {
      resources: state.tabs.map(tab => ({
        uri: `caret://tab/${tab.id}`,
        name: tab.name,
        title: tab.path || tab.name,
        description: `${getLanguageInfo(tab.language).label} · ${ctx.isDirty(tab) ? '未保存' : '已保存'} · ${tab.path || '未命名'}`,
        mimeType: 'text/plain'
      }))
    };
  }

  function readResource(uri) {
    const s = String(uri || '');
    const m = s.match(/^notepad:\/\/tab\/(\d+)$/);
    if (!m) throw new Error(`不支持的资源 URI：${s}（可用格式：caret://tab/<id>）`);
    const tab = state.tabs.find(t => t.id === Number(m[1]));
    if (!tab) throw new Error(`找不到标签页：${m[1]}`);
    return { contents: [{ uri: s, mimeType: 'text/plain', text: ctx.tabDoc(tab) }] };
  }

  const toolMap = {
    get_state: toolGetState,
    open_file: toolOpenFile,
    new_file: toolNewFile,
    read_content: toolReadContent,
    replace_text: toolReplaceText,
    replace_lines: toolReplaceLines,
    insert_text: toolInsertText,
    set_selection: toolSetSelection,
    goto_line: toolGotoLine,
    save_file: toolSaveFile,
    save_all: toolSaveAll,
    close_tab: toolCloseTab,
    activate_tab: toolActivateTab,
    find: toolFind,
    find_in_files: toolFindInFiles,
    set_language: toolSetLanguage,
    set_format: toolSetFormat,
    add_folder: toolAddFolder,
    list_dir: toolListDir,
    create_folder: toolCreateFolder,
    set_preview: toolSetPreview,
    run_action: toolRunAction
  };

  return async function handleMcpRequest(method, params = {}) {
    switch (method) {
      case 'ping':
        return { pong: true, tabs: state.tabs.length };
      case 'tools/call': {
        const name = params && params.name;
        const fn = toolMap[name];
        if (!fn) throw new Error(`未知工具：${name}`);
        return await fn(params.arguments || {});
      }
      case 'resources/list':
        return listResources();
      case 'resources/read':
        return readResource(params && params.uri);
      default:
        throw new Error(`未知 MCP 方法：${method}`);
    }
  };
}
