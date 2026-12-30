# Changelog

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning follows [SemVer](https://semver.org/).

## [Unreleased]

### Added
- The interface is available in English and German; it follows the system language and can be changed in the settings.

### Changed
- Documentation, code comments and tests are now in English.

## [0.1.0] – 2026-12-04 (Initial preview version)

First preview of **Sshore**. Not signed/notarized yet; untested on real Windows/macOS installations.

### Added
- Connection manager with profiles, bookmarks, password, key and keyboard-interactive login and host key verification.
- Dual-pane explorer (local and server) with drag & drop, rename, delete (local files go to the trash), permissions (also recursive) and history.
- Transfer queue with per-connection concurrency, progress, cancel and retry.
- Editor (Monaco) for local and server files and "Edit externally" with automatic upload on save.
- Folder synchronization (local → server, server → local, both ways) with preview, conflict detection and confirmed deletion.
- Built-in terminal (SSH shell).
- Keyboard operation and ARIA roles for profile list, tabs, file list and transfer bar.

### Security and data safety
- Files are written atomically (temporary file + swap, locally and via SFTP): on error, cancellation or connection loss the original is kept; permissions and symlinks are preserved.
- Confirmation before data loss: when disconnecting, closing, reloading and quitting with unsaved editor tabs, running transfers or external changes not uploaded; before overwriting a file changed on the server in the meantime.
- Names from server responses are validated (path traversal, Windows special cases); executable file types are only opened after confirmation.
- Stored passwords live in the system keychain and are only sent to the destination they were stored for.
- IPC calls are checked for sender and arguments; strict Content Security Policy; browser permissions are denied.
- A corrupt data store file is backed up (`.corrupt-…`) instead of being overwritten.

### Development
- Linting and formatting with [Biome](https://biomejs.dev); unit tests for the core logic and integration tests against a local OpenSSH server; CI runs lint, typecheck and tests.
- Demo mode with a mock API (`npm run build:demo`), disabled in production builds.
