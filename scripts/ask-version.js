// 每次打包发布前询问新版本号，并写回 package.json（.app / .dmg / .pkg / Windows Setup.exe 均从此读取）
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const pkgPath = path.join(__dirname, '..', 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
const current = String(pkg.version || '0.0.0');
const parts = current.split('.').map(n => parseInt(n, 10) || 0);
const suggested = `${parts[0]}.${parts[1]}.${parts[2] + 1}`;

function parseVersion(v) {
  if (!/^\d+\.\d+\.\d+$/.test(v)) return null;
  return v.split('.').map(n => parseInt(n, 10));
}

function greaterThan(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

function finish(version) {
  if (!parseVersion(version)) {
    console.error(`无效的版本号：${version}（需要 x.y.z 格式）`);
    process.exit(1);
  }
  if (!greaterThan(version, current)) {
    console.error(`新版本号 ${version} 必须高于当前版本 ${current}`);
    process.exit(1);
  }
  pkg.version = version;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8');
  console.log(`版本已更新：${current} -> ${version}`);
}

// 支持 NP_VERSION / --version 非交互指定，便于自动化
const arg = process.argv.find(a => a.startsWith('--version='));
const envVersion = process.env.NP_VERSION || (arg ? arg.slice('--version='.length) : '');
if (envVersion) {
  finish(envVersion.trim());
} else if (process.stdin.isTTY) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question(`当前版本 ${current}，请输入新版本号（直接回车使用 ${suggested}）：`, (answer) => {
    rl.close();
    finish((answer || '').trim() || suggested);
  });
} else {
  // 非交互环境：自动递增补丁号，避免打包卡住
  console.log(`当前版本 ${current}（非交互模式，自动递增至 ${suggested}；如需指定请用 NP_VERSION=x.y.z）`);
  finish(suggested);
}
