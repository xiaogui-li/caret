const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const IS_WIN = process.platform === 'win32';
const APP_NAME = 'caret.app';
const TARGET = path.join(DIST, APP_NAME);
const TARGET_WIN = path.join(DIST, 'caret-win32-x64');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

/**
 * 解析依赖的真实目录，兼容 npm 扁平布局与 pnpm 符号链接隔离布局。
 * @author xiaogui
 * @since 2026-12-30 10:22:16
 */
function packageDir(name) {
  return fs.realpathSync(path.join(ROOT, 'node_modules', name));
}

const TEMPLATE = path.join(packageDir('electron'), 'dist', 'Electron.app');

function rmrf(p) {
  fs.rmSync(p, { recursive: true, force: true });
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isSymbolicLink()) {
      try { fs.symlinkSync(fs.readlinkSync(s), d); } catch (_) { fs.copyFileSync(s, d); }
    } else fs.copyFileSync(s, d);
  }
}

function makeIcon() {
  const iconPng = path.join(ROOT, 'assets', 'icon.png');
  if (!fs.existsSync(iconPng)) {
    execFileSync(process.env.PYTHON || 'python3', [path.join(__dirname, 'make_icon.py')], { stdio: 'inherit' });
  }
  const iconset = path.join(DIST, 'icon.iconset');
  rmrf(iconset);
  fs.mkdirSync(iconset, { recursive: true });
  const sizes = [16, 32, 64, 128, 256, 512];
  for (const s of sizes) {
    execFileSync('sips', ['-z', String(s), String(s), iconPng, '--out', path.join(iconset, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
    execFileSync('sips', ['-z', String(s * 2), String(s * 2), iconPng, '--out', path.join(iconset, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
  }
  const icns = path.join(ROOT, 'assets', 'icon.icns');
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', icns], { stdio: 'ignore' });
  rmrf(iconset);
  return icns;
}

function packMac() {
  fs.mkdirSync(DIST, { recursive: true });
  rmrf(TARGET);
  const icns = makeIcon();
  copyDir(TEMPLATE, TARGET);

  const contents = path.join(TARGET, 'Contents');
  const resources = path.join(contents, 'Resources');
  const appDir = path.join(resources, 'app');

  // Remove default Electron app and copy our application
  rmrf(path.join(resources, 'default_app.asar'));
  rmrf(appDir);
  fs.mkdirSync(appDir, { recursive: true });

  for (const file of ['package.json']) {
    fs.copyFileSync(path.join(ROOT, file), path.join(appDir, file));
  }
  copyDir(path.join(ROOT, 'src'), path.join(appDir, 'src'));
  copyDir(path.join(ROOT, 'assets'), path.join(appDir, 'assets'));
  for (const dep of ['iconv-lite', 'safer-buffer']) {
    const src = packageDir(dep);
    if (fs.existsSync(src)) copyDir(src, path.join(appDir, 'node_modules', dep));
  }

  // Icon
  fs.copyFileSync(icns, path.join(resources, 'electron.icns'));
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.png'), path.join(resources, 'electron.png'));

  const setPlistKeys = (plistPath, pairs) => {
    let plist = fs.readFileSync(plistPath, 'utf8');
    for (const [key, value] of pairs) {
      const re = new RegExp(`<key>${key}</key>\\s*<string>[^<]*</string>`);
      if (re.test(plist)) plist = plist.replace(re, `<key>${key}</key>\n  <string>${value}</string>`);
      else plist = plist.replace('</dict>', `  <key>${key}</key>\n  <string>${value}</string>\n</dict>`);
    }
    fs.writeFileSync(plistPath, plist, 'utf8');
  };

  // Rename main executable
  const mainExec = path.join(contents, 'MacOS', 'Electron');
  const mainExecNew = path.join(contents, 'MacOS', 'caret');
  if (fs.existsSync(mainExec)) fs.renameSync(mainExec, mainExecNew);

  // Rename helper apps so Electron can locate them inside the renamed bundle
  const frameworks = path.join(contents, 'Frameworks');
  for (const entry of fs.readdirSync(frameworks)) {
    if (!/^Electron Helper.*\.app$/.test(entry)) continue;
    const oldName = entry.replace(/\.app$/, '');
    const newName = oldName.replace(/^Electron Helper/, 'caret Helper');
    const oldApp = path.join(frameworks, entry);
    const newApp = path.join(frameworks, `${newName}.app`);
    const oldBin = path.join(oldApp, 'Contents', 'MacOS', oldName);
    const newBin = path.join(oldApp, 'Contents', 'MacOS', newName);
    if (fs.existsSync(oldBin)) fs.renameSync(oldBin, newBin);
    const suffix = newName.replace(/^caret Helper/, '').replace(/[^A-Za-z]/g, '').toLowerCase();
    setPlistKeys(path.join(oldApp, 'Contents', 'Info.plist'), [
      ['CFBundleExecutable', newName],
      ['CFBundleName', newName],
      ['CFBundleDisplayName', newName],
      ['CFBundleIdentifier', `com.local.caret.helper${suffix}`]
    ]);
    fs.renameSync(oldApp, newApp);
  }

  // Main app Info.plist
  setPlistKeys(path.join(contents, 'Info.plist'), [
    ['CFBundleExecutable', 'caret'],
    ['CFBundleName', 'caret'],
    ['CFBundleDisplayName', 'caret'],
    ['CFBundleIdentifier', 'com.local.caret'],
    ['CFBundleIconFile', 'electron.icns'],
    ['CFBundleShortVersionString', pkg.version],
    ['CFBundleVersion', pkg.version]
  ]);

  // 声明可打开的文本文档类型：Finder「打开方式」/ 设为默认打开方式 / open -a 依赖它
  const mainPlist = path.join(contents, 'Info.plist');
  const docExtensions = [
    'txt', 'text', 'log', 'md', 'markdown', 'rst', 'json', 'jsonc', 'json5', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx',
    'html', 'htm', 'xhtml', 'css', 'scss', 'sass', 'less', 'xml', 'svg', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf',
    'properties', 'env', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'm', 'mm', 'java', 'kt', 'kts', 'scala', 'go', 'rs',
    'swift', 'cs', 'php', 'rb', 'lua', 'pl', 'pm', 'py', 'pyw', 'sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'sql',
    'dart', 'dockerfile', 'diff', 'patch', 'csv', 'tsv', 'vue', 'svelte', 'graphql', 'gql', 'proto', 'tex', 'makefile',
    'gitignore', 'gitattributes', 'editorconfig'
  ];
  const docContentTypes = [
    'public.text', 'public.plain-text', 'public.source-code', 'public.script', 'public.json', 'public.xml',
    'public.yaml', 'public.delimited-values-text', 'public.comma-separated-values-text', 'net.daringfireball.markdown'
  ];
  const docTypes = [{
    CFBundleTypeName: 'Text Document',
    CFBundleTypeRole: 'Editor',
    LSHandlerRank: 'Alternate',
    LSItemContentTypes: docContentTypes,
    CFBundleTypeExtensions: docExtensions
  }, {
    CFBundleTypeName: 'Folder',
    CFBundleTypeRole: 'Viewer',
    LSHandlerRank: 'Alternate',
    LSItemContentTypes: ['public.folder', 'public.directory']
  }];
  try { execFileSync('plutil', ['-remove', 'CFBundleDocumentTypes', mainPlist], { stdio: 'ignore' }); } catch (_) { /* 不存在则忽略 */ }
  execFileSync('plutil', ['-insert', 'CFBundleDocumentTypes', '-json', JSON.stringify(docTypes), mainPlist], { stdio: 'inherit' });
  execFileSync('plutil', ['-lint', mainPlist], { stdio: 'ignore' });

  // Re-sign ad-hoc after renaming executables / helpers
  try {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', TARGET], { stdio: 'ignore' });
  } catch (err) {
    console.warn('codesign skipped:', err.message);
  }

  console.log('Packed:', TARGET);
}

function packWindows() {
  const electronDist = path.join(packageDir('electron'), 'dist');
  const electronExe = path.join(electronDist, 'electron.exe');
  if (!fs.existsSync(electronExe)) {
    throw new Error('Missing Electron Windows dist — run `npm install` first.');
  }
  const ico = path.join(ROOT, 'assets', 'icon.ico');
  if (!fs.existsSync(ico)) {
    execFileSync(process.env.PYTHON || 'python', [path.join(__dirname, 'make_icon.py')], { stdio: 'inherit' });
  }

  fs.mkdirSync(DIST, { recursive: true });
  rmrf(TARGET_WIN);
  copyDir(electronDist, TARGET_WIN);

  const exeDst = path.join(TARGET_WIN, 'caret.exe');
  fs.renameSync(path.join(TARGET_WIN, 'electron.exe'), exeDst);

  const resources = path.join(TARGET_WIN, 'resources');
  rmrf(path.join(resources, 'default_app.asar'));
  const appDir = path.join(resources, 'app');
  rmrf(appDir);
  fs.mkdirSync(appDir, { recursive: true });

  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(appDir, 'package.json'));
  copyDir(path.join(ROOT, 'src'), path.join(appDir, 'src'));
  copyDir(path.join(ROOT, 'assets'), path.join(appDir, 'assets'));
  for (const dep of ['iconv-lite', 'safer-buffer']) {
    const src = packageDir(dep);
    if (fs.existsSync(src)) copyDir(src, path.join(appDir, 'node_modules', dep));
  }

  console.log('Packed:', TARGET_WIN);
}

if (IS_WIN) packWindows();
else packMac();
