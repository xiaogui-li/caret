const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const IS_WIN = process.platform === 'win32';
const APP = path.join(DIST, 'caret.app');
const WIN_APP_DIR = path.join(DIST, 'caret-win32-x64');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const APP_NAME = 'caret';

const DMG_OUT = path.join(DIST, `${APP_NAME}-${VERSION}.dmg`);
const PKG_OUT = path.join(DIST, `${APP_NAME}-${VERSION}.pkg`);
const STAGE = path.join(DIST, '.installer-stage');
const DMG_STAGE = path.join(STAGE, 'dmg');

function run(cmd, args) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit' });
}

/** Copy directory while preserving relative symlinks verbatim (fs.cpSync resolves them to absolute). */
function copyPreservingSymlinks(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(s), d);
    } else if (entry.isDirectory()) {
      copyPreservingSymlinks(s, d);
    } else {
      fs.copyFileSync(s, d);
    }
  }
}

function assertNoAbsoluteSymlinks(dir) {
  const check = (p) => {
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, entry.name);
      if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        if (path.isAbsolute(target)) {
          throw new Error(`Absolute symlink found in installer stage: ${full} -> ${target}`);
        }
        const resolved = path.resolve(path.dirname(full), target);
        if (!fs.existsSync(resolved)) {
          throw new Error(`Broken symlink in installer stage: ${full} -> ${target}`);
        }
      } else if (entry.isDirectory()) {
        check(full);
      }
    }
  };
  check(dir);
}

function makeMacInstaller() {
  if (!fs.existsSync(APP)) {
    throw new Error('Missing dist/caret.app — run `npm run pack` first.');
  }
  assertNoAbsoluteSymlinks(APP);

  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(DMG_STAGE, { recursive: true });

  // DMG stage: app + Applications symlink for drag-to-install
  copyPreservingSymlinks(APP, path.join(DMG_STAGE, 'caret.app'));
  fs.symlinkSync('/Applications', path.join(DMG_STAGE, 'Applications'));
  assertNoAbsoluteSymlinks(path.join(DMG_STAGE, 'caret.app'));

  // PKG: use --component so pkgbuild does not split nested bundles or rewrite symlinks
  run('pkgbuild', [
    '--component', APP,
    '--identifier', 'com.local.caret',
    '--version', VERSION,
    '--install-location', '/Applications',
    PKG_OUT
  ]);

  run('hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', DMG_STAGE, '-ov', '-format', 'UDZO', DMG_OUT]);

  run('hdiutil', ['verify', DMG_OUT]);

  fs.rmSync(STAGE, { recursive: true, force: true });
  console.log('Installer created:', DMG_OUT);
  console.log('Installer created:', PKG_OUT);
}

function findMakensis() {
  const candidates = [
    process.env.NSIS_MAKENSIS,
    process.env.NSIS_DIR && path.join(process.env.NSIS_DIR, 'makensis.exe'),
    'makensis.exe',
    'makensis',
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe'
  ].filter(Boolean);
  for (const cmd of candidates) {
    try {
      execFileSync(cmd, ['/VERSION'], { stdio: 'ignore' });
      return cmd;
    } catch (_) { /* 继续查找 */ }
  }
  return null;
}

function makeWindowsInstaller() {
  if (!fs.existsSync(WIN_APP_DIR)) {
    throw new Error('Missing dist/caret-win32-x64 — run `npm run pack` first.');
  }
  const makensis = findMakensis();
  if (!makensis) {
    throw new Error('未找到 makensis：请先安装 NSIS 3.x（https://nsis.sourceforge.io/Download），或设置环境变量 NSIS_MAKENSIS 指向 makensis.exe。');
  }
  const out = path.join(DIST, `${APP_NAME}-Setup-${VERSION}.exe`);
  run(makensis, [
    `/DPRODUCT_VERSION=${VERSION}`,
    `/DAPP_DIR=${WIN_APP_DIR}`,
    `/DOUT_FILE=${out}`,
    path.join(__dirname, 'installer.nsi')
  ]);
  console.log('Installer created:', out);
}

if (IS_WIN) makeWindowsInstaller();
else makeMacInstaller();
