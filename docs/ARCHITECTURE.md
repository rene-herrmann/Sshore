# Architektur

```
┌────────────── Renderer (React, sandboxed) ──────────────┐
│  features/*  ←→  store.ts (Zustand)  ←→  window.api     │
└──────────────────────────────┬───────────────────────────┘
                               │ contextBridge (src/preload)
┌──────────────────────────────┴───────────────────────────┐
│ Main-Prozess: ipc.ts (Absender- & Argumentprüfung)       │
│   sessions ─ ssh2 Client, Host-Key-Prüfung, Passwörter   │
│   backends ─ FsBackend: LocalFs | RemoteFs (SFTP)        │
│   transfer ─ Warteschlange, temp. Datei → Umbenennen     │
│   sync / diff ─ Ordnervergleich (diff.ts ist rein)       │
│   external-edit, terminal, store, quit, prompts          │
└───────────────────────────────────────────────────────────┘
```

## Verzeichnisse

| Pfad | Inhalt |
| --- | --- |
| `src/shared/` | Typen und Verträge zwischen Main und Renderer: `types.ts`, `api.ts` (Methoden), `events.ts` (Ereignisse), reine Validierung (`settings.ts`, `profile.ts`) |
| `src/main/` | Hauptprozess. Dateien ohne Electron-Import (`paths.ts`, `diff.ts`) sind reine Funktionen und direkt unit-testbar |
| `src/preload/` | Dünne, typisierte Brücke; nur Kanäle aus `EVENT_CHANNELS` werden durchgereicht |
| `src/renderer/src/` | UI: `store.ts` (Zustand), `features/` (Seiten/Tabs), `components/ui.tsx` (Dialoge, Menü, Toasts), `utils.ts` (reine Helfer) |
| `tests/unit/` | Unit-Tests (laufen überall) |
| `tests/sftp.integration.test.ts` | Tests gegen einen echten SFTP-Server (nur mit `SSHORE_TEST_SSH`) |

## Neue IPC-Funktion hinzufügen

1. Signatur in `src/shared/api.ts` (`SshoreApi`) ergänzen; für Ereignisse an den Renderer `src/shared/events.ts` (`SshoreEvents` **und** `EVENT_CHANNELS`).
2. Handler in `src/main/ipc.ts` über `handle(...)`/`listen(...)` registrieren und **alle Argumente prüfen** (`str`, `int`, `strArray`) – der Renderer gilt als nicht vertrauenswürdig.
3. In `src/preload/index.ts` mit `inv('kanal')` bzw. `send('kanal')` verdrahten.
4. In `src/renderer/src/mockApi.ts` eine Demo-Implementierung ergänzen.

## Leitlinien für Dateioperationen

- **Nie still Daten zerstören.** Schreibende Vorgänge (Übertragungen, Editor, externes Bearbeiten) gehen zuerst in die versteckte Datei `.sshore-<id>.part` im selben Ordner und ersetzen das Ziel erst nach Erfolg (`src/main/atomic.ts`). Rechte (schon beim Anlegen), Besitzer/Gruppe (soweit erlaubt) und Symlinks der alten Datei bleiben erhalten; ACLs, erweiterte Attribute und Hardlinks nicht. Ohne SFTP-Erweiterung `posix-rename` wird das Original vor dem Austausch zur Seite gelegt und bei einem Fehler zurückgeholt. Nur wenn im Ordner keine Datei angelegt werden darf, wird direkt geschrieben. Löschen lokal → Papierkorb; ohne Papierkorb zuerst nachfragen.
- **Server-Daten sind nicht vertrauenswürdig.** Listings filtern nur Namen, die auf dem Server nie ein einzelner Eintrag sein können (`isSafeRemoteName`; `:` und `\\` bleiben sichtbar). Sobald ein Servername zu einem **lokalen** Pfad wird (Download, Sync), muss er mit `isSafeName` (plattformabhängig) geprüft werden.
- **Unvollständige Daten nicht als vollständig behandeln.** Der Sync bricht bei Lesefehlern ab, statt mit einem lückenhaften Baum zu vergleichen.
- Fehlercodes zwischen Main und Renderer sind kurze Konstanten (`CONFLICT`, `BINARY`, `TOO_LARGE`, `NOT_UTF8`, `TRASH_UNAVAILABLE`), die der Renderer in Texte übersetzt.
