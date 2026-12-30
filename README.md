# ✒️ caret

<p align="right"><a href="./README.md">中文</a> | <a href="./README.en.md">English</a></p>

基于 Electron 33 与 CodeMirror 6 构建的 **macOS / Windows 双平台**轻量文本与代码编辑器，风格参照 Notepad++。内置 MCP stdio 服务，可让 AI Agent 直接操作正在运行的编辑器窗口。

## ✨ 功能特性

- **多标签编辑** — 单一 CodeMirror 6 `EditorView` 搭配每标签独立的 `EditorState`，切换流畅
- **Notepad++ 式会话恢复** — `session.json` 原子写入快照，未保存内容单独备份
- **编码与换行符** — UTF-8、UTF-8 BOM、GB18030、GBK、UTF-16LE、UTF-16BE、Big5、ISO-8859-1、Windows-1252；支持 LF / CRLF / CR
- **文件夹浏览器** — 多根目录、展开/折叠、新建文件夹、将选中文件复制到系统剪贴板（macOS 用 `public.file-url`，Windows 用 `CF_HDROP`）
- **查找与导航** — 查找/替换并实时统计匹配数、在文件中查找、跳转到指定行
- **Markdown 实时预览** — `marked` + `DOMPurify` 安全渲染，滚动同步，同时兼容 Windows 盘符路径与 POSIX 路径的本地图片
- **语法高亮** — C/C++、C#、CSS、Go、HTML、Java、JavaScript/TypeScript、JSON、Markdown、PHP、Python、Rust、SQL、XML 等
- **可定制界面** — 49 条可重绑快捷键、深色/浅色主题、字体缩放、自动换行；双平台统一自绘暗色标题栏与窗口控制按钮
- **系统级集成** — macOS `Info.plist` / Windows NSIS 文件关联，支持系统打开文件或拖拽打开
- **MCP 集成** — 22 个 stdio JSON-RPC 工具，通过 `127.0.0.1` 回环 HTTP 服务与鉴权令牌转发到图形界面

## 🧩 环境要求

- Node.js 18+ 与 npm 或 pnpm（开发验证环境为 Node.js 22、pnpm 11）
- macOS 打包：Xcode Command Line Tools（`sips`、`iconutil`、`plutil`、`codesign`）
- Windows 安装包：[NSIS 3.x](https://nsis.sourceforge.io/Download)（`makensis.exe`），或通过 `NSIS_MAKENSIS` 指定其完整路径

## 🚀 快速开始

使用 npm：

```bash
npm install
npm start
```

或使用 pnpm：

```bash
pnpm install
pnpm start
```

`start` 会先用 esbuild 将 `src/renderer/app.js` 打包为 `src/renderer/renderer.js`，再启动 Electron。仅编译渲染层：`npm run build` 或 `pnpm build`。`pnpm-workspace.yaml` 已通过 `allowBuilds` 放行 `electron` 与 `esbuild` 的安装脚本（pnpm 11+），无需手动批准构建；同一环境不要混用 `npm install` 与 `pnpm install`（两者锁文件不同）。

## 📦 打包

| 命令 | 作用 |
| --- | --- |
| `npm run version:ask` | 询问新的 `x.y.z` 版本号并写回 `package.json` |
| `npm run pack` | 递增版本、编译并生成免安装应用目录 |
| `npm run dist` | 执行 `pack`，再生成对应平台安装包 |

产物路径：

| 平台 | `npm run pack` | `npm run dist` |
| --- | --- | --- |
| macOS | `dist/caret.app` | `dist/caret-<版本>.dmg`、`dist/caret-<版本>.pkg` |
| Windows | `dist/caret-win32-x64/`（运行 `caret.exe`） | `dist/caret-Setup-<版本>.exe`（NSIS 管理员权限安装） |

非交互打包可设置 `NP_VERSION=x.y.z`；未设置时自动递增补丁号。Windows 下若 `makensis` 不在 `PATH` 中，请设置 `NSIS_MAKENSIS` 指向 `makensis.exe`。

pnpm 用户请使用 `pnpm run version:ask`、`pnpm run pack`、`pnpm run dist`；注意 `pnpm pack` 是 pnpm 内置命令（生成 npm tarball），不会执行本项目的 `pack` 脚本。

## 🤖 MCP 集成

保持 caret 窗口运行，在 caret 中打开 **帮助 → MCP 集成**，弹窗会按当前安装路径生成可直接粘贴的 `mcpServers` 配置：

```json
{
  "mcpServers": {
    "caret": {
      "command": "<caret 可执行文件完整路径>",
      "args": ["<安装目录下的 src/mcp/server.js 路径>"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

也可以直接启动 stdio 服务：

```bash
# macOS（已安装应用）
/Applications/caret.app/Contents/MacOS/caret --mcp

# Windows（已安装应用）
"C:\Program Files\caret\caret.exe" --mcp

# 开发目录
node src/mcp/server.js
```

stdio 进程从用户数据目录读取 `mcp-bridge.json`（权限 `0600`）发现运行中的窗口，再通过随机端口与 24 字节随机令牌把工具调用转发到 `127.0.0.1`。stdout 仅输出按行分隔的 JSON-RPC 消息；设置 `NP_MCP_DEBUG=1` 可将诊断信息写入 stderr。

**可用工具（22 个）**：`get_state`、`open_file`、`new_file`、`read_content`、`replace_text`、`replace_lines`、`insert_text`、`set_selection`、`goto_line`、`save_file`、`save_all`、`close_tab`、`activate_tab`、`find`、`find_in_files`、`set_language`、`set_format`、`add_folder`、`list_dir`、`create_folder`、`set_preview`、`run_action`。

## ⌨️ 快捷键

`Cmd` 在 macOS 上为 Command 键，`Ctrl` 在 Windows 上为 Control 键。

| 操作 | 快捷键 |
| --- | --- |
| 新建文件 | `Cmd/Ctrl+N` |
| 打开文件 | `Cmd/Ctrl+O` |
| 打开 / 添加文件夹 | `Cmd/Ctrl+Shift+O` |
| 保存 / 另存为 | `Cmd/Ctrl+S` / `Cmd/Ctrl+Shift+S` |
| 关闭标签页 | `Cmd/Ctrl+W` |
| 查找 / 替换 | `Cmd/Ctrl+F` / `Cmd/Ctrl+Alt+F` |
| 查找下一个 / 上一个 | `Cmd/Ctrl+G` / `Cmd/Ctrl+Shift+G` |
| 跳转到行 | `Cmd/Ctrl+L` |
| 切换侧边栏 | `Cmd/Ctrl+Shift+E` |
| Markdown 预览 | `Cmd/Ctrl+Shift+V` |
| 切换主题 | `Cmd/Ctrl+Shift+T` |
| 切换自动换行 | `Alt+Z` |

全部 49 条快捷键可在 **帮助 → 快捷键设置** 中自定义（自动检测冲突），配置保存在 `shortcuts.json`。

## 🗂️ 项目结构

```text
caret/
├── assets/                 # icon.png、icon.icns、icon.ico、icon.miora
├── scripts/
│   ├── build.js            # esbuild 打包渲染层
│   ├── ask-version.js      # 交互式 / 环境变量驱动的版本号更新
│   ├── pack-app.js         # 打包 macOS .app 与 Windows 免安装目录
│   ├── make-installer.js   # 生成 .dmg/.pkg 或 NSIS Setup.exe
│   ├── installer.nsi       # Windows NSIS 安装脚本
│   └── make_icon.py        # PNG / ICO 图标生成（仅用 Python 标准库）
└── src/
    ├── main.js             # Electron 主进程：生命周期、菜单、IPC、编码/EOL、MCP 桥接
    ├── preload.js          # contextBridge API 与 POSIX 路径归一化
    ├── session-store.js    # 会话快照原子落盘与未保存标签备份
    ├── shortcuts.js        # 默认快捷键与用户覆盖配置
    ├── mcp/
    │   ├── server.js       # MCP stdio JSON-RPC 服务
    │   ├── tools.js        # 工具 schema 定义
    │   └── bridge-server.js# 连接图形界面的回环 HTTP 桥接
    └── renderer/
        ├── app.js          # 编辑器主逻辑（打包为 renderer.js）
        ├── index.html      # 界面结构与 CSP
        ├── styles.css      # 布局与窗口控制按钮样式
        ├── themes.js       # 深色 / 浅色配色
        ├── languages.js    # 语言模式与示例代码
        ├── markdown.js     # Markdown 预览与路径解析
        └── mcp-tools.js    # 渲染层工具实现
```

## ⚙️ 用户数据与环境变量

用户数据目录：macOS 为 `~/Library/Application Support/caret`，Windows 为 `%APPDATA%\caret`，其中包含 `settings.json`、`shortcuts.json`、`recent-files.json`、`session/` 与 `mcp-bridge.json`。

| 变量 | 用途 |
| --- | --- |
| `NP_USER_DATA_DIR` | 覆盖 Electron userData 目录 |
| `NP_BRIDGE_DIR` | 覆盖 MCP stdio 服务查找 `mcp-bridge.json` 的目录 |
| `NP_VERSION` | 打包时以非交互方式指定版本号 |
| `NSIS_MAKENSIS` | Windows 下 `makensis.exe` 的路径 |
| `NP_MCP_DEBUG` | 将 MCP 诊断信息输出到 stderr |
| `NP_SMOKE_TEST` | 使用隔离的临时 userData 目录运行冒烟 / E2E 测试 |

冒烟测试（Git Bash）：`NP_SMOKE_TEST=1 npm start`；Windows cmd：`set NP_SMOKE_TEST=1 && npm start`。

重新生成图标：`python scripts/make_icon.py`（同时更新 `assets/icon.png` 与 `assets/icon.ico`）。

## ❓ 常见问题

- **Windows 提示「未知发布者」/ SmartScreen 警告？** 本地构建的 NSIS 安装包未做商业代码签名，选择「更多信息 → 仍要运行」即可；正式发布建议自行配置代码签名证书。
- **MCP 工具连不上编辑器？** 需先保持 caret 图形窗口运行，stdio 服务依赖 `mcp-bridge.json` 发现桥接端口；可在 **帮助 → MCP 集成** 重新复制配置，或设 `NP_MCP_DEBUG=1` 查看 stderr 诊断。
- **打开中文文件乱码？** 在状态栏切换正确编码（如 `GB18030` / `GBK` / `UTF-16LE`）后重新加载。
- **快捷键冲突或想恢复默认？** 在 **帮助 → 快捷键设置** 中编辑（自动检测冲突）或一键重置，配置存于 `shortcuts.json`。
- **打包时找不到 `makensis`？** 安装 NSIS 3.x 并将 `makensis.exe` 加入 `PATH`，或设置 `NSIS_MAKENSIS` 指向其完整路径。
- **pnpm 安装后 Electron / esbuild 未就绪？** 项目已通过 `pnpm-workspace.yaml` 的 `allowBuilds` 放行两者安装脚本；若仍失败，运行 `pnpm rebuild electron esbuild`。

## 📄 许可证

本项目采用 [GNU General Public License v3.0 (GPL-3.0)](https://www.gnu.org/licenses/gpl-3.0.html) 开源协议。

Copyright (c) 2026 小鬼

本项目为自由软件：你可以依据自由软件基金会发布的 GNU General Public License 第 3 版条款重新分发和/或修改它。本程序本着实用目的发布，但**不提供任何担保**，包括而不限于适销性与特定用途适用性；详情请参阅 [GPL-3.0 全文](https://www.gnu.org/licenses/gpl-3.0.txt)。

分发本程序或其衍生作品时，须以相同的 GPL-3.0 协议开放完整源代码，并保留版权与许可声明。完整协议文本见仓库根目录的 [LICENSE](./LICENSE)。
