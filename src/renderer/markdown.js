// Markdown 预览渲染：marked（GFM）+ DOMPurify 清洗，并在渲染后增强
// 标题锚点、任务列表勾选、代码块复制按钮、相对图片路径解析、表格滚动容器等
import { marked } from 'marked';
import DOMPurify from 'dompurify';

const MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd|mkdn|mdwn|mdtxt|mdtext)$/i;

const ALLOWED_TAGS = [
  'a', 'p', 'br', 'hr', 'strong', 'em', 'del', 's', 'code', 'pre', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'input',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'img', 'span', 'div',
  'sup', 'sub', 'kbd', 'mark', 'details', 'summary'
];

const ALLOWED_ATTR = [
  'href', 'title', 'alt', 'src', 'class', 'start', 'type', 'checked', 'disabled',
  'align', 'colspan', 'rowspan', 'open'
];

// 允许相对路径、http(s)、mailto、tel 与本地 file:（Markdown 中引用同目录图片）
const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto|tel|file):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;

const SANITIZE_CONFIG = {
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  ALLOWED_URI_REGEXP,
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['style', 'script', 'iframe', 'object', 'embed', 'form', 'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'svg', 'math'],
  FORBID_ATTR: ['style']
};

marked.setOptions({ gfm: true, breaks: false, pedantic: false });

export function isMarkdownFileName(name) {
  return MARKDOWN_EXT_RE.test(String(name || ''));
}

function decodeUriSafe(s) {
  try { return decodeURIComponent(s); } catch (_) { return s; }
}

function stripQueryHash(s) {
  const i = s.search(/[?#]/);
  return i >= 0 ? s.slice(0, i) : s;
}

/**
 * 将 baseDir 与相对路径拼接并规范化，兼容 Windows 盘符路径与 POSIX 路径。
 * @author xiaogui
 * @since 2026-12-30 09:44:35
 */
export function resolveRelativePath(baseDir, rel) {
  const base = String(baseDir || '').replace(/\\/g, '/');
  const raw = decodeUriSafe(stripQueryHash(String(rel || ''))).replace(/\\/g, '/');
  if (!raw) return base;
  const drive = base.match(/^([A-Za-z]:)/);
  let combined;
  if (/^[A-Za-z]:\//.test(raw)) combined = raw;
  else if (raw.startsWith('/')) combined = drive ? `${drive[1]}${raw}` : raw;
  else combined = base.endsWith('/') ? base + raw : `${base}/${raw}`;
  const parts = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  return drive ? parts.join('/') : '/' + parts.join('/');
}

/**
 * 将绝对路径转换为 file: URL，保留 Windows 盘符冒号以免图片加载失败。
 * @author xiaogui
 * @since 2026-12-30 09:44:38
 */
export function toFileUrl(absPath) {
  const p = String(absPath || '').replace(/\\/g, '/');
  const isWinDrive = /^[A-Za-z]:\//.test(p);
  const encoded = p.split('/').map((seg, i) => (i === 0 && isWinDrive ? seg : encodeURIComponent(seg))).join('/');
  return isWinDrive ? `file:///${encoded}` : `file://${encoded}`;
}

function resolveImageSrc(src, baseDir) {
  const s = String(src || '').trim();
  if (!s) return s;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(s)) return s; // data: / http: / https: / file: / //
  if (!baseDir) return s;
  return toFileUrl(resolveRelativePath(baseDir, s));
}

function slugify(text) {
  const base = String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return base || 'section';
}

function computeStats(source, root) {
  const text = root.textContent || '';
  const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
  const latin = (text.replace(/[\u3400-\u9fff\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length;
  return {
    words: cjk + latin,
    chars: text.replace(/\s+/g, '').length,
    lines: String(source || '').split('\n').length,
    headings: root.querySelectorAll('h1,h2,h3,h4,h5,h6').length
  };
}

// 渲染 Markdown 到容器，返回统计信息
export function renderMarkdownInto(container, source, options = {}) {
  const baseDir = options.baseDir || '';
  const text = String(source == null ? '' : source);
  const rawHtml = marked.parse(text, { gfm: true, breaks: false, async: false });
  const clean = DOMPurify.sanitize(rawHtml, SANITIZE_CONFIG);
  container.innerHTML = clean;

  if (!container.firstChild) {
    const empty = document.createElement('p');
    empty.className = 'md-empty';
    empty.textContent = '空白文档 — 在左侧输入 Markdown，这里会实时预览。';
    container.appendChild(empty);
    return { stats: computeStats(text, container), taskCount: 0, html: clean };
  }

  // 标题锚点（去重）
  const usedIds = new Map();
  container.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
    const base = slugify(h.textContent);
    let id = base;
    let n = 1;
    while (usedIds.has(id)) { n++; id = `${base}-${n}`; }
    usedIds.set(id, true);
    h.id = id;
  });

  // 图片：解析相对路径、懒加载
  container.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || '';
    if (src) {
      const resolved = resolveImageSrc(src, baseDir);
      if (resolved !== src) img.setAttribute('src', resolved);
    }
    img.setAttribute('loading', 'lazy');
    img.classList.add('md-img');
    if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
  });

  // 链接：记录原始 href，供渲染层拦截处理
  container.querySelectorAll('a').forEach(a => {
    const href = a.getAttribute('href') || '';
    a.classList.add('md-link');
    a.setAttribute('data-href', href);
    a.removeAttribute('target');
  });

  // 表格外包一层横向滚动容器
  container.querySelectorAll('table').forEach(table => {
    if (table.parentElement && table.parentElement.classList.contains('md-table-wrap')) return;
    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap';
    table.parentNode.insertBefore(wrap, table);
    wrap.appendChild(table);
  });

  // 任务列表：仅保留 checkbox，去掉 disabled 以便回写源码，标记序号
  let taskCount = 0;
  container.querySelectorAll('input').forEach(input => {
    if (String(input.getAttribute('type') || '').toLowerCase() !== 'checkbox') { input.remove(); return; }
    const li = input.closest('li');
    const checked = input.hasAttribute('checked') || input.checked;
    input.removeAttribute('disabled');
    input.removeAttribute('checked');
    input.checked = checked;
    input.defaultChecked = checked;
    input.classList.add('md-task-checkbox');
    input.dataset.taskIndex = String(taskCount++);
    if (li) {
      li.classList.add('task-item');
      if (checked) li.classList.add('task-done');
      const list = li.parentElement;
      if (list && (list.tagName === 'UL' || list.tagName === 'OL')) list.classList.add('contains-task-list');
    }
  });

  // 代码块：加语言标签与复制按钮
  container.querySelectorAll('pre').forEach(pre => {
    if (pre.parentElement && pre.parentElement.classList.contains('md-code-block')) return;
    const code = pre.querySelector('code');
    let lang = '';
    if (code) {
      const cls = Array.from(code.classList).find(c => c.startsWith('language-'));
      if (cls) lang = cls.slice('language-'.length);
    }
    const box = document.createElement('div');
    box.className = 'md-code-block';
    const head = document.createElement('div');
    head.className = 'md-code-head';
    const langEl = document.createElement('span');
    langEl.className = 'md-code-lang';
    langEl.textContent = lang || 'text';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'md-code-copy';
    copyBtn.textContent = '复制';
    copyBtn.dataset.tip = '复制代码';
    head.append(langEl, copyBtn);
    pre.parentNode.insertBefore(box, pre);
    box.append(head, pre);
  });

  return { stats: computeStats(text, container), taskCount, html: clean };
}

// 将源码中第 index 个任务列表标记（- [ ] / - [x]）翻转，返回 CodeMirror change 描述
// 跳过围栏代码块内的内容，保证序号与 marked 渲染出的 checkbox 一一对应
export function toggleTaskMarker(source, index) {
  const lines = String(source || '').split('\n');
  let offset = 0;
  let taskIdx = 0;
  let fence = null;
  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closeMatch && closeMatch[1][0] === fence[0] && closeMatch[1].length >= fence.length) fence = null;
      offset += line.length + 1;
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      offset += line.length + 1;
      continue;
    }
    const m = line.match(/^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/);
    if (m) {
      if (taskIdx === index) {
        const col = m[1].length;
        return { from: offset + col, to: offset + col + 1, insert: m[2] === ' ' ? 'x' : ' ' };
      }
      taskIdx++;
    }
    offset += line.length + 1;
  }
  return null;
}
