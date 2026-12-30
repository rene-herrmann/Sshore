# Sshore – a modern SFTP/SSH file manager

[![CI](https://github.com/rene-herrmann/Sshore/actions/workflows/ci.yml/badge.svg)](https://github.com/rene-herrmann/Sshore/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A WinSCP alternative with a modern design for **macOS, Windows and Linux**, built with Electron, React and TypeScript.
The interface is available in English and German (follows the system language, can be changed in the settings).

## Features

- **Connection manager** – profiles with groups and colors, authentication by password, SSH key (with passphrase) or SSH agent; quick connect without saving
- **Security** – host key verification with a fingerprint dialog (also for changed keys), passwords only encrypted in the system keychain (`safeStorage`; saving is refused without a keychain), renderer without Node access (`contextIsolation`, `sandbox`, CSP), checked IPC interface, validated server file names (see [SECURITY.md](SECURITY.md))
- **Dual-pane explorer** (local | server) – virtualized lists, sorting, filtering, multi-selection, breadcrumbs, editable path bar, history, context menu, permissions (chmod, recursive)
- **Transfers** – written to a temporary file so the original survives errors and cancellation; drag & drop between the panes and from the system file manager, recursive folders, parallel transfers, progress/speed/time left, cancel and retry, conflict prompt, modification time is preserved
- **Built-in editor** (Monaco) – syntax highlighting, save directly to the server (`Ctrl/⌘+S`), detects changes made in the meantime
- **External editing** – open a file in the default app; saving uploads it again automatically
- **Synchronization** – folder comparison with preview (local → server, server → local, both ways), optionally delete extraneous files
- **Terminal** – built-in SSH shell (xterm.js) in its own tabs
- **Bookmarks**, light/dark/system theme, accent colors, one-click reconnect

## Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| `Enter` | Open / editor | `F2` | Rename |
| `Backspace` | Folder up | `F5` | Upload / download |
| `F7` | New folder | `Del` / `F8` | Delete |
| `Ctrl/⌘+A` | Select all | `Ctrl/⌘+R` | Refresh |
| `Ctrl/⌘+L` | Edit path | `Ctrl/⌘+,` | Settings |

**Multi-selection:** drag a selection rectangle with the mouse (press on empty space or on size/date and drag), `Ctrl/⌘+click` toggle, `Shift+click` range, `Ctrl/⌘+Shift+click` add range, `Shift+↑/↓/PageUp/PageDown/Home/End` range by keyboard, `Space`/`Insert` toggle, `Ctrl/Alt+↑/↓` move the cursor without changing the selection, `Ctrl/⌘+A` all, `Ctrl/⌘+I` or `*` invert, `+`/`-` select/deselect by pattern (e.g. `*.log; backup-*`), `Esc` clear.

## Development

Requirement: Node.js ≥ 22.

```bash
npm install
npm run dev          # Electron with hot reload
npm run verify       # lint (Biome) + typecheck + tests
```

More commands and guidelines: [CONTRIBUTING.md](CONTRIBUTING.md). Code layout: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

The interface also runs in a plain browser against a demo API (`src/renderer/src/mockApi.ts`), which is handy for design work:
run `npm run dev` and open `http://localhost:5173`, or build with `npm run build:demo` and serve `out/renderer` with any static server.
Normal builds deliberately do not have this mode enabled.

### Test SFTP server

```bash
npm run sftp:up      # Docker: 127.0.0.1:2222, user demo / password demo
```

Integration tests only run with `SSHORE_TEST_SSH` (`host:port:user:/path/to/private/key`). The server must run **on the same machine** because the tests use the file system from both sides, e.g. a local OpenSSH server (this is how CI does it):

```bash
SSHORE_TEST_SSH="127.0.0.1:22:$USER:$HOME/.ssh/id_ed25519" SSHORE_TEST_DIR=/tmp/sshore-remote npm test
```

The Docker server (`npm run sftp:up`) is meant for manual testing (password login, bound to `127.0.0.1` only).

## Builds

| Platform | Command | Note |
| --- | --- | --- |
| macOS | `npm run dist:mac` | must run on a Mac (dmg + zip, arm64 & x64) |
| Windows | `npm run dist:win` | natively or `npm run dist:win:docker` (Wine image) |
| Linux | `npm run dist:linux` | natively or `npm run dist:linux:docker` (AppImage + deb) |

Artifacts end up in `release/`. CI (`.github/workflows/ci.yml`) checks every push to `main` and every PR; packages for all three platforms are built on `main` only.
A release is created by a version tag (`git tag v0.2.0 && git push origin v0.2.0`): `.github/workflows/release.yml` builds the packages and creates a draft GitHub release.
Signing/notarization (macOS) and code signing (Windows) are not configured, so unsigned builds trigger warnings from Gatekeeper or SmartScreen.

## Architecture

```
src/main/       Electron main process: ssh2 sessions, SFTP, transfer queue, sync, terminal, profile store
src/preload/    typed, minimal bridge (contextBridge)
src/renderer/   React UI (Zustand store, Monaco, xterm.js)
src/shared/     shared types, API and event definitions, validation, translations
tests/          unit tests (tests/unit) and integration tests against a real SFTP server
docs/           architecture overview
```

## Contributing & license

Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security vulnerabilities as described in [SECURITY.md](SECURITY.md).
License: [MIT](LICENSE).
