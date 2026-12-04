# Sshore – moderner SFTP/SSH-Dateimanager

[![CI](https://github.com/rene-herrmann/Sshore/actions/workflows/ci.yml/badge.svg)](https://github.com/rene-herrmann/Sshore/actions/workflows/ci.yml)
[![Lizenz: MIT](https://img.shields.io/badge/Lizenz-MIT-blue.svg)](LICENSE)

Ein WinSCP-Ersatz mit modernem Design für **macOS, Windows und Linux**, gebaut mit Electron, React und TypeScript.

## Funktionen

- **Verbindungsmanager** – Profile mit Gruppen & Farben, Auth per Passwort, SSH-Schlüssel (mit Passphrase) oder SSH-Agent; Schnellverbindung ohne Speichern
- **Sicherheit** – Host-Key-Prüfung mit Fingerabdruck-Dialog (auch bei geändertem Schlüssel), Passwörter nur verschlüsselt im System-Schlüsselbund (`safeStorage`; ohne Schlüsselbund wird das Speichern abgelehnt), Renderer ohne Node-Zugriff (`contextIsolation`, `sandbox`, CSP), geprüfte IPC-Schnittstelle, validierte Servernamen (siehe [SECURITY.md](SECURITY.md))
- **Dual-Pane-Explorer** (lokal | Server) – virtualisierte Listen, Sortierung, Filter, Mehrfachauswahl, Breadcrumbs, editierbare Pfadleiste, Verlauf, Kontextmenü, Rechte ändern (chmod, rekursiv)
- **Transfers** – Übertragung in temporäre Datei, Original bleibt bei Fehler/Abbruch erhalten; Drag & Drop zwischen den Panes und aus dem Dateimanager des Betriebssystems, Ordner rekursiv, parallele Übertragungen, Fortschritt/Geschwindigkeit/Restzeit, Abbrechen & Wiederholen, Konfliktabfrage, Änderungsdatum bleibt erhalten
- **Integrierter Editor** (Monaco) – Syntax-Highlighting, Speichern direkt auf dem Server (`Strg/⌘+S`), Konflikterkennung bei zwischenzeitlicher Änderung
- **Extern bearbeiten** – Datei in der Standard-App öffnen; Speichern lädt sie automatisch wieder hoch
- **Synchronisation** – Ordnervergleich mit Vorschau (Lokal → Server, Server → Lokal, beidseitig), optional Überflüssiges löschen
- **Terminal** – integrierte SSH-Shell (xterm.js) in eigenen Tabs
- **Lesezeichen**, Hell/Dunkel/System-Theme, Akzentfarben, automatische Wiederverbindung per Klick

## Tastaturkürzel

| Taste | Aktion | Taste | Aktion |
| --- | --- | --- | --- |
| `Enter` | Öffnen / Editor | `F2` | Umbenennen |
| `Rücktaste` | Ordner hoch | `F5` | Hochladen / Herunterladen |
| `F7` | Neuer Ordner | `Entf` / `F8` | Löschen |
| `Strg/⌘+A` | Alles auswählen | `Strg/⌘+R` | Aktualisieren |
| `Strg/⌘+L` | Pfad bearbeiten | `Strg/⌘+,` | Einstellungen |

**Mehrfachauswahl:** Auswahlrechteck mit der Maus (in leeren Bereich oder auf Größe/Datum drücken und ziehen), `Strg/⌘+Klick` an-/abwählen, `Shift+Klick` Bereich, `Strg/⌘+Shift+Klick` Bereich hinzufügen, `Shift+↑/↓/Bild↑/Bild↓/Pos1/Ende` Bereich per Tastatur, `Leertaste`/`Einfg` an-/abwählen, `Strg/Alt+↑/↓` Cursor bewegen ohne Auswahl zu ändern, `Strg/⌘+A` alles, `Strg/⌘+I` oder `*` umkehren, `+`/`-` nach Muster (z. B. `*.log; backup-*`) aus-/abwählen, `Esc` aufheben.

## Entwicklung

Voraussetzung: Node.js ≥ 22.

```bash
npm install
npm run dev          # Electron mit Hot-Reload
npm run verify       # Lint (Biome) + Typecheck + Tests
```

Weitere Befehle und Richtlinien: [CONTRIBUTING.md](CONTRIBUTING.md). Aufbau des Codes: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Die Oberfläche läuft auch im reinen Browser gegen eine Demo-API (`src/renderer/src/mockApi.ts`) – praktisch für Design-Arbeit:
`npm run dev` und `http://localhost:5173` öffnen bzw. mit `npm run build:demo` bauen und `out/renderer` mit einem beliebigen statischen Server ausliefern.
Normale Builds enthalten diesen Modus bewusst nicht aktiv.

### Test-SFTP-Server

```bash
npm run sftp:up      # Docker: 127.0.0.1:2222, Benutzer demo / Passwort demo
```

Integrationstests laufen nur mit `SSHORE_TEST_SSH` (`host:port:benutzer:/pfad/zum/privaten/key`). Der Server muss **auf demselben Rechner** laufen, weil die Tests das Dateisystem beidseitig nutzen – z. B. ein lokaler OpenSSH-Server (so läuft es auch in der CI):

```bash
SSHORE_TEST_SSH="127.0.0.1:22:$USER:$HOME/.ssh/id_ed25519" SSHORE_TEST_DIR=/tmp/sshore-remote npm test
```

Der Docker-Server (`npm run sftp:up`) ist für manuelles Ausprobieren gedacht (Passwort-Login, nur an `127.0.0.1` gebunden).

## Builds

| Plattform | Befehl | Hinweis |
| --- | --- | --- |
| macOS | `npm run dist:mac` | muss auf einem Mac laufen (dmg + zip, arm64 & x64) |
| Windows | `npm run dist:win` | nativ oder `npm run dist:win:docker` (Wine-Image) |
| Linux | `npm run dist:linux` | nativ oder `npm run dist:linux:docker` (AppImage + deb) |

Artefakte landen in `release/`. Die CI (`.github/workflows/ci.yml`) prüft jeden Push/PR und baut Pakete für alle drei Plattformen.
Ein Release entsteht durch ein Versions-Tag (`git tag v0.2.0 && git push origin v0.2.0`): `.github/workflows/release.yml` baut die Pakete und legt einen Entwurf als GitHub-Release an.
Signierung/Notarisierung (macOS) und Code-Signing (Windows) sind nicht konfiguriert – unsignierte Builds lösen Warnungen von Gatekeeper bzw. SmartScreen aus.

## Architektur

```
src/main/       Electron-Hauptprozess: ssh2-Sessions, SFTP, Transfer-Queue, Sync, Terminal, Profil-Store
src/preload/    typisierte, minimale Brücke (contextBridge)
src/renderer/   React-UI (Zustand-Store, Monaco, xterm.js)
src/shared/     gemeinsame Typen, API- und Ereignis-Definitionen, Validierung
tests/          Unit-Tests (tests/unit) und Integrationstests gegen echten SFTP-Server
docs/           Architektur-Überblick
```

## Mitwirken & Lizenz

Beiträge sind willkommen – siehe [CONTRIBUTING.md](CONTRIBUTING.md). Sicherheitslücken bitte nach [SECURITY.md](SECURITY.md) melden.
Lizenz: [MIT](LICENSE).
