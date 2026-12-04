# Mitwirken

Danke für dein Interesse an Sshore! Fehlerberichte, Ideen und Pull Requests sind willkommen.

## Entwicklungsumgebung

Voraussetzungen: Node.js ≥ 22. Optional Docker (für den lokalen SFTP-Testserver).

```bash
npm install
npm run dev            # Electron mit Hot-Reload
npm run verify         # Lint (Biome) + Typecheck + Tests – vor jedem PR
```

| Befehl | Zweck |
| --- | --- |
| `npm run check` | Lint **und** Formatprüfung (Biome) |
| `npm run format` | Code automatisch formatieren |
| `npm run typecheck` | TypeScript-Prüfung (Main/Preload und Renderer) |
| `npm run test:unit` | Unit-Tests |
| `npm test` | Alle Tests; Integrationstests laufen nur mit `SSHORE_TEST_SSH` (siehe README) |
| `npm run build:demo` | Build, der im Browser gegen die Demo-API läuft (Design-Arbeit) |

## Tests

- Neue Logik gehört nach Möglichkeit in **reine Funktionen** (`src/main/paths.ts`, `src/main/diff.ts`, `src/shared/*`, `src/renderer/src/utils.ts`) mit Tests in `tests/unit/`.
- Bei Änderungen an Übertragungen, Löschen, Sync oder Editor bitte **Datenverlust-Fälle** testen (Abbruch, Fehler mitten in der Übertragung, vorhandene Zieldatei).
- Integrationstests gegen einen echten Server: siehe README („Test-SFTP-Server“). In der CI läuft dafür ein lokaler OpenSSH-Server.

## Pull Requests

1. Fork/Branch von `main`, kleine thematisch abgegrenzte Änderungen.
2. `npm run verify` muss durchlaufen.
3. Nutzerrelevantes im `CHANGELOG.md` unter „Unveröffentlicht“ vermerken.
4. Sicherheitsrelevante Änderungen (IPC, Dateinamen, Zugangsdaten) bitte besonders begründen; Lücken **nicht** öffentlich melden, sondern nach `SECURITY.md`.

Einen Überblick über den Aufbau gibt [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Stil

Formatierung und Lint übernimmt Biome (`biome.json`). Kommentare und UI-Texte sind deutsch, Bezeichner englisch. Auch die Barrierefreiheits-Regeln (`a11y`) sind Fehler; eine Ausnahme per `biome-ignore` braucht eine kurze Begründung im Kommentar.
