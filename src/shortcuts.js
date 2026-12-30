// 可自定义快捷键定义与持久化（用户配置保存在 userData/shortcuts.json）
const fs = require('fs');
const path = require('path');

const DEFAULTS = [
  // 文件
  { id: 'file:new', label: '新建', group: '文件', accelerator: 'CmdOrCtrl+N', action: 'file:new' },
  { id: 'file:newFolder', label: '新建文件夹…', group: '文件', accelerator: 'CmdOrCtrl+Shift+N', action: 'file:newFolder' },
  { id: 'file:open', label: '打开…', group: '文件', accelerator: 'CmdOrCtrl+O', action: 'file:open' },
  { id: 'file:openFolder', label: '打开 / 添加文件夹…', group: '文件', accelerator: 'CmdOrCtrl+Shift+O', action: 'file:openFolder' },
  { id: 'file:save', label: '保存', group: '文件', accelerator: 'CmdOrCtrl+S', action: 'file:save' },
  { id: 'file:saveAs', label: '另存为…', group: '文件', accelerator: 'CmdOrCtrl+Shift+S', action: 'file:saveAs' },
  { id: 'file:saveAll', label: '全部保存', group: '文件', accelerator: 'CmdOrCtrl+Alt+S', action: 'file:saveAll' },
  { id: 'file:closeTab', label: '关闭标签页', group: '文件', accelerator: 'CmdOrCtrl+W', action: 'file:closeTab' },
  { id: 'file:closeOther', label: '关闭其他标签页', group: '文件', accelerator: 'CmdOrCtrl+Alt+W', action: 'file:closeOther' },
  { id: 'file:closeLeft', label: '关闭左侧标签页', group: '文件', accelerator: '', action: 'file:closeLeft' },
  { id: 'file:closeRight', label: '关闭右侧标签页', group: '文件', accelerator: '', action: 'file:closeRight' },
  { id: 'file:closeAll', label: '关闭全部标签页', group: '文件', accelerator: 'CmdOrCtrl+Shift+W', action: 'file:closeAll' },
  { id: 'file:closeFolder', label: '关闭所有文件夹', group: '文件', accelerator: '', action: 'file:closeFolder' },
  { id: 'file:removeRoot', label: '从侧边栏移除根目录', group: '文件', accelerator: '', action: 'file:removeRoot' },
  { id: 'file:copySelected', label: '复制选中文件', group: '文件', accelerator: 'CmdOrCtrl+Shift+C', action: 'file:copySelected' },
  { id: 'file:copySelectedTo', label: '复制文件到…', group: '文件', accelerator: '', action: 'file:copySelectedTo' },

  // 编辑
  { id: 'edit:undo', label: '撤销', group: '编辑', accelerator: 'CmdOrCtrl+Z', action: 'edit:undo' },
  { id: 'edit:redo', label: '重做', group: '编辑', accelerator: 'CmdOrCtrl+Shift+Z', action: 'edit:redo' },
  { id: 'edit:cut', label: '剪切', group: '编辑', accelerator: 'CmdOrCtrl+X', action: 'edit:cut' },
  { id: 'edit:copy', label: '复制', group: '编辑', accelerator: 'CmdOrCtrl+C', action: 'edit:copy' },
  { id: 'edit:copyAll', label: '复制全文', group: '编辑', accelerator: 'CmdOrCtrl+Alt+C', action: 'edit:copyAll' },
  { id: 'edit:paste', label: '粘贴', group: '编辑', accelerator: 'CmdOrCtrl+V', action: 'edit:paste' },
  { id: 'edit:selectAll', label: '全选', group: '编辑', accelerator: 'CmdOrCtrl+A', action: 'edit:selectAll' },
  { id: 'edit:duplicateLine', label: '复制当前行', group: '编辑', accelerator: 'CmdOrCtrl+D', action: 'edit:duplicateLine' },
  { id: 'edit:deleteLine', label: '删除当前行', group: '编辑', accelerator: 'CmdOrCtrl+Shift+K', action: 'edit:deleteLine' },
  { id: 'edit:moveLineUp', label: '上移当前行', group: '编辑', accelerator: 'CmdOrCtrl+Alt+Up', action: 'edit:moveLineUp' },
  { id: 'edit:moveLineDown', label: '下移当前行', group: '编辑', accelerator: 'CmdOrCtrl+Alt+Down', action: 'edit:moveLineDown' },
  { id: 'edit:toggleComment', label: '切换行注释', group: '编辑', accelerator: 'CmdOrCtrl+/', action: 'edit:toggleComment' },
  { id: 'edit:indent', label: '缩进', group: '编辑', accelerator: 'Tab', action: 'edit:indent' },
  { id: 'edit:unindent', label: '取消缩进', group: '编辑', accelerator: 'Shift+Tab', action: 'edit:unindent' },

  // 搜索
  { id: 'search:find', label: '查找', group: '搜索', accelerator: 'CmdOrCtrl+F', action: 'search:find', payload: { replace: false } },
  { id: 'search:replace', label: '替换', group: '搜索', accelerator: 'CmdOrCtrl+Alt+F', action: 'search:find', payload: { replace: true } },
  { id: 'search:findNext', label: '查找下一个', group: '搜索', accelerator: 'CmdOrCtrl+G', action: 'search:findNext' },
  { id: 'search:findPrev', label: '查找上一个', group: '搜索', accelerator: 'CmdOrCtrl+Shift+G', action: 'search:findPrev' },
  { id: 'search:gotoLine', label: '跳转到行…', group: '搜索', accelerator: 'CmdOrCtrl+L', action: 'search:gotoLine' },

  // 视图
  { id: 'view:toggleSidebar', label: '切换侧边栏', group: '视图', accelerator: 'CmdOrCtrl+Shift+E', action: 'view:toggleSidebar' },
  { id: 'view:expandAllTree', label: '展开全部目录', group: '视图', accelerator: '', action: 'view:expandAllTree' },
  { id: 'view:collapseAllTree', label: '折叠全部目录', group: '视图', accelerator: '', action: 'view:collapseAllTree' },
  { id: 'view:toggleWrap', label: '切换自动换行', group: '视图', accelerator: 'Alt+Z', action: 'view:toggleWrap' },
  { id: 'view:togglePreview', label: 'Markdown 预览', group: '视图', accelerator: 'CmdOrCtrl+Shift+V', action: 'view:togglePreview' },
  { id: 'view:toggleTheme', label: '切换深色 / 浅色主题', group: '视图', accelerator: 'CmdOrCtrl+Shift+T', action: 'view:toggleTheme' },
  { id: 'view:zoomIn', label: '放大', group: '视图', accelerator: 'CmdOrCtrl+=', action: 'view:zoomIn' },
  { id: 'view:zoomOut', label: '缩小', group: '视图', accelerator: 'CmdOrCtrl+-', action: 'view:zoomOut' },
  { id: 'view:zoomReset', label: '重置缩放', group: '视图', accelerator: 'CmdOrCtrl+0', action: 'view:zoomReset' },
  { id: 'view:toggleFullscreen', label: '切换全屏', group: '视图', accelerator: '', action: 'view:toggleFullscreen' },
  { id: 'view:toggleDevTools', label: '开发者工具', group: '视图', accelerator: 'Alt+CmdOrCtrl+I', action: 'view:toggleDevTools' },

  // 帮助
  { id: 'help:mcp', label: 'MCP 集成…', group: '帮助', accelerator: '', action: 'help:mcp' },
  { id: 'help:shortcutSettings', label: '快捷键设置…', group: '帮助', accelerator: '', action: 'help:shortcutSettings' },
  { id: 'help:shortcuts', label: '快捷键说明', group: '帮助', accelerator: '', action: 'help:shortcuts' }
];

function configPath(userDataDir) {
  return path.join(userDataDir, 'shortcuts.json');
}

function loadOverrides(userDataDir) {
  try {
    const data = JSON.parse(fs.readFileSync(configPath(userDataDir), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (_) {
    return {};
  }
}

function getShortcuts(userDataDir) {
  const overrides = loadOverrides(userDataDir);
  return DEFAULTS.map(def => ({
    ...def,
    defaultAccelerator: def.accelerator,
    accelerator: Object.prototype.hasOwnProperty.call(overrides, def.id) ? overrides[def.id] : def.accelerator
  }));
}

function getAccelerator(userDataDir, id) {
  const def = DEFAULTS.find(d => d.id === id);
  if (!def) return '';
  const overrides = loadOverrides(userDataDir);
  return Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : def.accelerator;
}

function setShortcut(userDataDir, id, accelerator) {
  const def = DEFAULTS.find(d => d.id === id);
  if (!def) return { ok: false, error: '未知命令' };
  const acc = typeof accelerator === 'string' ? accelerator.trim() : '';
  const all = getShortcuts(userDataDir);
  if (acc) {
    const conflict = all.find(s => s.id !== id && s.accelerator && s.accelerator.toLowerCase() === acc.toLowerCase());
    if (conflict) return { ok: false, error: `快捷键 ${acc} 已被「${conflict.label}」占用` };
  }
  const overrides = loadOverrides(userDataDir);
  if (acc === def.accelerator) delete overrides[id];
  else overrides[id] = acc;
  try {
    fs.writeFileSync(configPath(userDataDir), JSON.stringify(overrides, null, 2), 'utf8');
  } catch (err) {
    return { ok: false, error: err.message };
  }
  return { ok: true, shortcuts: getShortcuts(userDataDir) };
}

function resetShortcuts(userDataDir) {
  try { fs.unlinkSync(configPath(userDataDir)); } catch (_) { /* ignore */ }
  return getShortcuts(userDataDir);
}

module.exports = { DEFAULTS, getShortcuts, getAccelerator, setShortcut, resetShortcuts };
