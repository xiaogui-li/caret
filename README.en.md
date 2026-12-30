# ✒️ caret

<p align="right"><a href="./README.md">中文</a> | <a href="./README.en.md">English</a></p>

A lightweight, Notepad++-style text and code editor for **macOS and Windows**, built with Electron 33 and CodeMirror 6. Includes a built-in MCP stdio server so AI agents can operate the live editor window.

## ✨ Features

- **Tabbed editing** — one CodeMirror 6 `EditorView` with an independent `EditorState` per tab for fast switching
- **Notepad++-style session restore** — atomic `session.json` snapshots plus separate backups for unsaved tab content
- **Encoding and line endings** — UTF-8, UTF-8 BOM, GB18030, GBK, UTF-16LE, UTF-16BE, Big5, ISO-8859-1, Windows-1252; LF / CRLF / CR
- **Folder explorer** — multiple root folders, expand/collapse, new folder, copy selected file to the system clipboard (`public.file-url` on macOS, `CF_HDROP` on Windows)
- **Search and navigation** — find/replace with match count, find in files, jump to line
- **Live Markdown preview** — rendered with `marked` + `DOMPurify`, scroll sync, and local-image resolution on both Windows drive paths and POSIX paths
- **Syntax highlighting** — C/C++, C#, CSS, Go, HTML, Java, JavaScript/TypeScript, JSON, Markdown, PHP, Python, Rust, SQL, XML, and more
- **Customizable UI** — 49 rebindable shortcuts, dark/light themes, font zoom, word wrap, and a custom dark titlebar with window controls on both platforms
- **Native integration** — file associations via macOS `Info.plist` / Windows NSIS, system `open-file` / drag-and-drop handling
- **MCP integration** — 22 JSON-RPC tools over stdio, bridging to the running GUI through a loopback HTTP server on `127.0.0.1` with token authentication

## 🧩 Requirements

- Node.js 18+ with npm or pnpm (developed on Node.js 22 and pnpm 11)
- macOS packaging: Xcode Command Line Tools (`sips`, `iconutil`, `plutil`, `codesign`)
- Windows installer: [NSIS 3.x](https://nsis.sourceforge.io/Download) (`makensis.exe`), or set `NSIS_MAKENSIS` to its full path

## 🚀 Getting Started

With npm:

```bash
npm install
npm start
```

Or with pnpm:

```bash
pnpm install
pnpm start
```

`start` rebuilds `src/renderer/renderer.js` from `src/renderer/app.js` with esbuild and then launches Electron. To compile the renderer bundle only: `npm run build` or `pnpm build`. `pnpm-workspace.yaml` allows `electron` and `esbuild` build scripts via `allowBuilds` (pnpm 11+), so no manual approval is needed. Do not mix `npm install` and `pnpm install` in the same environment, as they use separate lockfiles.

## 📦 Packaging

| Command | What it does |
| --- | --- |
| `npm run version:ask` | Prompts for a new `x.y.z` version and writes it back to `package.json` |
| `npm run pack` | Bumps version, builds, and packs the portable app directory |
| `npm run dist` | Runs `pack`, then builds the platform installer |

Outputs:

| Platform | `npm run pack` | `npm run dist` |
| --- | --- | --- |
| macOS | `dist/caret.app` | `dist/caret-<version>.dmg`, `dist/caret-<version>.pkg` |
| Windows | `dist/caret-win32-x64/` (run `caret.exe`) | `dist/caret-Setup-<version>.exe` (per-machine NSIS installer) |

For non-interactive builds, set `NP_VERSION=x.y.z`; without it, the version is auto-incremented. On Windows, if `makensis` is not on `PATH`, set `NSIS_MAKENSIS` to `makensis.exe`.

With pnpm, use `pnpm run version:ask`, `pnpm run pack`, and `pnpm run dist`; note that `pnpm pack` is a built-in pnpm command (creates an npm tarball) and does not run this project's `pack` script.

## 🤖 MCP Integration

Keep the caret window running, then open **Help → MCP Integration** in caret. The dialog shows a ready-to-paste `mcpServers` configuration with the exact executable and `server.js` paths for your installation:

```json
{
  "mcpServers": {
    "caret": {
      "command": "<path-to-caret-executable>",
      "args": ["<path-to-installed-src/mcp/server.js>"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

You can also launch the stdio server directly:

```bash
# macOS (installed app)
/Applications/caret.app/Contents/MacOS/caret --mcp

# Windows (installed app)
"C:\Program Files\caret\caret.exe" --mcp

# Development checkout
node src/mcp/server.js
```

The stdio process discovers the running window via `mcp-bridge.json` (mode `0600`) in the userData directory and forwards tool calls to `127.0.0.1` on a random port with a 24-byte random token. stdout carries newline-delimited JSON-RPC only; set `NP_MCP_DEBUG=1` to write diagnostics to stderr.

**Available tools (22):** `get_state`, `open_file`, `new_file`, `read_content`, `replace_text`, `replace_lines`, `insert_text`, `set_selection`, `goto_line`, `save_file`, `save_all`, `close_tab`, `activate_tab`, `find`, `find_in_files`, `set_language`, `set_format`, `add_folder`, `list_dir`, `create_folder`, `set_preview`, `run_action`.

## ⌨️ Keyboard Shortcuts

`Cmd` = Command on macOS, `Ctrl` = Control on Windows.

| Action | Shortcut |
| --- | --- |
| New file | `Cmd/Ctrl+N` |
| Open file | `Cmd/Ctrl+O` |
| Open / add folder | `Cmd/Ctrl+Shift+O` |
| Save / Save as | `Cmd/Ctrl+S` / `Cmd/Ctrl+Shift+S` |
| Close tab | `Cmd/Ctrl+W` |
| Find / Replace | `Cmd/Ctrl+F` / `Cmd/Ctrl+Alt+F` |
| Find next / previous | `Cmd/Ctrl+G` / `Cmd/Ctrl+Shift+G` |
| Go to line | `Cmd/Ctrl+L` |
| Toggle sidebar | `Cmd/Ctrl+Shift+E` |
| Markdown preview | `Cmd/Ctrl+Shift+V` |
| Toggle theme | `Cmd/Ctrl+Shift+T` |
| Toggle word wrap | `Alt+Z` |

All 49 shortcuts can be rebound in **Help → Shortcut Settings** (conflicts are detected automatically); overrides are stored in `shortcuts.json`.

## 🗂️ Project Structure

```text
caret/
├── assets/                 # icon.png, icon.icns, icon.ico, icon.miora
├── scripts/
│   ├── build.js            # esbuild renderer bundle
│   ├── ask-version.js      # interactive / env-driven version bump
│   ├── pack-app.js         # macOS .app and Windows portable directory
│   ├── make-installer.js   # .dmg/.pkg or NSIS Setup.exe
│   ├── installer.nsi       # Windows NSIS script
│   └── make_icon.py        # PNG / ICO generator (Python stdlib only)
└── src/
    ├── main.js             # Electron main process: lifecycle, menus, IPC, encoding/EOL, MCP bridge
    ├── preload.js          # contextBridge API + POSIX path normalization
    ├── session-store.js    # atomic session snapshots and dirty-tab backups
    ├── shortcuts.js        # default shortcuts and user overrides
    ├── mcp/
    │   ├── server.js       # MCP stdio JSON-RPC server
    │   ├── tools.js        # tool schemas
    │   └── bridge-server.js# loopback HTTP bridge to the GUI
    └── renderer/
        ├── app.js          # editor logic (bundled into renderer.js)
        ├── index.html      # UI layout and CSP
        ├── styles.css      # layout and window controls
        ├── themes.js       # dark / light palettes
        ├── languages.js    # language modes and sample snippets
        ├── markdown.js     # Markdown preview and path resolution
        └── mcp-tools.js    # tool implementations inside the renderer
```

## ⚙️ User Data & Environment Variables

User data lives in `~/Library/Application Support/caret` on macOS and `%APPDATA%\caret` on Windows, containing `settings.json`, `shortcuts.json`, `recent-files.json`, `session/`, and `mcp-bridge.json`.

| Variable | Purpose |
| --- | --- |
| `NP_USER_DATA_DIR` | Override the Electron userData directory |
| `NP_BRIDGE_DIR` | Override the directory where the MCP stdio server looks for `mcp-bridge.json` |
| `NP_VERSION` | Set the version non-interactively during packaging |
| `NSIS_MAKENSIS` | Path to `makensis.exe` on Windows |
| `NP_MCP_DEBUG` | Write MCP diagnostics to stderr |
| `NP_SMOKE_TEST` | Run with an isolated temporary userData dir for smoke/E2E checks |

Smoke test (Git Bash): `NP_SMOKE_TEST=1 npm start` — Windows cmd: `set NP_SMOKE_TEST=1 && npm start`.

Regenerate icons: `python scripts/make_icon.py` (updates `assets/icon.png` and `assets/icon.ico`).

## ❓ FAQ

- **Windows shows an "Unknown publisher" / SmartScreen warning?** Locally built NSIS installers are not commercially code-signed; choose **More info → Run anyway**. For public releases, configure a code-signing certificate.
- **MCP tools cannot connect to the editor?** Keep the caret GUI window running — the stdio server discovers the bridge via `mcp-bridge.json`. Re-copy the config from **Help → MCP Integration**, or set `NP_MCP_DEBUG=1` for stderr diagnostics.
- **Garbled Chinese text?** Switch the encoding in the status bar (e.g. `GB18030`, `GBK`, `UTF-16LE`) and reload the file.
- **Shortcut conflicts or restore defaults?** Edit them in **Help → Shortcut Settings** (conflicts are detected automatically) or reset all; overrides are stored in `shortcuts.json`.
- **`makensis` not found when packaging?** Install NSIS 3.x and add `makensis.exe` to `PATH`, or point `NSIS_MAKENSIS` to its full path.
- **Electron / esbuild not ready after `pnpm install`?** The project allows their build scripts via `allowBuilds` in `pnpm-workspace.yaml`; if needed, run `pnpm rebuild electron esbuild`.

## 📄 License

This project is licensed under the [GNU General Public License v3.0 (GPL-3.0)](https://www.gnu.org/licenses/gpl-3.0.html).

Copyright (c) 2026 xiaogui

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, version 3 of the License. This program is distributed in the hope that it will be useful, but **WITHOUT ANY WARRANTY**; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU GPL v3](https://www.gnu.org/licenses/gpl-3.0.txt) for details.

When distributing this program or derivative works, you must release the complete corresponding source code under the same GPL-3.0 license and retain the copyright and license notices. The full license text is available in [LICENSE](./LICENSE) at the repository root.
