# Contributing

Thanks for your interest in Sshore! Bug reports, ideas and pull requests are welcome.

## Development environment

Requirements: Node.js ≥ 22. Docker is optional (for the local SFTP test server).

```bash
npm install
npm run dev            # Electron with hot reload
npm run verify         # lint (Biome) + typecheck + tests – before every PR
```

| Command | Purpose |
| --- | --- |
| `npm run check` | Lint **and** format check (Biome) |
| `npm run format` | Format the code automatically |
| `npm run typecheck` | TypeScript check (main/preload and renderer) |
| `npm run test:unit` | Unit tests |
| `npm test` | All tests; integration tests only run with `SSHORE_TEST_SSH` (see README) |
| `npm run build:demo` | Build that runs in the browser against the demo API (design work) |

## Tests

- Where possible, new logic belongs in **pure functions** (`src/main/paths.ts`, `src/main/diff.ts`, `src/shared/*`, `src/renderer/src/utils.ts`) with tests in `tests/unit/`.
- When changing transfers, deletion, sync or the editor, please test **data loss cases** (cancellation, errors mid-transfer, existing target file).
- Integration tests against a real server: see README ("Test SFTP server"). CI runs a local OpenSSH server for this.

## Pull requests

1. Fork/branch from `main`, keep changes small and focused.
2. `npm run verify` must pass.
3. Note anything relevant to users in `CHANGELOG.md` under "Unreleased".
4. Please justify security-relevant changes (IPC, file names, credentials) in particular; do **not** report vulnerabilities publicly, follow `SECURITY.md`.

For an overview of the layout see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Style

Biome handles formatting and linting (`biome.json`). Code, comments and documentation are written in English. Accessibility rules (`a11y`) are errors too; an exception via `biome-ignore` needs a short reason in the comment.

UI texts are never hard-coded: add them to `src/shared/i18n.ts` in English and German and use them via `msg()`. The compiler reports entries missing in German.
