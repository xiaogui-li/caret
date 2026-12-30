import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
  drawSelection, dropCursor, rectangularSelection, highlightSpecialChars, placeholder } from '@codemirror/view';
import { EditorState, Compartment, EditorSelection } from '@codemirror/state';
import { defaultKeymap, history, undo, redo,
  deleteLine, moveLineUp, moveLineDown, indentLess, indentMore } from '@codemirror/commands';
import { bracketMatching, indentOnInput, foldGutter, foldKeymap, indentUnit,
  syntaxHighlighting, defaultHighlightStyle, syntaxTree } from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from '@codemirror/autocomplete';
import { highlightSelectionMatches, search, setSearchQuery,
  findNext, findPrevious, replaceNext, replaceAll, SearchQuery, gotoLine } from '@codemirror/search';
import { detectLanguage, languageExtension, getLanguageInfo, LANGUAGE_KEYS,
  SAMPLE_CODE, classifyNodeName, keywordDescription } from './languages.js';
import { lightTheme, darkTheme } from './themes.js';
import { createMcpHandler } from './mcp-tools.js';
import { renderMarkdownInto, toggleTaskMarker, resolveRelativePath } from './markdown.js';

const $ = (id) => document.getElementById(id);
const np = window.notepad || {
  platform: '',
  openFiles: async () => [],
  openFolder: async () => null,
  saveAs: async () => null,
  message: async () => 1,
  readFile: async () => ({ error: '仅桌面版支持本地文件读写' }),
  writeFile: async () => ({ ok: false, error: '仅桌面版支持保存' }),
  listDir: async () => ({ error: '仅桌面版支持目录浏览' }),
  mkdir: async () => ({ ok: false, error: '仅桌面版支持创建文件夹' }),
  exists: async () => false,
  isDir: async () => false,
  getPendingOpenFiles: async () => [],
  onOpenFiles: () => {},
  getRecent: async () => [],
  addRecent: async () => {},
  confirmClose: () => {},
  cancelClose: () => {},
  minimizeWindow: () => {},
  maximizeWindow: () => {},
  closeWindow: () => {},
  onSystemShutdown: () => {},
  getSettings: async () => ({ autoPreserveOnExit: true }),
  saveSession: async () => ({ ok: false }),
  saveSessionSync: () => ({ ok: false }),
  loadSession: async () => null,
  clearSession: async () => ({ ok: false }),
  onMenuAction: () => {},
  onCloseRequest: () => {},
  pathForFile: () => null,
  copyText: async () => false,
  pasteText: async () => '',
  copyFile: async () => ({ ok: false, error: '仅桌面版支持复制文件' }),
  hasFileInClipboard: async () => false,
  copyFileTo: async () => ({ ok: false, error: '仅桌面版支持复制文件' }),
  showInFolder: async () => false,
  openExternal: async () => false,
  startDragFile: () => {},
  getShortcuts: async () => [],
  setShortcut: async () => ({ ok: false, error: '仅桌面版支持自定义快捷键' }),
  resetShortcuts: async () => [],
  setRecordingShortcut: () => {},
  ensureDir: async () => ({ ok: true }),
  resolvePath: (p) => String(p == null ? '' : p),
  mcpInfo: async () => null,
  onMcpRequest: () => {}
};

const IS_WIN = np.platform === 'win32';
const REVEAL_LABEL = IS_WIN ? '在文件资源管理器中显示' : '在 Finder 中显示';

const ENCODINGS = ['UTF-8', 'UTF-8 BOM', 'GB18030', 'GBK', 'UTF-16LE', 'UTF-16BE', 'Big5', 'ISO-8859-1', 'Windows-1252'];
const EOLS = ['LF', 'CRLF', 'CR'];

const state = {
  tabs: [],
  activeId: null,
  view: null,
  theme: 'dark',
  wrap: false,
  fontSize: 13,
  sidebarOpen: true,
  roots: [],
  treeCache: new Map(),
  expanded: new Set(),
  treeFilter: '',
  activeTreePath: null,
  selectedTreePath: null,
  treeActive: false,
  mkdirTarget: null,
  shortcuts: [],
  recordingShortcut: null,
  autoPreserveOnExit: true,
  seq: 1,
  search: { caseSensitive: false, word: false, regex: false },
  preview: {
    open: false,
    mode: 'split',
    widthPx: null,
    lastTabId: null,
    lastStats: null,
    renderTimer: null
  },
  comp: {
    theme: new Compartment(),
    language: new Compartment(),
    wrap: new Compartment(),
    font: new Compartment()
  }
};

// 对话框调用统一入口（自检时可替换内部实现）
let messageImpl = null;
function askMessage(options) {
  return messageImpl ? messageImpl(options) : np.message(options);
}

function activeTab() {
  return state.tabs.find(t => t.id === state.activeId) || null;
}

function tabDoc(tab) {
  if (!tab) return '';
  return tab.id === state.activeId && state.view
    ? state.view.state.doc.toString()
    : tab.state.doc.toString();
}

function isDirty(tab) {
  return !!tab && tabDoc(tab) !== tab.savedContent;
}

function baseName(p) {
  const s = String(p).replace(/\\/g, '/');
  return s.slice(s.lastIndexOf('/') + 1) || s;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function toast(msg, duration = 2200) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), duration);
}

// ---------- 会话快照（关机 / 退出保护，类似 Notepad++ 的会话备份） ----------
// 编辑期间防抖写入 userData/session/；关机、注销、退出或窗口关闭时同步落盘；
// 下次启动时还原全部标签页、未保存内容、侧边栏根目录与界面状态。

let sessionTimer = null;
let sessionAuto = true;
let sessionDiscardOnExit = false;
let sessionRestoring = false;
let sessionLastSavedAt = 0;

function normalizeDocText(s) {
  return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function tabSelection(tab) {
  const st = tab.id === state.activeId && state.view ? state.view.state : tab.state;
  const main = st && st.selection && st.selection.main;
  return main ? { anchor: main.anchor, head: main.head } : null;
}

function tabScrollTop(tab) {
  if (tab.id === state.activeId && state.view) return Math.round(state.view.scrollDOM.scrollTop || 0);
  return Math.round(tab.scrollTop || 0);
}

function buildSessionSnapshot(reason = 'auto') {
  const discardDirty = sessionDiscardOnExit;
  const active = activeTab();
  const entries = [];
  let activeIndex = 0;
  for (const tab of state.tabs) {
    const content = tabDoc(tab);
    let dirty = content !== tab.savedContent;
    if (discardDirty) dirty = false;
    // 未修改的未命名标签（空白标签）无需保存
    if (!tab.path && !dirty) continue;
    if (tab === active) activeIndex = entries.length;
    const entry = {
      name: tab.name,
      path: tab.path || null,
      encoding: tab.encoding || 'UTF-8',
      eol: tab.eol || 'LF',
      language: tab.language || 'text',
      languageMode: tab.languageMode || 'auto',
      dirty,
      selection: tabSelection(tab),
      scrollTop: tabScrollTop(tab),
      previewScroll: Math.round(tab.previewScroll || 0)
    };
    if (dirty) entry.content = content;
    entries.push(entry);
  }
  if (!entries.length) activeIndex = 0;
  return {
    version: 1,
    reason,
    savedAt: Date.now(),
    activeIndex,
    roots: state.roots.slice(),
    expanded: Array.from(state.expanded),
    theme: state.theme,
    wrap: !!state.wrap,
    fontSize: state.fontSize,
    sidebarOpen: !!state.sidebarOpen,
    preview: { open: !!state.preview.open, mode: state.preview.mode, widthPx: state.preview.widthPx || null },
    tabs: entries
  };
}

async function saveSessionNow(reason = 'auto', opts = {}) {
  clearTimeout(sessionTimer);
  sessionTimer = null;
  let snapshot;
  try { snapshot = buildSessionSnapshot(reason); } catch (_) { return null; }
  let res = null;
  try {
    if (opts.sync && typeof np.saveSessionSync === 'function') res = np.saveSessionSync(snapshot);
    else res = await np.saveSession(snapshot);
  } catch (_) { res = null; }
  if (res && res.ok) sessionLastSavedAt = res.savedAt || Date.now();
  return res;
}

function scheduleSessionSnapshot(delay = 600) {
  if (!sessionAuto || sessionRestoring) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    sessionTimer = null;
    saveSessionNow('auto').catch(() => {});
  }, delay);
}

function setSessionDiscardOnExit(value) {
  sessionDiscardOnExit = !!value;
}

async function restoreSessionFromDisk() {
  if (!np.loadSession) return { restored: false };
  let snap = null;
  try { snap = await np.loadSession(); } catch (_) { snap = null; }
  if (!snap || !Array.isArray(snap.tabs)) return { restored: false };
  sessionRestoring = true;
  try {
    // 界面偏好
    if (snap.theme === 'light' || snap.theme === 'dark') state.theme = snap.theme;
    if (typeof snap.wrap === 'boolean') state.wrap = snap.wrap;
    if (Number.isFinite(snap.fontSize)) state.fontSize = Math.min(28, Math.max(10, snap.fontSize));
    if (typeof snap.sidebarOpen === 'boolean') state.sidebarOpen = snap.sidebarOpen;
    if (snap.preview && typeof snap.preview === 'object') {
      if (typeof snap.preview.open === 'boolean') state.preview.open = snap.preview.open;
      if (snap.preview.mode === 'split' || snap.preview.mode === 'only') state.preview.mode = snap.preview.mode;
      if (Number.isFinite(snap.preview.widthPx)) state.preview.widthPx = snap.preview.widthPx;
    }
    // 侧边栏根目录与展开状态
    const roots = Array.isArray(snap.roots) ? snap.roots : [];
    for (const r of roots) {
      if (!r || state.roots.includes(r)) continue;
      let ok = false;
      try { ok = await np.isDir(r); } catch (_) { /* ignore */ }
      if (!ok) continue;
      state.roots.push(r);
      state.treeCache.delete(r);
    }
    const expanded = Array.isArray(snap.expanded) ? snap.expanded : [];
    state.expanded = new Set(expanded.filter(p => typeof p === 'string'));
    // 标签页
    const entries = snap.tabs.filter(e => e && (e.path || typeof e.content === 'string'));
    const created = [];
    let restoredDirty = 0;
    let skipped = 0;
    for (const entry of entries) {
      const restoredContent = typeof entry.content === 'string' ? normalizeDocText(entry.content) : null;
      const selection = entry.selection && Number.isFinite(entry.selection.anchor) && Number.isFinite(entry.selection.head)
        ? entry.selection : null;
      const baseExtra = {
        selection,
        scrollTop: Number.isFinite(entry.scrollTop) ? entry.scrollTop : 0,
        languageMode: entry.languageMode === 'manual' ? 'manual' : 'auto',
        language: entry.language || undefined
      };
      let tab = null;
      if (entry.path) {
        let info = null;
        try { info = await np.readFile(entry.path, entry.encoding || undefined); } catch (_) { info = null; }
        if (info && !info.error) {
          const diskContent = normalizeDocText(info.content);
          if (restoredContent !== null && restoredContent !== diskContent) {
            tab = createTabInstance({ ...info, ...baseExtra, content: restoredContent });
            tab.savedContent = diskContent; // 以磁盘内容为基准 → 还原后仍标记为未保存
            tab.size = info.size;
          } else {
            tab = createTabInstance({ ...info, ...baseExtra });
          }
          if (entry.name) tab.name = entry.name;
        } else if (restoredContent !== null) {
          // 原文件已不存在或无法读取：保留路径与未保存内容，保存时重新写入
          tab = createTabInstance({
            name: entry.name || baseName(entry.path),
            path: entry.path,
            content: restoredContent,
            encoding: entry.encoding || 'UTF-8',
            eol: entry.eol || 'LF',
            ...baseExtra
          });
          tab.savedContent = '';
        } else {
          skipped++;
          continue;
        }
      } else {
        if (restoredContent === null) { skipped++; continue; }
        tab = createTabInstance({
          name: entry.name || '未命名',
          path: null,
          content: restoredContent,
          encoding: entry.encoding || 'UTF-8',
          eol: entry.eol || 'LF',
          ...baseExtra
        });
        tab.savedContent = '';
      }
      tab.previewScroll = Math.round(entry.previewScroll || 0);
      state.tabs.push(tab);
      created.push(tab);
      if (isDirty(tab)) restoredDirty++;
    }
    if (!created.length) {
      renderTree();
      return { restored: false, skipped, roots: state.roots.length };
    }
    // 还原侧边栏目录缓存
    for (const r of state.roots) await ensureDirLoaded(r);
    for (const p of state.expanded) {
      if (findRootFor(p)) await ensureDirLoaded(p);
    }
    // 激活上次的活动标签
    const idx = Math.min(Math.max(0, Math.trunc(Number(snap.activeIndex) || 0)), created.length - 1);
    state.activeId = null;
    activateTab(created[idx], false);
    refreshTabBar();
    updateWindowTitle();
    updateStatus();
    renderTree();
    updateChrome();
    refreshPreview();
    if (restoredDirty > 0) {
      toast(`已恢复上次会话：${restoredDirty} 个未保存文件已还原`, 4200);
    } else {
      toast(`已恢复上次会话（${created.length} 个标签页）`, 3000);
    }
    return {
      restored: true,
      tabs: created.length,
      dirty: restoredDirty,
      skipped,
      roots: state.roots.length,
      reason: snap.reason || 'auto'
    };
  } finally {
    sessionRestoring = false;
  }
}

function themeExt() {
  return state.theme === 'dark' ? darkTheme : lightTheme;
}

function wrapExt() {
  return state.wrap ? [EditorView.lineWrapping] : [];
}

function fontExt() {
  return EditorView.theme({ '&': { fontSize: `${state.fontSize}px` }, '.cm-scroller': { lineHeight: '1.6' } });
}

function cmKeyFromAccelerator(acc) {
  if (!acc) return null;
  const parts = acc.split('+');
  const rawKey = parts.pop().toLowerCase();
  const named = {
    up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
    space: 'Space', enter: 'Enter', backspace: 'Backspace', escape: 'Escape', tab: 'Tab',
    delete: 'Delete', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown'
  };
  const mods = [];
  if (parts.includes('CmdOrCtrl') || parts.includes('Cmd') || parts.includes('Ctrl')) mods.push('Mod');
  if (parts.includes('Alt')) mods.push('Alt');
  if (parts.includes('Shift')) mods.push('Shift');
  const key = named[rawKey] || (rawKey.length === 1 ? rawKey : rawKey[0].toUpperCase() + rawKey.slice(1));
  return [...mods, key].join('-');
}

function configuredCmKeys() {
  const set = new Set();
  for (const s of state.shortcuts) {
    for (const acc of [s.accelerator, s.defaultAccelerator]) {
      const k = cmKeyFromAccelerator(acc);
      if (k) set.add(k.toLowerCase());
    }
  }
  return set;
}

function buildExtensions(tab) {
  const blocked = configuredCmKeys();
  const safeDefaultKeymap = defaultKeymap.filter(b =>
    !(b.key && blocked.has(b.key.toLowerCase())) && !(b.mac && blocked.has(b.mac.toLowerCase()))
  );
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightActiveLine(),
    highlightSpecialChars(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    rectangularSelection(),
    history(),
    indentOnInput(),
    indentUnit.of('    '),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    highlightSelectionMatches(),
    search({ top: true }),
    state.comp.theme.of(themeExt()),
    state.comp.language.of(languageExtension(tab.language)),
    state.comp.wrap.of(wrapExt()),
    state.comp.font.of(fontExt()),
    keymap.of([
      { key: 'Escape', run: () => { if (!$('searchPanel').hidden) { closeFind(); return true; } return false; } },
      ...closeBracketsKeymap,
      ...safeDefaultKeymap,
      ...foldKeymap,
      ...completionKeymap
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged || update.selectionSet) {
        updateStatus();
      }
      if (update.docChanged) {
        const t = activeTab();
        if (t) {
          t.state = update.state;
          const nowDirty = isDirty(t);
          if (nowDirty !== t.lastDirty) {
            t.lastDirty = nowDirty;
            refreshTabBar();
            renderTree();
            updateWindowTitle();
          }
        }
        schedulePreviewRender();
        scheduleSessionSnapshot(500);
      }
    }),
    EditorView.domEventHandlers({
      mousemove: (event, view) => { scheduleHoverInfo(event, view); return false; },
      mouseleave: () => { hideHoverInfo(); return false; }
    })
  ];
}

// ---------- UI & editor hover tooltips ----------

let uiTipTimer = null;
let hoverTimer = null;
let lastHoverKey = '';

function placeFloating(el, x, y, offset = 14) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left = x + offset;
  let top = y + offset;
  if (left + w > window.innerWidth - 8) left = x - w - offset;
  if (top + h > window.innerHeight - 34) top = y - h - offset;
  el.style.left = `${Math.max(6, left)}px`;
  el.style.top = `${Math.max(6, top)}px`;
}

function showUiTooltip(target) {
  const tip = $('uiTooltip');
  const label = target.dataset.tip;
  if (!label) return;
  tip.innerHTML = '';
  const text = document.createElement('span');
  text.textContent = label;
  tip.appendChild(text);
  if (target.dataset.shortcut) {
    const kbd = document.createElement('kbd');
    kbd.textContent = target.dataset.shortcut;
    tip.appendChild(kbd);
  }
  tip.hidden = false;
  const rect = target.getBoundingClientRect();
  placeFloating(tip, rect.left + rect.width / 2, rect.bottom + 2, 2);
  tip.style.left = `${Math.max(6, Math.min(rect.left + rect.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 6))}px`;
}

function hideUiTooltip() {
  clearTimeout(uiTipTimer);
  $('uiTooltip').hidden = true;
}

function hideHoverInfo() {
  clearTimeout(hoverTimer);
  $('hoverInfo').hidden = true;
  lastHoverKey = '';
}

function scheduleHoverInfo(event, view) {
  clearTimeout(hoverTimer);
  const x = event.clientX;
  const y = event.clientY;
  hoverTimer = setTimeout(() => showHoverInfo(x, y, view), 180);
}

function showHoverInfo(x, y, view) {
  const el = $('hoverInfo');
  const tab = activeTab();
  if (!tab || !view) { el.hidden = true; return; }
  let pos;
  try { pos = view.posAtCoords({ x, y }); } catch (_) { el.hidden = true; return; }
  if (pos == null || pos < 0) { el.hidden = true; return; }

  const line = view.state.doc.lineAt(pos);
  const col = pos - line.from;
  const wordMatch = /[\w$#@\u4e00-\u9fff-]+/g;
  let word = '';
  let from = pos;
  let to = pos;
  wordMatch.lastIndex = 0;
  let m;
  while ((m = wordMatch.exec(line.text)) !== null) {
    if (col >= m.index && col <= m.index + m[0].length) {
      word = m[0];
      from = line.from + m.index;
      to = from + word.length;
      break;
    }
  }

  const tree = syntaxTree(view.state);
  const node = tree.resolveInner(pos, -1);
  const cls = classifyNodeName(node.name);
  const desc = keywordDescription(word);
  const key = `${tab.id}:${word}:${cls.key}:${line.number}`;
  if (key === lastHoverKey && !el.hidden) {
    placeFloating(el, x, y);
    return;
  }
  lastHoverKey = key;

  el.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'hover-head';
  const wordEl = document.createElement('span');
  wordEl.className = 'hover-word';
  wordEl.textContent = word || cls.label;
  const tagEl = document.createElement('span');
  tagEl.className = 'hover-tag';
  tagEl.textContent = cls.label;
  const langEl = document.createElement('span');
  langEl.className = 'hover-lang';
  langEl.textContent = getLanguageInfo(tab.language).label;
  head.append(wordEl, tagEl, langEl);
  el.appendChild(head);

  if (desc) {
    const d = document.createElement('div');
    d.className = 'hover-desc';
    d.textContent = desc;
    el.appendChild(d);
  } else if (cls.key === 'comment') {
    const d = document.createElement('div');
    d.className = 'hover-desc';
    d.textContent = '注释内容，不会被编译器或解释器执行';
    el.appendChild(d);
  } else if (cls.key === 'string') {
    const d = document.createElement('div');
    d.className = 'hover-desc';
    d.textContent = '字符串字面量';
    el.appendChild(d);
  } else if (cls.key === 'number') {
    const d = document.createElement('div');
    d.className = 'hover-desc';
    d.textContent = '数字字面量';
    el.appendChild(d);
  }

  const meta = document.createElement('div');
  meta.className = 'hover-meta';
  if (word) {
    const text = view.state.doc.toString();
    const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g');
    const count = (text.match(re) || []).length;
    meta.textContent = `文档中出现 ${count} 次 · ${shortcutHint('search:find') || (IS_WIN ? 'Ctrl+F' : '⌘F')} 查找全部`;
  } else {
    meta.textContent = `行 ${line.number}, 列 ${col + 1}`;
  }
  el.appendChild(meta);
  el.hidden = false;
  placeFloating(el, x, y);
}

function applyPreferences() {
  if (!state.view) return;
  state.view.dispatch({
    effects: [
      state.comp.theme.reconfigure(themeExt()),
      state.comp.wrap.reconfigure(wrapExt()),
      state.comp.font.reconfigure(fontExt())
    ]
  });
}

let welcomeNode = null;

function ensureEditor() {
  if (state.view) return state.view;
  welcomeNode = $('editorWelcome');
  welcomeNode.remove();
  state.view = new EditorView({
    state: EditorState.create({ doc: '', extensions: [] }),
    parent: $('editorHost')
  });
  state.view.scrollDOM.addEventListener('scroll', () => syncPreviewScroll('editor'), { passive: true });
  return state.view;
}

function createTabInstance(info) {
  const languageMode = info.languageMode === 'manual' ? 'manual' : 'auto';
  const tab = {
    id: state.seq++,
    path: info.path || null,
    name: info.name || '未命名',
    encoding: info.encoding || 'UTF-8',
    eol: info.eol || 'LF',
    savedContent: info.content || '',
    size: info.size || (info.content ? new TextEncoder().encode(info.content).length : 0),
    mtime: info.mtime || Date.now(),
    language: languageMode === 'manual' && info.language ? info.language : detectLanguage(info.name || ''),
    languageMode,
    scrollTop: Number.isFinite(info.scrollTop) ? info.scrollTop : 0,
    previewScroll: 0
  };
  const doc = normalizeDocText(info.content);
  tab.savedContent = doc;
  let selection;
  if (info.selection && Number.isFinite(info.selection.anchor) && Number.isFinite(info.selection.head)) {
    const clamp = (n) => Math.max(0, Math.min(doc.length, Math.trunc(n)));
    selection = { anchor: clamp(info.selection.anchor), head: clamp(info.selection.head) };
  }
  tab.state = EditorState.create({ doc, extensions: buildExtensions(tab), ...(selection ? { selection } : {}) });
  tab.lastDirty = false;
  return tab;
}

function activateTab(tab, focus = true) {
  const view = ensureEditor();
  if (state.activeId === tab.id) {
    if (focus) view.focus();
    return;
  }
  const prev = activeTab();
  if (prev) {
    prev.scrollTop = view.scrollDOM.scrollTop || 0;
    prev.state = view.state;
  }
  state.activeId = tab.id;
  view.setState(tab.state);
  applyPreferences();
  const targetScroll = Number.isFinite(tab.scrollTop) ? tab.scrollTop : 0;
  if (targetScroll > 0) {
    requestAnimationFrame(() => {
      if (state.activeId === tab.id && state.view) state.view.scrollDOM.scrollTop = targetScroll;
    });
  }
  refreshTabBar();
  updateWindowTitle();
  updateStatus();
  renderTree();
  refreshPreview();
  scheduleSessionSnapshot(350);
  if (focus) view.focus();
}

function addTab(info, activate = true, focus = true) {
  const dup = info.path ? state.tabs.find(t => t.path === info.path) : null;
  if (dup) {
    if (activate) activateTab(dup, focus);
    return dup;
  }
  const tab = createTabInstance(info);
  state.tabs.push(tab);
  if (activate) activateTab(tab, focus);
  else { refreshTabBar(); renderTree(); scheduleSessionSnapshot(350); }
  return tab;
}

function refreshTabBar() {
  const bar = $('tabbar');
  bar.innerHTML = '';
  let activeEl = null;
  for (const tab of state.tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === state.activeId ? ' active' : '') + (isDirty(tab) ? ' dirty' : '');
    el.dataset.id = tab.id;
    el.title = tab.path || tab.name;

    const dot = document.createElement('span');
    dot.className = 'tab-dot';
    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = tab.name;
    const close = document.createElement('button');
    close.className = 'tab-close';
    close.textContent = '×';
    close.dataset.tip = '关闭标签页';
    close.dataset.shortcut = shortcutHint('file:closeTab') || (IS_WIN ? 'Ctrl+W' : '⌘W');
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(tab); });

    el.append(dot, label, close);
    el.addEventListener('click', () => activateTab(tab));
    el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(tab); });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      // 右键先激活该标签，使「关闭左侧/右侧/其他」以它为基准
      if (state.activeId !== tab.id) activateTab(tab, false);
      showTabMenu(tab, { left: e.clientX, top: e.clientY });
    });
    bar.appendChild(el);
    if (tab.id === state.activeId) activeEl = el;
  }
  if (activeEl && activeEl.scrollIntoView) activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const active = activeTab();
  document.querySelectorAll('[data-action="edit:undo"], [data-action="edit:redo"]').forEach(btn => {
    btn.disabled = !active;
  });
}

function updateWindowTitle() {
  const tab = activeTab();
  const dirty = isDirty(tab) ? '● ' : '';
  const title = tab ? `${dirty}${tab.name} — caret` : 'caret';
  document.title = title;
  $('windowTitle').textContent = tab ? `${dirty}${tab.name}${tab.path ? '  ·  ' + tab.path : ''}` : '未命名';
}

function updateStatus() {
  const tab = activeTab();
  if (!tab || !state.view) {
    $('statusPos').textContent = '行 1, 列 1';
    $('statusSel').textContent = '';
    $('statusEol').textContent = 'LF';
    $('statusEncoding').textContent = 'UTF-8';
    $('statusLang').textContent = '纯文本 ▾';
    $('statusSize').textContent = '';
    return;
  }
  const sel = state.view.state.selection.main;
  const line = state.view.state.doc.lineAt(sel.head);
  $('statusPos').textContent = `行 ${line.number}, 列 ${sel.head - line.from + 1}`;
  const selLen = Math.abs(sel.to - sel.from);
  $('statusSel').textContent = selLen > 0 ? `已选 ${selLen} 字符` : '';
  $('statusEol').textContent = tab.eol;
  $('statusEncoding').textContent = tab.encoding;
  $('statusLang').textContent = `${getLanguageInfo(tab.language).label} ▾`;
  $('statusSize').textContent = formatSize(tab.size);
}

function updateChrome() {
  $('app').dataset.theme = state.theme;
  $('statusTheme').textContent = state.theme === 'dark' ? '深色' : '浅色';
  $('statusWrap').textContent = `换行: ${state.wrap ? '开' : '关'}`;
  $('sidebar').classList.toggle('hidden', !state.sidebarOpen);
  document.querySelector('[data-action="view:toggleSidebar"]').classList.toggle('active', state.sidebarOpen);
  document.querySelector('[data-action="view:toggleWrap"]').classList.toggle('active', state.wrap);
  applyPreferences();
  applyPreviewLayout();
  scheduleSessionSnapshot(500);
}

// ---------- Markdown preview ----------

let suppressScrollSyncUntil = 0;
let scrollSyncSource = '';
let scrollSyncAt = 0;

function dirnameOf(p) {
  const s = String(p || '').replace(/\\/g, '/');
  const i = s.lastIndexOf('/');
  return i <= 0 ? '/' : s.slice(0, i);
}

function isMarkdownTab(tab) {
  return !!tab && tab.language === 'markdown';
}

function previewVisible() {
  return state.preview.open && isMarkdownTab(activeTab());
}

function applyPreviewLayout() {
  const pane = $('previewPane');
  const split = $('editorSplit');
  const resizer = $('previewResizer');
  if (!pane || !split) return;
  const visible = previewVisible();
  const only = visible && state.preview.mode === 'only';
  pane.hidden = !visible;
  split.classList.toggle('preview-open', visible);
  split.classList.toggle('preview-only', only);
  if (resizer) resizer.hidden = !(visible && !only);
  if (visible) pane.style.width = only || !state.preview.widthPx ? '' : `${state.preview.widthPx}px`;
  else pane.style.width = '';
  const toggleBtn = $('previewToggleBtn');
  if (toggleBtn) {
    toggleBtn.classList.toggle('active', visible);
    const hint = shortcutHint('view:togglePreview');
    if (hint) toggleBtn.dataset.shortcut = hint;
  }
  const splitBtn = $('previewSplitBtn');
  const onlyBtn = $('previewOnlyBtn');
  if (splitBtn) splitBtn.classList.toggle('on', visible && state.preview.mode === 'split');
  if (onlyBtn) onlyBtn.classList.toggle('on', visible && state.preview.mode === 'only');
  const statsEl = $('previewStats');
  if (statsEl && !visible) statsEl.textContent = '';
}

function renderPreview() {
  const tab = activeTab();
  const content = $('previewContent');
  const body = $('previewBody');
  if (!content || !body) return null;
  if (!previewVisible() || !tab) return null;
  const tabChanged = state.preview.lastTabId !== tab.id;
  state.preview.lastTabId = tab.id;
  const prevScroll = tabChanged ? (tab.previewScroll || 0) : body.scrollTop;
  const doc = tabDoc(tab);
  let result;
  try {
    result = renderMarkdownInto(content, doc, { baseDir: tab.path ? dirnameOf(tab.path) : '' });
  } catch (err) {
    content.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'md-empty';
    p.textContent = `渲染失败：${err.message}`;
    content.appendChild(p);
    return null;
  }
  suppressScrollSyncUntil = Date.now() + 140;
  body.scrollTop = prevScroll;
  tab.previewScroll = body.scrollTop;
  const stats = result.stats;
  const statsEl = $('previewStats');
  if (statsEl) statsEl.textContent = `${stats.words} 字 · ${stats.lines} 行 · ${stats.headings} 个标题`;
  state.preview.lastStats = stats;
  return result;
}

function refreshPreview(opts = {}) {
  applyPreviewLayout();
  scheduleSessionSnapshot(400);
  if (previewVisible()) {
    if (opts.resetScroll) {
      const t = activeTab();
      if (t) t.previewScroll = 0;
    }
    return renderPreview();
  }
  state.preview.lastTabId = null;
  state.preview.lastStats = null;
  return null;
}

function schedulePreviewRender() {
  if (!previewVisible()) return;
  clearTimeout(state.preview.renderTimer);
  state.preview.renderTimer = setTimeout(() => {
    state.preview.renderTimer = null;
    renderPreview();
  }, 140);
}

function togglePreview(force) {
  const tab = activeTab();
  if (!isMarkdownTab(tab)) {
    toast('Markdown 预览仅支持 Markdown 文档（.md / .markdown 等）');
    return false;
  }
  const next = typeof force === 'boolean' ? force : !state.preview.open;
  state.preview.open = next;
  refreshPreview();
  if (!next && state.view) state.view.focus();
  return true;
}

function setPreviewMode(mode) {
  if (mode !== 'split' && mode !== 'only') return false;
  if (!isMarkdownTab(activeTab())) {
    toast('Markdown 预览仅支持 Markdown 文档');
    return false;
  }
  state.preview.mode = mode;
  state.preview.open = true;
  refreshPreview();
  if (state.view) {
    if (mode === 'only') state.view.contentDOM.blur();
    else state.view.requestMeasure();
  }
  return true;
}

// 供 MCP 工具 set_preview 使用：合并 open / mode 选项并返回当前预览状态
function applyPreviewOptions(options = {}) {
  const mode = options.mode;
  if (mode === 'off') {
    state.preview.open = false;
  } else if (mode === 'split' || mode === 'only') {
    state.preview.mode = mode;
    state.preview.open = true;
  } else if (options.open === true) {
    state.preview.open = true;
  } else if (options.open === false) {
    state.preview.open = false;
  }
  refreshPreview();
  const tab = activeTab();
  return {
    open: state.preview.open,
    mode: state.preview.mode,
    visible: previewVisible(),
    supported: isMarkdownTab(tab),
    stats: state.preview.lastStats || null
  };
}

function getPreviewState() {
  const tab = activeTab();
  return {
    open: state.preview.open,
    mode: state.preview.mode,
    visible: previewVisible(),
    supported: isMarkdownTab(tab),
    stats: state.preview.lastStats || null
  };
}

function syncPreviewScroll(source) {
  if (!previewVisible() || state.preview.mode !== 'split' || !state.view) return;
  if (Date.now() < suppressScrollSyncUntil) return;
  const now = Date.now();
  if (scrollSyncSource && scrollSyncSource !== source && now - scrollSyncAt < 80) return;
  scrollSyncSource = source;
  scrollSyncAt = now;
  const body = $('previewBody');
  const scroller = state.view.scrollDOM;
  if (!body || !scroller) return;
  const maxE = scroller.scrollHeight - scroller.clientHeight;
  const maxP = body.scrollHeight - body.clientHeight;
  if (maxE <= 0 || maxP <= 0) return;
  if (source === 'editor') body.scrollTop = (scroller.scrollTop / maxE) * maxP;
  else scroller.scrollTop = (body.scrollTop / maxP) * maxE;
}

async function handlePreviewLink(href) {
  const tab = activeTab();
  const raw = String(href || '').trim();
  if (!raw) return;
  if (raw.startsWith('#')) {
    const id = decodeURIComponent(raw.slice(1));
    const target = $('previewContent') && $('previewContent').querySelector(`[id="${CSS.escape(id)}"]`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  if (/^(?:https?:\/\/|mailto:)/i.test(raw)) {
    const ok = await np.openExternal(raw);
    if (!ok) toast('无法打开外部链接');
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) { toast('不支持的链接类型'); return; }
  const [beforeHash, hash] = raw.split('#');
  const pathPart = beforeHash.split('?')[0];
  if (!pathPart) return;
  const baseDir = tab && tab.path ? dirnameOf(tab.path) : '';
  const targetPath = resolveRelativePath(baseDir, pathPart);
  let exists = false;
  try { exists = await np.exists(targetPath); } catch (_) { /* ignore */ }
  if (!exists) { toast(`找不到文件：${targetPath}`); return; }
  let isDir = false;
  try { isDir = await np.isDir(targetPath); } catch (_) { /* ignore */ }
  if (isDir) { addRootFolder(targetPath); toast('已添加文件夹到侧边栏'); return; }
  const opened = await openFilePath(targetPath);
  if (opened && hash) {
    const id = decodeURIComponent(hash);
    const target = $('previewContent') && $('previewContent').querySelector(`[id="${CSS.escape(id)}"]`);
    if (target) target.scrollIntoView({ block: 'start' });
  }
}

async function openFilePath(filePath, encoding, focus = true, activate = true) {
  try {
    const info = await np.readFile(filePath, encoding);
    if (info.error) { toast(`无法打开：${info.error}`); return null; }
    const tab = addTab(info, activate, focus);
    await np.addRecent(filePath);
    await expandAncestors(filePath);
    return tab;
  } catch (err) {
    toast(`打开失败：${err.message}`);
    return null;
  }
}

async function openFilesDialog() {
  const docs = await np.openFiles();
  for (const doc of docs) {
    if (doc.error) { toast(`无法打开 ${baseName(doc.path)}：${doc.error}`); continue; }
    addTab(doc);
    await np.addRecent(doc.path);
  }
}

// 由系统交给应用打开的文件 / 文件夹（macOS open-file / Windows 打开方式 / 命令行参数）
async function openSystemPaths(paths) {
  const list = (paths || []).filter(Boolean);
  if (!list.length) return;
  // 当前只有未修改的空白「未命名」标签时，打开外部文件后把它移除，避免留下空标签
  const blank = state.tabs.length === 1 && !state.tabs[0].path && !isDirty(state.tabs[0]) && tabDoc(state.tabs[0]).length === 0
    ? state.tabs[0]
    : null;
  let openedFiles = 0;
  for (const p of list) {
    let isDir = false;
    try { isDir = await np.isDir(p); } catch (_) { /* ignore */ }
    if (isDir) {
      addRootFolder(p);
      continue;
    }
    const tab = await openFilePath(p);
    if (tab) openedFiles++;
  }
  // 只有确实打开了文件时才移除空白标签；仅添加文件夹时保留空白标签以便继续编辑
  if (blank && openedFiles > 0 && state.tabs.includes(blank)) removeTabs([blank]);
}

async function saveTab(tab, forceSaveAs = false) {
  if (!tab) return false;
  if (!tab.path || forceSaveAs) {
    const p = await np.saveAs(tab.name === '未命名' ? 'Untitled.txt' : tab.name);
    if (!p) return false;
    tab.path = p;
    tab.name = baseName(p);
    if (tab.languageMode === 'auto') {
      tab.language = detectLanguage(tab.name);
      if (state.view) state.view.dispatch({ effects: state.comp.language.reconfigure(languageExtension(tab.language)) });
    }
    await np.addRecent(p);
  }
  const content = tabDoc(tab);
  if (tab.id === state.activeId && state.view) tab.state = state.view.state;
  const res = await np.writeFile({ filePath: tab.path, content, encoding: tab.encoding, eol: tab.eol });
  if (!res.ok) { toast(`保存失败：${res.error}`); return false; }
  tab.savedContent = content;
  tab.size = res.size;
  tab.mtime = res.mtime;
  tab.lastDirty = false;
  // 刷新侧边栏目录缓存，让新保存的文件与大小即时同步
  if (state.roots.length) {
    for (const key of Array.from(state.treeCache.keys())) {
      const entries = await np.listDir(key);
      if (!entries.error) state.treeCache.set(key, entries);
      else state.treeCache.delete(key);
    }
  }
  refreshTabBar();
  updateWindowTitle();
  updateStatus();
  renderTree();
  if (tab.id === state.activeId) refreshPreview();
  if (tab.id === state.activeId && state.view) state.view.focus();
  scheduleSessionSnapshot(250);
  toast(`已保存 ${tab.name}`);
  return true;
}

// 从标签列表中移除指定标签（不做保存询问，调用方负责处理未保存内容）
function removeTabs(targets) {
  const ids = new Set(targets.map(t => t.id));
  if (!ids.size) return;
  const activeIdx = state.tabs.findIndex(t => t.id === state.activeId);
  const activeClosed = ids.has(state.activeId);
  const remaining = state.tabs.filter(t => !ids.has(t.id));
  state.tabs = remaining;
  if (!remaining.length) {
    state.activeId = null;
    if (state.view) {
      state.view.destroy();
      state.view = null;
    }
    $('editorHost').innerHTML = '';
    if (welcomeNode) $('editorHost').appendChild(welcomeNode);
    refreshTabBar();
    updateWindowTitle();
    updateStatus();
    renderTree();
    state.preview.lastTabId = null;
    state.preview.lastStats = null;
    applyPreviewLayout();
    scheduleSessionSnapshot(300);
    return;
  }
  if (activeClosed) {
    const next = remaining[Math.min(activeIdx < 0 ? 0 : activeIdx, remaining.length - 1)];
    state.activeId = null;
    activateTab(next);
  } else {
    refreshTabBar();
    updateWindowTitle();
    updateStatus();
    renderTree();
    scheduleSessionSnapshot(300);
  }
}

// 关闭一组标签，未保存的文件会先询问是否保存；返回是否完成关闭
async function closeTabs(targets) {
  const list = (targets || []).filter(t => t && state.tabs.some(x => x.id === t.id));
  if (!list.length) return true;
  const dirty = list.filter(isDirty);
  if (dirty.length === 1) {
    const t = dirty[0];
    const choice = await askMessage({
      buttons: ['保存', '不保存', '取消'],
      defaultId: 0, cancelId: 2,
      message: `文件「${t.name}」尚未保存`,
      detail: '是否保存更改？'
    });
    if (choice === 2) return false;
    if (choice === 0) {
      const ok = await saveTab(t);
      if (!ok) return false;
    }
  } else if (dirty.length > 1) {
    const shown = dirty.slice(0, 12).map(t => `• ${t.name}`).join('\n');
    const more = dirty.length > 12 ? `\n… 以及另外 ${dirty.length - 12} 个文件` : '';
    const choice = await askMessage({
      buttons: ['全部保存', '全部不保存', '取消'],
      defaultId: 0, cancelId: 2,
      message: `有 ${dirty.length} 个文件尚未保存`,
      detail: `${shown}${more}\n\n关闭前是否保存这些更改？`
    });
    if (choice === 2) return false;
    if (choice === 0) {
      for (const t of dirty) {
        const ok = await saveTab(t);
        if (!ok) return false;
      }
    }
  }
  removeTabs(list);
  return true;
}

async function closeTab(tab) {
  if (!tab) return;
  await closeTabs([tab]);
}

function closeOtherTabs() {
  const idx = state.tabs.findIndex(t => t.id === state.activeId);
  if (idx < 0) return;
  const targets = state.tabs.filter((_, i) => i !== idx);
  if (!targets.length) { toast('没有其他标签页'); return; }
  return closeTabs(targets);
}

function closeTabsLeft() {
  const idx = state.tabs.findIndex(t => t.id === state.activeId);
  if (idx <= 0) { toast('左侧没有标签页'); return; }
  return closeTabs(state.tabs.slice(0, idx));
}

function closeTabsRight() {
  const idx = state.tabs.findIndex(t => t.id === state.activeId);
  if (idx < 0 || idx >= state.tabs.length - 1) { toast('右侧没有标签页'); return; }
  return closeTabs(state.tabs.slice(idx + 1));
}

function closeAllTabs() {
  if (!state.tabs.length) return;
  return closeTabs(state.tabs.slice());
}

function shortcutHint(id) {
  const s = state.shortcuts.find(x => x.id === id);
  if (!s || !s.accelerator) return '';
  return s.accelerator.split('+').map(p => ACC_LABELS[p] || p).join(IS_WIN ? '+' : '');
}

/**
 * 按当前平台刷新界面快捷键提示与标题栏平台标记。
 * @author xiaogui
 * @since 2026-12-30 09:47:20
 */
function applyShortcutHints() {
  $('app').dataset.platform = IS_WIN ? 'win32' : 'darwin';
  document.querySelectorAll('[data-action][data-shortcut]').forEach(btn => {
    const hint = shortcutHint(btn.dataset.action);
    if (hint) btn.dataset.shortcut = hint;
  });
  document.querySelectorAll('[data-hint-action]').forEach(el => {
    const hint = shortcutHint(el.dataset.hintAction);
    if (!hint) return;
    if (el.tagName === 'KBD') el.textContent = hint;
    else if (el.dataset.shortcut !== undefined) el.dataset.shortcut = hint;
  });
  document.querySelectorAll('[data-hint-action] kbd').forEach(kbd => {
    const hint = shortcutHint(kbd.parentElement.dataset.hintAction);
    if (hint) kbd.textContent = hint;
  });
  document.querySelectorAll('.tree-empty-sub').forEach(el => {
    const hint = shortcutHint('file:openFolder');
    if (hint) el.textContent = `或 ${hint}`;
  });
}

// 标签页右键/操作菜单
function showTabMenu(tab, pos) {
  const anchorTab = tab || activeTab();
  const idx = anchorTab ? state.tabs.findIndex(t => t.id === anchorTab.id) : state.tabs.findIndex(t => t.id === state.activeId);
  const total = state.tabs.length;
  const items = [
    { label: '关闭', hint: shortcutHint('file:closeTab'), disabled: !anchorTab, run: () => closeTab(anchorTab) },
    { label: '关闭其他标签页', hint: shortcutHint('file:closeOther'), disabled: total <= 1, run: () => closeOtherTabs() },
    { label: '关闭左侧标签页', hint: shortcutHint('file:closeLeft'), disabled: idx <= 0, run: () => closeTabsLeft() },
    { label: '关闭右侧标签页', hint: shortcutHint('file:closeRight'), disabled: idx < 0 || idx >= total - 1, run: () => closeTabsRight() },
    { sep: true },
    { label: '关闭全部标签页', hint: shortcutHint('file:closeAll'), disabled: total === 0, run: () => closeAllTabs() },
    { sep: true },
    { label: '全部保存', hint: shortcutHint('file:saveAll'), run: () => handleAction('file:saveAll') }
  ];
  if (anchorTab && anchorTab.path) {
    items.push({ sep: true });
    items.push({ label: '复制文件路径', run: async () => { await np.copyText(anchorTab.path); toast('已复制文件路径'); } });
    items.push({ label: REVEAL_LABEL, run: () => np.showInFolder(anchorTab.path) });
  }
  showDropdown(null, items, null, pos);
}

// ---------- Folder tree ----------

function treeIcon(item) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'tree-icon ' + (item.isDir ? 'folder' : 'file'));
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('fill', item.isDir ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.4');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  if (item.isDir) {
    path.setAttribute('d', 'M2.5 5.5h5l1.5 1.7h8.5v8.8H2.5z');
  } else {
    path.setAttribute('d', 'M5 3h6l4 4v10H5z M11 3v4h4');
  }
  svg.appendChild(path);
  return svg;
}

const TREE_MAX_DEPTH = 12;
const TREE_MAX_DIRS = 500;
const SEP = '/';

function parentDirOf(p) {
  const i = p.lastIndexOf(SEP);
  return i <= 0 ? p : p.slice(0, i);
}

function isUnder(child, parent) {
  return !!child && !!parent && (child === parent || child.startsWith(parent + SEP));
}

function findRootFor(filePath) {
  return state.roots.find(r => isUnder(filePath, r)) || null;
}

function matchesFilter(name) {
  return !state.treeFilter || name.toLowerCase().includes(state.treeFilter.toLowerCase());
}

async function ensureDirLoaded(dirPath) {
  if (state.treeCache.has(dirPath)) return state.treeCache.get(dirPath) || [];
  const entries = await np.listDir(dirPath);
  if (entries.error) return [];
  state.treeCache.set(dirPath, entries);
  return entries;
}

async function loadAllDirs() {
  let loaded = 0;
  const visited = new Set();
  const walk = async (dir, depth) => {
    if (depth > TREE_MAX_DEPTH || visited.has(dir)) return;
    visited.add(dir);
    const had = state.treeCache.has(dir);
    const entries = await ensureDirLoaded(dir);
    if (!had) loaded++;
    for (const e of entries) {
      if (e.isDir) await walk(e.path, depth + 1);
    }
  };
  for (const root of state.roots) await walk(root, 0);
  return loaded;
}

function subtreeHasMatch(item, depth = 0) {
  if (matchesFilter(item.name)) return true;
  if (!item.isDir || depth >= TREE_MAX_DEPTH) return false;
  const children = state.treeCache.get(item.path) || [];
  return children.some(c => subtreeHasMatch(c, depth + 1));
}

async function expandAncestors(filePath, select = true) {
  const root = findRootFor(filePath);
  if (!root) return;
  state.expanded.add(root);
  await ensureDirLoaded(root);
  let cur = root;
  const rest = filePath.slice(root.length).replace(/^\/+/, '');
  const parts = rest.split(SEP);
  parts.pop();
  for (const part of parts) {
    cur = cur + SEP + part;
    await ensureDirLoaded(cur);
    state.expanded.add(cur);
  }
  if (select) {
    state.activeTreePath = filePath;
    state.selectedTreePath = filePath;
    state.treeActive = true;
  }
  renderTree();
  scheduleSessionSnapshot(600);
}

function invalidateTreeCache(dir) {
  for (const key of Array.from(state.treeCache.keys())) {
    if (isUnder(key, dir)) state.treeCache.delete(key);
  }
}

async function expandAllTree(startDir) {
  let count = 0;
  const walk = async (dir, depth) => {
    if (depth > TREE_MAX_DEPTH || count >= TREE_MAX_DIRS) return;
    state.expanded.add(dir);
    const entries = await ensureDirLoaded(dir);
    for (const e of entries) {
      if (e.isDir) { count++; await walk(e.path, depth + 1); }
    }
  };
  if (startDir) await walk(startDir, 0);
  else for (const root of state.roots) await walk(root, 0);
  renderTree();
  scheduleSessionSnapshot(600);
  toast(`已展开 ${count} 个子目录`);
}

function collapseAllTree() {
  state.expanded.clear();
  renderTree();
  scheduleSessionSnapshot(600);
}

function addRootFolder(folder) {
  if (!folder) return;
  state.roots = state.roots.filter(r => !isUnder(r, folder));
  if (!state.roots.some(r => isUnder(folder, r))) state.roots.push(folder);
  state.treeCache.delete(folder);
  state.expanded.add(folder);
  state.activeTreePath = folder;
  state.treeActive = true;
  renderTree();
  ensureDirLoaded(folder).then(() => renderTree());
  scheduleSessionSnapshot(300);
}

function removeRootFolder(root) {
  state.roots = state.roots.filter(r => r !== root);
  invalidateTreeCache(root);
  for (const key of Array.from(state.expanded)) if (isUnder(key, root)) state.expanded.delete(key);
  if (state.activeTreePath && !findRootFor(state.activeTreePath)) {
    state.activeTreePath = null;
    state.selectedTreePath = null;
  }
  renderTree();
  scheduleSessionSnapshot(300);
  toast('已从侧边栏移除根目录');
}

function findTreeItem(filePath) {
  const root = findRootFor(filePath);
  if (!root) return null;
  if (filePath === root) return { name: baseName(root), path: root, isDir: true, isRoot: true };
  const parent = state.treeCache.get(parentDirOf(filePath)) || [];
  return parent.find(e => e.path === filePath) || null;
}

function defaultMkdirParent() {
  if (state.activeTreePath) {
    const root = findRootFor(state.activeTreePath);
    if (!root) return state.roots[0] || null;
    const item = findTreeItem(state.activeTreePath);
    if (item && item.isDir) return item.path;
    return parentDirOf(state.activeTreePath);
  }
  return state.roots[0] || null;
}

function renderTree() {
  const container = $('fileTree');
  container.innerHTML = '';
  if (!state.roots.length) {
    $('sidebarTitle').textContent = '文件夹';
    $('sidebarTitle').title = '未打开文件夹';
    $('sidebarFooter').textContent = '0 个文件';
    const empty = document.createElement('div');
    empty.className = 'tree-empty';
    empty.innerHTML = `<div class="tree-empty-icon">📁</div><div class="tree-empty-title">尚未打开文件夹</div><div class="tree-empty-sub">可打开多个文件夹，或按 ${shortcutHint('file:openFolder') || (IS_WIN ? 'Ctrl+Shift+O' : '⇧⌘O')}</div>`;
    const btn = document.createElement('button');
    btn.className = 'btn-primary';
    btn.textContent = '打开文件夹';
    btn.addEventListener('click', () => handleAction('file:openFolder'));
    empty.appendChild(btn);
    container.appendChild(empty);
    return;
  }

  $('sidebarTitle').textContent = state.roots.length > 1
    ? `文件夹 (${state.roots.length})`
    : baseName(state.roots[0]);
  $('sidebarTitle').title = state.roots.join('\n');
  let fileCount = 0;
  let dirCount = 0;

  const buildNode = (item, depth) => {
    const row = document.createElement('div');
    row.className = 'tree-item' + (item.isRoot ? ' tree-root' : '');
    row.tabIndex = 0;
    row.dataset.path = item.path;
    row.dataset.tip = item.path;
    row.dataset.kind = item.isDir ? 'dir' : 'file';
    if (item.isRoot || state.activeTreePath === item.path || state.selectedTreePath === item.path) row.classList.add('selected');
    const openTab = state.tabs.find(t => t.path === item.path);
    if (openTab) row.classList.add('open-file');
    if (openTab && isDirty(openTab)) row.classList.add('dirty');
    if (item.isDir) dirCount++; else fileCount++;

    for (let i = 0; i < depth; i++) {
      const guide = document.createElement('span');
      guide.className = 'tree-guide';
      row.appendChild(guide);
    }

    const chevron = document.createElement('span');
    chevron.className = 'tree-chevron';
    chevron.innerHTML = '<svg viewBox="0 0 20 20"><path d="M7 4l6 6-6 6"/></svg>';
    if (item.isDir) {
      chevron.classList.toggle('open', state.expanded.has(item.path) || !!state.treeFilter);
    } else {
      chevron.style.visibility = 'hidden';
    }

    const name = document.createElement('span');
    name.className = 'tree-name';
    name.textContent = item.name;
    name.title = item.path;
    row.append(chevron, treeIcon(item), name);

    if (item.isRoot) {
      const addBtn = document.createElement('button');
      addBtn.className = 'tree-root-btn';
      addBtn.textContent = '+';
      addBtn.dataset.tip = '在此根目录新建文件夹';
      addBtn.addEventListener('click', (e) => { e.stopPropagation(); openMkdirDialog(item.path); });
      const rmBtn = document.createElement('button');
      rmBtn.className = 'tree-root-btn remove';
      rmBtn.textContent = '×';
      rmBtn.dataset.tip = '从侧边栏移除此根目录';
      rmBtn.addEventListener('click', (e) => { e.stopPropagation(); removeRootFolder(item.path); });
      row.append(addBtn, rmBtn);
    }

    row.addEventListener('click', async (e) => {
      if (e.target.closest('.tree-root-btn')) return;
      state.treeActive = true;
      state.activeTreePath = item.path;
      if (item.isDir) {
        await ensureDirLoaded(item.path);
        if (state.expanded.has(item.path)) state.expanded.delete(item.path);
        else state.expanded.add(item.path);
        renderTree();
        scheduleSessionSnapshot(600);
      } else {
        state.selectedTreePath = item.path;
        renderTree();
        await openFilePath(item.path, undefined, false);
      }
    });

    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); row.click(); }
      else if (e.key === 'ArrowRight' && item.isDir && !state.expanded.has(item.path)) {
        state.expanded.add(item.path); ensureDirLoaded(item.path).then(renderTree); scheduleSessionSnapshot(600);
      } else if (e.key === 'ArrowLeft' && item.isDir && state.expanded.has(item.path)) {
        state.expanded.delete(item.path); renderTree(); scheduleSessionSnapshot(600);
      }
    });

    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      state.treeActive = true;
      state.activeTreePath = item.path;
      if (!item.isDir) state.selectedTreePath = item.path;
      renderTree();
      showTreeMenu(e, item);
    });

    if (!item.isDir) {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        state.treeActive = true;
        state.selectedTreePath = item.path;
        e.dataTransfer.effectAllowed = 'copy';
        np.startDragFile(item.path);
      });
    }

    const nodes = [row];
    if (item.isDir && (state.expanded.has(item.path) || !!state.treeFilter) && depth < TREE_MAX_DEPTH) {
      const children = state.treeCache.get(item.path) || [];
      for (const child of children) {
        if (!state.treeFilter || subtreeHasMatch(child, depth + 1)) {
          nodes.push(...buildNode(child, depth + 1));
        }
      }
    }
    return nodes;
  };

  for (const root of state.roots) {
    const rootItem = { name: baseName(root), path: root, isDir: true, isRoot: true };
    if (!state.treeFilter || subtreeHasMatch(rootItem, 0)) {
      for (const node of buildNode(rootItem, 0)) container.appendChild(node);
    }
  }
  $('sidebarFooter').textContent = `${fileCount} 个文件 · ${dirCount} 个目录`;
}

async function openFolderDialog() {
  const folders = await np.openFolder();
  const list = Array.isArray(folders) ? folders : (folders ? [folders] : []);
  for (const folder of list) addRootFolder(folder);
}

function openMkdirDialog(parentDir) {
  let target = parentDir || defaultMkdirParent();
  if (!target) {
    toast('请先打开一个文件夹');
    handleAction('file:openFolder');
    return;
  }
  state.mkdirTarget = target;
  $('mkdirParent').textContent = target;
  $('mkdirInput').value = '';
  $('mkdirModal').hidden = false;
  $('mkdirInput').focus();
}

async function commitMkdir() {
  const name = $('mkdirInput').value.trim();
  if (!name) { toast('请输入文件夹名称'); $('mkdirInput').focus(); return; }
  const parent = state.mkdirTarget;
  if (!parent) return;
  const res = await np.mkdir(parent, name);
  if (!res.ok) { toast(`创建文件夹失败：${res.error}`); $('mkdirInput').focus(); return; }
  $('mkdirModal').hidden = true;
  invalidateTreeCache(parentDirOf(parent));
  const created = res.path;
  await expandAncestors(created, false);
  state.activeTreePath = created;
  state.selectedTreePath = created;
  state.treeActive = true;
  renderTree();
  toast(`已创建文件夹 ${res.name}`);
}

// ---------- Search & replace ----------

function currentQuery() {
  const s = state.search;
  return new SearchQuery({
    search: $('findInput').value,
    replace: $('replaceInput').value,
    caseSensitive: s.caseSensitive,
    word: s.word,
    regexp: s.regex,
    literal: false
  });
}

function countMatches(query) {
  if (!query.search || !state.view) return 0;
  const text = state.view.state.doc.toString();
  try {
    if (query.regexp) {
      const re = new RegExp(query.search, query.caseSensitive ? 'g' : 'gi');
      let n = 0, m;
      while ((m = re.exec(text)) !== null) {
        n++;
        if (m[0].length === 0) re.lastIndex++;
      }
      return n;
    }
    const hay = query.caseSensitive ? text : text.toLowerCase();
    const needle = query.caseSensitive ? query.search : query.search.toLowerCase();
    let pos = 0, n = 0;
    const isWordChar = (ch) => /[\w\u4e00-\u9fff]/.test(ch || '');
    while ((pos = hay.indexOf(needle, pos)) !== -1) {
      if (!query.word || (!isWordChar(hay[pos - 1]) && !isWordChar(hay[pos + needle.length]))) n++;
      pos += Math.max(needle.length, 1);
    }
    return n;
  } catch (_) {
    return -1;
  }
}

function applySearchQuery(focusEditor = false) {
  if (!state.view) return;
  const q = currentQuery();
  state.view.dispatch({ effects: setSearchQuery.of(q) });
  const n = countMatches(q);
  $('matchCount').textContent = n < 0 ? '正则无效' : `${n} 处`;
  $('matchCount').style.color = n < 0 ? 'var(--danger)' : '';
  if (q.search && n > 0) {
    if (focusEditor) findNext(state.view);
  }
}

function openFind(withReplace = false) {
  const panel = $('searchPanel');
  panel.hidden = false;
  $('replaceRow').hidden = !withReplace;
  const sel = state.view && state.view.state.selection.main;
  if (sel && !sel.empty && !$('findInput').value) {
    const text = state.view.state.doc.sliceString(sel.from, sel.to);
    if (text.length < 200 && !text.includes('\n')) $('findInput').value = text;
  }
  applySearchQuery(false);
  $('findInput').focus();
  $('findInput').select();
}

function closeFind() {
  $('searchPanel').hidden = true;
  if (state.view) state.view.focus();
}

function openGoto() {
  const tab = activeTab();
  if (!tab) return;
  $('gotoModal').hidden = false;
  const input = $('gotoInput');
  input.value = '1';
  input.focus();
  input.select();
}

function commitGoto() {
  const n = parseInt($('gotoInput').value, 10);
  $('gotoModal').hidden = true;
  if (!state.view || !n || n < 1) return;
  const total = state.view.state.doc.lines;
  if (n > total) { toast(`共 ${total} 行`); return; }
  gotoLine(state.view, n);
  state.view.focus();
}

// ---------- Dropdowns ----------

function showDropdown(anchor, items, selected, pos) {
  const dd = $('dropdown');
  dd.innerHTML = '';
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement('div');
      sep.className = 'dropdown-sep';
      dd.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.className = 'dropdown-item' + (item.value === selected ? ' active' : '') + (item.disabled ? ' disabled' : '');
    const label = document.createElement('span');
    label.textContent = item.label;
    btn.appendChild(label);
    if (item.hint) {
      const hint = document.createElement('span');
      hint.className = 'dropdown-hint';
      hint.textContent = item.hint;
      btn.appendChild(hint);
    }
    if (item.value === selected) {
      const check = document.createElement('span');
      check.className = 'check';
      check.textContent = '✓';
      btn.appendChild(check);
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (item.disabled) return;
      dd.hidden = true;
      item.run();
    });
    dd.appendChild(btn);
  }
  const rect = pos || anchor.getBoundingClientRect();
  dd.hidden = false;
  const h = dd.offsetHeight;
  const w = dd.offsetWidth || 190;
  dd.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - w - 8))}px`;
  dd.style.top = `${Math.max(4, Math.min((pos ? rect.top : rect.bottom + 4), window.innerHeight - h - 34))}px`;
}

async function copySelectedFile(filePath) {
  if (!filePath) { toast('请先在侧边栏选中一个文件'); return false; }
  const res = await np.copyFile(filePath);
  if (!res.ok) { toast(`复制文件失败：${res.error}`); return false; }
  toast(`已复制文件 ${baseName(filePath)}，可在${IS_WIN ? '资源管理器' : 'Finder'}中粘贴`);
  return true;
}

function showTreeMenu(event, item) {
  const pos = { left: event.clientX, top: event.clientY };
  const items = [];
  if (item.isDir) {
    items.push({ label: '在此新建文件夹…', run: () => openMkdirDialog(item.path) });
    items.push({ label: '展开全部子目录', run: () => expandAllTree(item.path) });
    items.push({ label: '折叠此目录', run: () => { state.expanded.delete(item.path); renderTree(); } });
    items.push({ sep: true });
    items.push({ label: '复制文件夹路径', run: async () => {
      await np.copyText(item.path);
      toast('已复制文件夹路径');
    } });
    items.push({ label: REVEAL_LABEL, run: () => np.showInFolder(item.path) });
    if (item.isRoot) {
      items.push({ sep: true });
      items.push({ label: '从侧边栏移除', run: () => removeRootFolder(item.path) });
    }
  } else {
    items.push({ label: `复制文件 (${shortcutHint('edit:copy') || (IS_WIN ? 'Ctrl+C' : '⌘C')})`, run: () => copySelectedFile(item.path) });
    items.push({ label: '复制文件到…', run: () => handleAction('file:copySelectedTo', { path: item.path }) });
    items.push({ label: '复制文件路径', run: async () => {
      await np.copyText(item.path);
      toast('已复制文件路径');
    } });
    items.push({ sep: true });
    items.push({ label: REVEAL_LABEL, run: () => np.showInFolder(item.path) });
    items.push({ label: '在所在目录新建文件夹…', run: () => openMkdirDialog(parentDirOf(item.path)) });
  }
  showDropdown(null, items, null, pos);
}

function setTabLanguage(tab, key, insertSample = true) {
  if (!tab) return;
  const auto = key === 'auto';
  tab.languageMode = auto ? 'auto' : 'manual';
  tab.language = auto ? detectLanguage(tab.name) : key;
  if (state.view && state.activeId === tab.id) {
    state.view.dispatch({ effects: state.comp.language.reconfigure(languageExtension(tab.language)) });
    if (insertSample && tab.language !== 'text' && tabDoc(tab).length === 0 && SAMPLE_CODE[tab.language]) {
      state.view.dispatch({ changes: { from: 0, insert: SAMPLE_CODE[tab.language] } });
      toast(`已加载 ${getLanguageInfo(tab.language).label} 语法示例`);
    }
  }
  updateStatus();
  refreshTabBar();
  if (state.activeId === tab.id) refreshPreview();
  scheduleSessionSnapshot(300);
}

function openLanguageMenu(anchor) {
  const tab = activeTab();
  const current = tab ? tab.language : 'text';
  const items = [
    { label: '自动检测（按扩展名）', value: 'auto', run: () => setTabLanguage(tab, 'auto', false) },
    { sep: true }
  ];
  for (const key of LANGUAGE_KEYS) {
    items.push({
      label: getLanguageInfo(key).label,
      value: key,
      run: () => setTabLanguage(tab, key, true)
    });
  }
  showDropdown(anchor, items, tab && tab.languageMode === 'auto' ? 'auto' : current);
}

// ---------- Edit helpers ----------

function toggleComment() {
  const view = state.view;
  if (!view) return;
  const info = getLanguageInfo(activeTab().language);
  if (!info.comment) return;
  const token = info.comment;
  const isBlock = token === '/*' || token === '<!--';
  const endToken = token === '/*' ? '*/' : '-->';
  const changes = [];
  const lines = new Set();
  for (const range of view.state.selection.ranges) {
    const fromLine = view.state.doc.lineAt(range.from).number;
    const toLine = view.state.doc.lineAt(range.to).number;
    for (let n = fromLine; n <= toLine; n++) lines.add(n);
  }
  let allCommented = true;
  for (const n of lines) {
    const line = view.state.doc.line(n);
    const trimmed = line.text.trimStart();
    if (!trimmed || !trimmed.startsWith(token)) { allCommented = false; break; }
  }
  for (const n of lines) {
    const line = view.state.doc.line(n);
    const indent = line.text.match(/^\s*/)[0];
    const body = line.text.slice(indent.length);
    if (allCommented && body.startsWith(token)) {
      let rest = body.slice(token.length);
      if (isBlock && rest.trimEnd().endsWith(endToken)) rest = rest.trimEnd().slice(0, -endToken.length);
      else rest = rest.replace(new RegExp('^' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s?'), '');
      changes.push({ from: line.from, to: line.to, insert: indent + rest });
    } else if (body.trim()) {
      changes.push({ from: line.from + indent.length, to: line.from + indent.length,
        insert: isBlock ? `${token} ${body} ${endToken}` : `${token} ${body}` });
    }
  }
  if (changes.length) view.dispatch({ changes });
  view.focus();
}

function duplicateLine() {
  const view = state.view;
  if (!view) return;
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  view.dispatch({ changes: { from: line.to, insert: '\n' + line.text } });
  view.focus();
}

// ---------- Clipboard helpers ----------

function selectedText(view) {
  if (!view) return '';
  return view.state.selection.ranges
    .map(r => view.state.doc.sliceString(r.from, r.to))
    .join('\n');
}

function isTextFieldFocused() {
  const el = document.activeElement;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}

async function copySelection(view) {
  if (isTextFieldFocused()) {
    document.execCommand('copy');
    return;
  }
  const text = selectedText(view);
  if (!text) return;
  await np.copyText(text);
  if (view) view.focus();
}

// ---------- Shortcut settings ----------

const ACC_LABELS = IS_WIN ? {
  CmdOrCtrl: 'Ctrl', Cmd: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift',
  Up: '↑', Down: '↓', Left: '←', Right: '→', Space: '空格', Plus: '+',
  Enter: '↵', Backspace: '⌫', Escape: 'Esc', Tab: 'Tab', Delete: 'Del'
} : {
  CmdOrCtrl: '⌘', Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧',
  Up: '↑', Down: '↓', Left: '←', Right: '→', Space: '空格', Plus: '+',
  Enter: '↵', Backspace: '⌫', Escape: 'Esc', Tab: 'Tab', Delete: '⌫'
};

function formatAccelerator(acc) {
  if (!acc) return '未设置';
  return acc.split('+').map(p => ACC_LABELS[p] || p).join(IS_WIN ? '+' : ' ');
}

function eventToAccelerator(e) {
  const key = e.key;
  if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock'].includes(key)) return null;
  const mods = [];
  if (IS_WIN) {
    if (e.ctrlKey) mods.push('CmdOrCtrl');
  } else if (e.metaKey) mods.push('CmdOrCtrl');
  else if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  const named = {
    ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Escape: 'Escape', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Delete: 'Delete',
    Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown'
  };
  let k = named[key] || key;
  if (!/^F([1-9]|1[0-2])$/.test(k) && !mods.length) return null;
  if (/^[a-zA-Z]$/.test(k)) k = k.toUpperCase();
  if (k === '+') k = 'Plus';
  return [...mods, k].join('+');
}

let recordingShortcut = null;

function stopRecordingShortcut() {
  if (!recordingShortcut) return;
  recordingShortcut.btn.classList.remove('recording');
  recordingShortcut = null;
  np.setRecordingShortcut(false);
}

function startRecordingShortcut(id, btn) {
  stopRecordingShortcut();
  recordingShortcut = { id, btn };
  btn.classList.add('recording');
  btn.textContent = '请按键…';
  np.setRecordingShortcut(true);
}

async function applyShortcut(id, accelerator) {
  const res = await np.setShortcut(id, accelerator);
  if (!res.ok) { toast(res.error || '快捷键设置失败'); return false; }
  state.shortcuts = res.shortcuts;
  return true;
}

function renderShortcutList() {
  const container = $('shortcutList');
  container.innerHTML = '';
  const q = ($('shortcutSearch').value || '').trim().toLowerCase();
  let lastGroup = '';
  for (const s of state.shortcuts) {
    if (q && !s.label.toLowerCase().includes(q) && !s.id.toLowerCase().includes(q)
      && !(s.accelerator || '').toLowerCase().includes(q)) continue;
    if (s.group !== lastGroup) {
      const title = document.createElement('div');
      title.className = 'shortcut-group-title';
      title.textContent = s.group;
      container.appendChild(title);
      lastGroup = s.group;
    }
    const row = document.createElement('div');
    row.className = 'shortcut-row';
    const label = document.createElement('span');
    label.className = 'shortcut-label';
    label.textContent = s.label;
    label.dataset.tip = s.id;
    const controls = document.createElement('div');
    controls.className = 'shortcut-controls';
    const keyBtn = document.createElement('button');
    keyBtn.className = 'shortcut-key-btn' + (s.accelerator ? '' : ' unset');
    keyBtn.textContent = s.accelerator ? formatAccelerator(s.accelerator) : '未设置';
    keyBtn.dataset.tip = '点击录制新快捷键';
    keyBtn.addEventListener('click', () => startRecordingShortcut(s.id, keyBtn));
    const clearBtn = document.createElement('button');
    clearBtn.className = 'shortcut-clear-btn';
    clearBtn.textContent = '×';
    clearBtn.dataset.tip = '清除快捷键';
    clearBtn.addEventListener('click', async () => {
      stopRecordingShortcut();
      if (await applyShortcut(s.id, '')) {
        renderShortcutList();
        toast(`已清除「${s.label}」快捷键`);
      }
    });
    controls.append(keyBtn, clearBtn);
    row.append(label, controls);
    container.appendChild(row);
  }
}

async function openShortcutSettings() {
  stopRecordingShortcut();
  try { state.shortcuts = await np.getShortcuts(); } catch (_) {}
  $('shortcutSearch').value = '';
  renderShortcutList();
  $('shortcutsModal').hidden = false;
}

function onRecordKeyDown(e) {
  if (!recordingShortcut) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape') { stopRecordingShortcut(); renderShortcutList(); return; }
  const acc = eventToAccelerator(e);
  if (!acc) return;
  const { id } = recordingShortcut;
  stopRecordingShortcut();
  applyShortcut(id, acc).then(ok => {
    renderShortcutList();
    if (ok) toast(`快捷键已更新：${formatAccelerator(acc)}`);
  });
}

// ---------- MCP 集成 ----------

async function refreshMcpInfo() {
  try { return await np.mcpInfo(); } catch (_) { return null; }
}

async function openMcpModal() {
  const modal = $('mcpModal');
  if (!modal) return;
  modal.hidden = false;
  $('mcpStatus').textContent = '正在读取…';
  $('mcpConfig').textContent = '';
  $('mcpToolList').innerHTML = '';
  $('mcpToolCount').textContent = '';
  const info = await refreshMcpInfo();
  if (!info) {
    $('mcpStatus').textContent = '无法获取 MCP 状态（仅桌面版支持）';
    return;
  }
  $('mcpStatus').innerHTML = '';
  const dot = document.createElement('span');
  dot.className = 'mcp-dot' + (info.running ? ' on' : '');
  const label = document.createElement('span');
  label.textContent = info.running
    ? `本地桥接运行中 · ${info.host}:${info.port} · v${info.version}`
    : `本地桥接未启动 · v${info.version}`;
  $('mcpStatus').append(dot, label);
  $('mcpConfig').textContent = info.configText || '';
  $('mcpToolCount').textContent = `${(info.tools || []).length} 个工具`;
  const list = $('mcpToolList');
  for (const tool of info.tools || []) {
    const chip = document.createElement('span');
    chip.className = 'mcp-tool-chip';
    chip.textContent = tool.name;
    chip.dataset.tip = tool.description || tool.name;
    chip.dataset.shortcut = 'MCP 工具';
    list.appendChild(chip);
  }
}

async function copyMcpConfig() {
  const text = $('mcpConfig').textContent || '';
  if (!text) return;
  await np.copyText(text);
  toast('已复制 MCP 配置，粘贴到 Agent 的 MCP 配置中即可');
}

// ---------- Action router ----------

async function handleAction(action, payload = {}) {
  const tab = activeTab();
  const view = state.view;
  switch (action) {
    case 'file:new':
      addTab({ name: '未命名', content: '' });
      break;
    case 'file:open':
      await openFilesDialog();
      break;
    case 'file:openPath':
      await openFilePath(payload.path);
      break;
    case 'file:openFolder':
      await openFolderDialog();
      break;
    case 'file:newFolder':
      openMkdirDialog(payload.parentDir);
      break;
    case 'file:closeFolder':
      state.roots = [];
      state.activeTreePath = null;
      state.selectedTreePath = null;
      state.treeCache.clear();
      state.expanded.clear();
      renderTree();
      scheduleSessionSnapshot(300);
      break;
    case 'file:removeRoot':
      removeRootFolder(payload.path || findRootFor(state.activeTreePath) || state.roots[0]);
      break;
    case 'file:copySelected':
      await copySelectedFile(payload.path || state.selectedTreePath || (tab && tab.path));
      break;
    case 'file:copySelectedTo': {
      const src = payload.path || state.selectedTreePath || (tab && tab.path);
      if (!src) { toast('请先在侧边栏选中一个文件'); break; }
      const res = await np.copyFileTo(src);
      if (res.canceled) break;
      if (!res.ok) { toast(`复制文件失败：${res.error}`); break; }
      toast(`已复制到 ${res.path}`);
      break;
    }
    case 'file:revealInFinder': {
      const p = payload.path || state.selectedTreePath || (tab && tab.path);
      if (p) await np.showInFolder(p);
      break;
    }
    case 'view:refreshTree':
      state.treeCache.clear();
      for (const root of state.roots) await ensureDirLoaded(root);
      renderTree();
      break;
    case 'view:expandAllTree':
      await expandAllTree(payload.path);
      break;
    case 'view:collapseAllTree':
      collapseAllTree();
      break;
    case 'file:save':
      await saveTab(tab);
      break;
    case 'file:saveAs':
      await saveTab(tab, true);
      break;
    case 'file:saveAll':
      for (const t of state.tabs) if (isDirty(t)) await saveTab(t);
      break;
    case 'file:closeTab':
      await closeTab(tab);
      break;
    case 'file:closeOther':
      await closeOtherTabs();
      break;
    case 'file:closeLeft':
      await closeTabsLeft();
      break;
    case 'file:closeRight':
      await closeTabsRight();
      break;
    case 'file:closeAll':
      await closeAllTabs();
      break;
    case 'edit:undo':
      if (view) { undo(view); view.focus(); }
      break;
    case 'edit:redo':
      if (view) { redo(view); view.focus(); }
      break;
    case 'edit:selectAll':
      if (view) {
        if (isTextFieldFocused()) document.activeElement.select();
        else { view.dispatch({ selection: EditorSelection.single(0, view.state.doc.length) }); view.focus(); }
      }
      break;
    case 'edit:copy':
      if (state.treeActive && state.selectedTreePath) {
        await copySelectedFile(state.selectedTreePath);
      } else {
        await copySelection(view);
      }
      break;
    case 'edit:copyAll':
      if (tab) {
        await np.copyText(tabDoc(tab));
        if (view) view.focus();
        toast('已复制全文');
      }
      break;
    case 'edit:cut':
      if (isTextFieldFocused()) {
        document.execCommand('cut');
      } else if (view) {
        const text = selectedText(view);
        if (text) {
          await np.copyText(text);
          const ranges = view.state.selection.ranges.slice().sort((a, b) => b.from - a.from);
          view.dispatch({ changes: ranges.map(r => ({ from: r.from, to: r.to, insert: '' })) });
          view.focus();
        }
      }
      break;
    case 'edit:duplicateLine': duplicateLine(); break;
    case 'edit:deleteLine': if (view) { deleteLine(view); view.focus(); } break;
    case 'edit:moveLineUp': if (view) { moveLineUp(view); view.focus(); } break;
    case 'edit:moveLineDown': if (view) { moveLineDown(view); view.focus(); } break;
    case 'edit:toggleComment': toggleComment(); break;
    case 'edit:indent': if (view) { indentMore(view); view.focus(); } break;
    case 'edit:unindent': if (view) { indentLess(view); view.focus(); } break;
    case 'search:find': openFind(!!payload.replace); break;
    case 'search:replace': openFind(true); break;
    case 'search:findNext': if (view) { applySearchQuery(true); } else openFind(false); break;
    case 'search:findPrev': if (view) { findPrevious(view); view.focus(); } break;
    case 'search:gotoLine': openGoto(); break;
    case 'view:toggleSidebar':
      state.sidebarOpen = !state.sidebarOpen;
      updateChrome();
      break;
    case 'view:toggleWrap':
      state.wrap = !state.wrap;
      updateChrome();
      break;
    case 'view:toggleTheme':
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      updateChrome();
      break;
    case 'view:openLanguage':
      openLanguageMenu(document.querySelector('[data-action="view:openLanguage"]'));
      break;
    case 'view:setLanguage':
      setTabLanguage(tab, payload.language || 'auto', true);
      break;
    case 'view:togglePreview':
      togglePreview();
      break;
    case 'view:previewMode':
      setPreviewMode(payload.mode || 'split');
      break;
    case 'view:refreshPreview':
      renderPreview();
      break;
    case 'view:closePreview':
      state.preview.open = false;
      refreshPreview();
      if (state.view) state.view.focus();
      break;
    case 'view:zoomIn':
      state.fontSize = Math.min(28, state.fontSize + 1);
      updateChrome();
      break;
    case 'view:zoomOut':
      state.fontSize = Math.max(10, state.fontSize - 1);
      updateChrome();
      break;
    case 'view:zoomReset':
      state.fontSize = 13;
      updateChrome();
      break;
    case 'encoding:reload': {
      if (!tab || !tab.path) { toast('当前文件尚未保存，无法重新加载'); break; }
      const saved = tab.state;
      const info = await np.readFile(tab.path, payload.encoding);
      if (info.error) { toast(`重新加载失败：${info.error}`); break; }
      tab.encoding = info.encoding;
      tab.eol = info.eol;
      const fresh = createTabInstance(info);
      tab.state = fresh.state;
      tab.savedContent = fresh.savedContent;
      tab.size = fresh.size;
      tab.lastDirty = false;
      if (state.activeId === tab.id) {
        state.view.setState(tab.state);
        applyPreferences();
        updateStatus();
        refreshPreview();
      }
      refreshTabBar();
      toast(`已以 ${tab.encoding} 重新加载`);
      break;
    }
    case 'encoding:saveAs': {
      if (!tab) break;
      tab.encoding = payload.encoding;
      await saveTab(tab);
      break;
    }
    case 'eol:set': {
      if (!tab) break;
      tab.eol = payload.eol;
      updateStatus();
      toast(`行尾格式：${tab.eol}（保存时生效）`);
      break;
    }
    case 'help:shortcuts':
    case 'help:shortcutSettings':
      await openShortcutSettings();
      break;
    case 'help:mcp':
      await openMcpModal();
      break;
    case 'session:setAutoPreserve':
      state.autoPreserveOnExit = payload.enabled !== false;
      toast(state.autoPreserveOnExit
        ? '已开启：退出 / 关机时自动保留未保存内容，下次启动恢复'
        : '已关闭：退出时将询问是否保存未保存内容', 3200);
      break;
  }
}

// ---------- Event wiring ----------

function bindEvents() {
  document.addEventListener('mouseover', (e) => {
    const target = e.target.closest('[data-tip]');
    if (!target) { hideUiTooltip(); return; }
    if (e.relatedTarget && target.contains(e.relatedTarget)) return;
    clearTimeout(uiTipTimer);
    uiTipTimer = setTimeout(() => showUiTooltip(target), 280);
  });
  document.addEventListener('mouseout', (e) => {
    const target = e.target.closest('[data-tip]');
    if (!target) return;
    if (e.relatedTarget && target.contains(e.relatedTarget)) return;
    hideUiTooltip();
  });
  document.addEventListener('mousedown', hideUiTooltip);
  window.addEventListener('scroll', () => { hideUiTooltip(); hideHoverInfo(); }, true);
  window.addEventListener('keydown', hideHoverInfo);

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (btn) handleAction(btn.dataset.action, btn.dataset.mode ? { mode: btn.dataset.mode } : {});
  });
  document.querySelectorAll('[data-window-action]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = btn.dataset.windowAction;
      if (act === 'minimize') np.minimizeWindow();
      else if (act === 'maximize') np.maximizeWindow();
      else if (act === 'close') np.closeWindow();
    });
  });

  $('sidebar').addEventListener('mousedown', (e) => {
    if (!e.target.closest('input')) state.treeActive = true;
  });
  $('editorHost').addEventListener('mousedown', () => { state.treeActive = false; });
  $('editorHost').addEventListener('focusin', () => { state.treeActive = false; });

  $('findInput').addEventListener('input', () => applySearchQuery(true));
  $('findInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (state.view) { findNext(state.view); state.view.focus(); } }
  });
  $('replaceInput').addEventListener('input', () => applySearchQuery(false));
  $('findNextBtn').addEventListener('click', () => { if (state.view) { findNext(state.view); state.view.focus(); } });
  $('findPrevBtn').addEventListener('click', () => { if (state.view) { findPrevious(state.view); state.view.focus(); } });
  $('searchClose').addEventListener('click', closeFind);
  $('replaceBtn').addEventListener('click', () => { if (state.view) { replaceNext(state.view); applySearchQuery(false); state.view.focus(); } });
  $('replaceAllBtn').addEventListener('click', () => {
    if (state.view) { const n = replaceAll(state.view); applySearchQuery(false); toast(`已替换 ${n} 处`); }
  });

  for (const [id, key] of [['optCase', 'caseSensitive'], ['optWord', 'word'], ['optRegex', 'regex']]) {
    $(id).addEventListener('click', () => {
      state.search[key] = !state.search[key];
      $(id).classList.toggle('on', state.search[key]);
      applySearchQuery(true);
      $('findInput').focus();
    });
  }

  $('statusEol').addEventListener('click', (e) => {
    const tab = activeTab();
    showDropdown(e.currentTarget, EOLS.map(eol => ({ label: eol, value: eol, run: () => handleAction('eol:set', { eol }) })), tab && tab.eol);
  });
  $('statusEncoding').addEventListener('click', (e) => {
    const tab = activeTab();
    showDropdown(e.currentTarget, ENCODINGS.map(enc => ({
      label: enc, value: enc,
      run: () => handleAction('encoding:saveAs', { encoding: enc })
    })), tab && tab.encoding);
  });
  $('statusLang').addEventListener('click', (e) => openLanguageMenu(e.currentTarget));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#dropdown') && !e.target.closest('.status-btn') && !e.target.closest('[data-action="view:openLanguage"]')) {
      $('dropdown').hidden = true;
    }
  });

  $('treeFilter').addEventListener('input', async (e) => {
    state.treeFilter = e.target.value.trim();
    if (state.treeFilter) await loadAllDirs();
    renderTree();
  });

  $('mkdirConfirm').addEventListener('click', commitMkdir);
  $('mkdirCancel').addEventListener('click', () => { $('mkdirModal').hidden = true; });
  $('mkdirInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') commitMkdir(); });

  $('fileTree').addEventListener('contextmenu', (e) => {
    if (e.target.closest('.tree-item')) return;
    e.preventDefault();
    const pos = { left: e.clientX, top: e.clientY };
    showDropdown(null, [
      { label: '新建文件夹…', run: () => openMkdirDialog(defaultMkdirParent()) },
      { label: '打开 / 添加文件夹…', run: () => handleAction('file:openFolder') },
      { sep: true },
      { label: '展开全部目录', run: () => expandAllTree() },
      { label: '折叠全部目录', run: collapseAllTree }
    ], null, pos);
  });

  // 标签栏操作菜单（右上角按钮 / 空白处右键 / 双击新建）
  const tabMenuBtn = $('tabbarMenu');
  if (tabMenuBtn) {
    tabMenuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = tabMenuBtn.getBoundingClientRect();
      showTabMenu(activeTab(), { left: r.right - 210, top: r.bottom + 4 });
    });
  }
  $('tabbar').addEventListener('contextmenu', (e) => {
    if (e.target.closest('.tab')) return;
    e.preventDefault();
    showTabMenu(activeTab(), { left: e.clientX, top: e.clientY });
  });
  $('tabbar').addEventListener('dblclick', (e) => {
    if (e.target.closest('.tab')) return;
    handleAction('file:new');
  });

  // ---------- Markdown 预览交互 ----------
  const previewContent = $('previewContent');
  const previewBody = $('previewBody');
  if (previewContent) {
    previewContent.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('.md-code-copy');
      if (copyBtn) {
        const block = copyBtn.closest('.md-code-block');
        const pre = block ? block.querySelector('pre') : null;
        const code = pre ? pre.textContent : '';
        const ok = await np.copyText(code);
        if (ok) {
          copyBtn.textContent = '已复制';
          setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = '复制'; }, 1200);
        }
        return;
      }
      const link = e.target.closest('a');
      if (link) {
        e.preventDefault();
        const href = link.getAttribute('data-href') || link.getAttribute('href') || '';
        handlePreviewLink(href);
      }
    });
    previewContent.addEventListener('change', (e) => {
      const box = e.target.closest('input.md-task-checkbox');
      if (!box) return;
      const tab = activeTab();
      if (!tab || !state.view) return;
      const idx = Number(box.dataset.taskIndex);
      const change = toggleTaskMarker(tabDoc(tab), idx);
      if (!change) { box.checked = !box.checked; return; }
      state.view.dispatch({ changes: change });
      clearTimeout(state.preview.renderTimer);
      state.preview.renderTimer = null;
      renderPreview();
    });
    // 本地图片加载失败时显示占位提示（error 事件不冒泡，用捕获阶段）
    previewContent.addEventListener('error', (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG' || img.dataset.broken) return;
      img.dataset.broken = '1';
      const span = document.createElement('span');
      span.className = 'md-img-broken';
      const alt = img.getAttribute('alt');
      span.textContent = alt ? `图片无法加载：${alt}` : '图片无法加载';
      if (img.parentNode) img.parentNode.replaceChild(span, img);
    }, true);
  }
  if (previewBody) {
    previewBody.addEventListener('scroll', () => {
      const tab = activeTab();
      if (tab) tab.previewScroll = previewBody.scrollTop;
      syncPreviewScroll('preview');
    }, { passive: true });
  }
  const previewResizer = $('previewResizer');
  if (previewResizer) {
    previewResizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      previewResizer.classList.add('dragging');
      previewResizer.setPointerCapture(e.pointerId);
      const split = $('editorSplit');
      const pane = $('previewPane');
      const rect = split.getBoundingClientRect();
      const move = (ev) => {
        const maxW = Math.max(280, rect.width - 280);
        const w = Math.max(280, Math.min(maxW, rect.right - ev.clientX));
        state.preview.widthPx = Math.round(w);
        pane.style.width = `${state.preview.widthPx}px`;
      };
      const up = () => {
        previewResizer.classList.remove('dragging');
        previewResizer.removeEventListener('pointermove', move);
        previewResizer.removeEventListener('pointerup', up);
        if (state.view) state.view.requestMeasure();
      };
      previewResizer.addEventListener('pointermove', move);
      previewResizer.addEventListener('pointerup', up);
    });
  }

  $('gotoConfirm').addEventListener('click', commitGoto);
  $('gotoCancel').addEventListener('click', () => { $('gotoModal').hidden = true; });
  $('gotoInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') commitGoto(); });
  $('shortcutsClose').addEventListener('click', () => {
    stopRecordingShortcut();
    $('shortcutsModal').hidden = true;
  });
  $('mcpClose').addEventListener('click', () => { $('mcpModal').hidden = true; });
  $('mcpCopy').addEventListener('click', copyMcpConfig);
  $('shortcutSearch').addEventListener('input', renderShortcutList);
  $('shortcutResetBtn').addEventListener('click', async () => {
    stopRecordingShortcut();
    const choice = await askMessage({
      buttons: ['恢复默认', '取消'], defaultId: 0, cancelId: 1,
      message: '将所有快捷键恢复为默认值？', detail: '自定义设置将被清除。'
    });
    if (choice !== 0) return;
    state.shortcuts = await np.resetShortcuts();
    renderShortcutList();
    toast('已恢复默认快捷键');
  });
  document.addEventListener('keydown', onRecordKeyDown, true);
  document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.hidden = true; });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      stopRecordingShortcut();
      $('gotoModal').hidden = true;
      $('shortcutsModal').hidden = true;
      $('mkdirModal').hidden = true;
      $('mcpModal').hidden = true;
      $('dropdown').hidden = true;
    }
  });

  // Sidebar resizer
  const resizer = $('resizer');
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    resizer.classList.add('dragging');
    resizer.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const w = Math.max(160, Math.min(520, ev.clientX));
      document.documentElement.style.setProperty('--sidebar-width', `${w}px`);
    };
    const up = () => {
      resizer.classList.remove('dragging');
      resizer.removeEventListener('pointermove', move);
      resizer.removeEventListener('pointerup', up);
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up);
  });

  // 关闭窗口 / 退出前同步写入最新会话快照（含未保存内容），保证关机或崩溃后可以恢复
  window.addEventListener('beforeunload', () => {
    try { saveSessionNow(sessionDiscardOnExit ? 'quit-discard' : 'close', { sync: true }); } catch (_) { /* ignore */ }
  });
  np.onSystemShutdown(() => {
    try { saveSessionNow('shutdown', { sync: true }); } catch (_) { /* ignore */ }
  });

  // 拖放文件到窗口打开（Finder / 文件资源管理器）
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    for (const file of e.dataTransfer.files) {
      const p = np.pathForFile(file);
      if (p) await openFilePath(p);
    }
  });
}

async function init() {
  applyShortcutHints();
  bindEvents();
  try { state.shortcuts = await np.getShortcuts(); } catch (_) {}
  try {
    const settings = await np.getSettings();
    if (settings && typeof settings.autoPreserveOnExit === 'boolean') state.autoPreserveOnExit = settings.autoPreserveOnExit;
  } catch (_) { /* ignore */ }
  np.onMenuAction((action, payload) => handleAction(action, payload));
  np.onCloseRequest(async (opts = {}) => {
    const dirty = state.tabs.filter(isDirty);
    // 会话快照模式（Notepad++ 风格）：退出 / 关机不弹询问，未保存内容随会话保留，下次启动还原
    const autoPreserve = opts && typeof opts.autoPreserve === 'boolean' ? opts.autoPreserve : state.autoPreserveOnExit;
    if (autoPreserve) {
      sessionDiscardOnExit = false;
      try { await saveSessionNow('quit'); } catch (_) { /* ignore */ }
      np.confirmClose();
      return;
    }
    if (!dirty.length) {
      try { await saveSessionNow('close'); } catch (_) { /* ignore */ }
      np.confirmClose();
      return;
    }
    const choice = await askMessage({
      buttons: ['全部保存', '不保存', '取消'],
      defaultId: 0, cancelId: 2,
      message: `有 ${dirty.length} 个文件尚未保存`,
      detail: '是否保存全部更改后退出？\n选择「不保存」将丢弃这些更改，未保存的临时内容不会在下次启动时恢复。'
    });
    if (choice === 2) {
      if (np.cancelClose) np.cancelClose();
      return;
    }
    if (choice === 0) {
      for (const t of dirty) {
        const ok = await saveTab(t);
        if (!ok) {
          if (np.cancelClose) np.cancelClose();
          return;
        }
      }
      try { await saveSessionNow('quit'); } catch (_) { /* ignore */ }
    } else {
      sessionDiscardOnExit = true;
      try { await saveSessionNow('quit-discard'); } catch (_) { /* ignore */ }
    }
    np.confirmClose();
  });
  // 启动时优先恢复上次会话（含关机 / 异常退出时保存的未保存内容）
  let restored = false;
  try {
    const res = await restoreSessionFromDisk();
    restored = !!(res && res.restored);
  } catch (_) { restored = false; }
  if (!restored) {
    updateChrome();
    addTab({ name: '未命名', content: '' });
  }
  refreshTabBar();
  updateStatus();
  renderTree();
  // 系统交给应用打开的文件：先注册监听，再取走启动阶段排队的路径
  np.onOpenFiles((paths) => { openSystemPaths(paths); });
  try {
    const pending = await np.getPendingOpenFiles();
    if (Array.isArray(pending) && pending.length) await openSystemPaths(pending);
  } catch (_) { /* ignore */ }
  scheduleSessionSnapshot(800);
}

const mcpHandler = createMcpHandler({
  np,
  state,
  activeTab,
  tabDoc,
  isDirty,
  saveTab,
  openFilePath,
  addTab,
  activateTab,
  removeTabs,
  refreshTabBar,
  updateWindowTitle,
  updateStatus,
  renderTree,
  expandAncestors,
  invalidateTreeCache,
  addRootFolder,
  setTabLanguage,
  handleAction,
  detectLanguage,
  languageExtension,
  getPreviewState,
  applyPreviewOptions,
  isMarkdownTab
});
np.onMcpRequest(async (method, params) => {
  try {
    return await mcpHandler(method, params);
  } finally {
    // MCP 工具修改内容后同样触发会话快照
    scheduleSessionSnapshot(250);
  }
});

init();

if (np.isSmokeTest) {
  window.__npTest = {
    handleAction, saveTab, tabDoc, activeTab, state, isDirty,
    openShortcutSettings, renderShortcutList, formatAccelerator, eventToAccelerator,
    applyShortcut, addRootFolder, expandAncestors, expandAllTree, collapseAllTree,
    ensureDirLoaded, loadAllDirs, renderTree, openMkdirDialog, commitMkdir,
    addTab, activateTab, closeTab, closeTabs, closeAllTabs, closeOtherTabs,
    closeTabsLeft, closeTabsRight, removeTabs, showTabMenu,
    openSystemPaths, openFilePath,
    openMcpModal, mcpHandler,
    togglePreview, setPreviewMode, renderPreview, refreshPreview, previewVisible,
    applyPreviewOptions, getPreviewState, handlePreviewLink, isMarkdownTab,
    flushSession: (reason, opts) => saveSessionNow(reason || 'test', opts || {}),
    restoreSession: restoreSessionFromDisk,
    buildSessionSnapshot,
    setDiscardOnExit: setSessionDiscardOnExit,
    setSessionAuto: (enabled) => {
      sessionAuto = !!enabled;
      if (!sessionAuto) { clearTimeout(sessionTimer); sessionTimer = null; }
    },
    setMessageHandler: (fn) => { messageImpl = fn; }
  };
}
