# Architecture

```
┌────────────── Renderer (React, sandboxed) ──────────────┐
│  features/*  ←→  store.ts (Zustand)  ←→  window.api     │
└──────────────────────────────┬───────────────────────────┘
                               │ contextBridge (src/preload)
┌──────────────────────────────┴───────────────────────────┐
│ Main process: ipc.ts (sender & argument checks)          │
│   sessions ─ ssh2 client, host key check, passwords      │
│   backends ─ FsBackend: LocalFs | RemoteFs (SFTP)        │
│   transfer ─ queue, temp file → rename                   │
│   sync / diff ─ folder comparison (diff.ts is pure)      │
│   external-edit, terminal, store, quit, prompts          │
└───────────────────────────────────────────────────────────┘
```

## Directories

| Path | Content |
| --- | --- |
| `src/shared/` | Types and contracts between main and renderer: `types.ts`, `api.ts` (methods), `events.ts` (events), pure validation (`settings.ts`, `profile.ts`), translations (`i18n.ts`, system error texts in `errors.ts`) |
| `src/main/` | Main process. Files without an Electron import (`paths.ts`, `diff.ts`) are pure functions and directly unit-testable |
| `src/preload/` | Thin, typed bridge; only channels from `EVENT_CHANNELS` are passed through |
| `src/renderer/src/` | UI: `store.ts` (state), `features/` (pages/tabs), `components/ui.tsx` (dialogs, menu, toasts), `utils.ts` (pure helpers) |
| `tests/unit/` | Unit tests (run everywhere) |
| `tests/sftp.integration.test.ts` | Tests against a real SFTP server (only with `SSHORE_TEST_SSH`) |

## Adding a new IPC function

1. Add the signature in `src/shared/api.ts` (`SshoreApi`); for events to the renderer use `src/shared/events.ts` (`SshoreEvents` **and** `EVENT_CHANNELS`).
2. Register a handler in `src/main/ipc.ts` via `handle(...)`/`listen(...)` and **check all arguments** (`str`, `int`, `strArray`): the renderer is considered untrusted.
3. Wire it up in `src/preload/index.ts` with `inv('channel')` or `send('channel')`.
4. Add a demo implementation in `src/renderer/src/mockApi.ts`.

## Guidelines for file operations

- **Never destroy data silently.** Writing operations (transfers, editor, external editing) go into the hidden file `.sshore-<id>.part` in the same folder first and replace the target only on success (`src/main/atomic.ts`). Permissions (already on creation), owner/group (where allowed) and symlinks of the old file are preserved; ACLs, extended attributes and hard links are not. Without the SFTP extension `posix-rename` the original is moved aside before the swap and restored on error. Only if no file may be created in the folder is the target written directly. Local deletion → trash; without a trash, ask first.
- **Server data is untrusted.** Listings only filter names that can never be a single entry on the server (`isSafeRemoteName`; `:` and `\\` stay visible). As soon as a server name becomes a **local** path (download, sync), it must be checked with `isSafeName` (platform-dependent).
- **Do not treat incomplete data as complete.** Sync aborts on read errors instead of comparing against an incomplete tree.
- Error codes between main and renderer are short constants (`CONFLICT`, `BINARY`, `TOO_LARGE`, `NOT_UTF8`, `TRASH_UNAVAILABLE`) that the renderer turns into text.
