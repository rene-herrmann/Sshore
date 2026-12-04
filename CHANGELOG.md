# Änderungsprotokoll

Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach [SemVer](https://semver.org/lang/de/).

## [Unveröffentlicht]

## [0.1.0] – 2026-12-04 (Initial preview version)

Erste Vorschau von **Sshore**. Noch ohne Signierung/Notarisierung; ungetestet auf echten Windows-/macOS-Installationen.

### Hinzugefügt
- Verbindungsmanager mit Profilen, Lesezeichen, Passwort-, Schlüssel- und Tastatur-interaktiver Anmeldung sowie Host-Key-Prüfung.
- Dual-Pane-Explorer (lokal und Server) mit Drag & Drop, Umbenennen, Löschen (lokal in den Papierkorb), Rechte ändern (auch rekursiv) und Verlauf.
- Warteschlange für Übertragungen mit Parallelität pro Verbindung, Fortschritt, Abbrechen und Wiederholen.
- Editor (Monaco) für lokale und Serverdateien sowie „Extern bearbeiten“ mit automatischem Hochladen beim Speichern.
- Ordner-Synchronisation (Lokal → Server, Server → Lokal, Beidseitig) mit Vorschau, Konflikterkennung und bestätigtem Löschen.
- Integriertes Terminal (SSH-Shell).
- Tastaturbedienung und ARIA-Rollen für Profilliste, Tabs, Dateiliste und Übertragungsleiste.

### Sicherheit und Datensicherheit
- Dateien werden atomar geschrieben (temporäre Datei + Austausch, lokal wie per SFTP): bei Fehler, Abbruch oder Verbindungsverlust bleibt das Original erhalten; Rechte und Symlinks bleiben erhalten.
- Rückfragen vor Datenverlust: beim Trennen, Schließen, Neuladen und Beenden mit ungespeicherten Editor-Tabs, laufenden Übertragungen oder nicht hochgeladenen externen Änderungen; bei zwischenzeitlicher Änderung auf dem Server vor dem Überschreiben.
- Namen aus Server-Antworten werden validiert (Pfad-Traversal, Windows-Sonderfälle); ausführbare Dateitypen werden erst nach Rückfrage geöffnet.
- Gespeicherte Passwörter liegen im System-Schlüsselbund und werden nur an das Ziel gesendet, für das sie gespeichert wurden.
- IPC-Aufrufe werden auf Absender und Argumente geprüft; strikte Content-Security-Policy; Browser-Berechtigungen werden verweigert.
- Eine defekte Datenspeicher-Datei wird gesichert (`.corrupt-…`), statt überschrieben zu werden.

### Entwicklung
- Lint und Formatierung mit [Biome](https://biomejs.dev); Unit-Tests für die Kernlogik und Integrationstests gegen einen lokalen OpenSSH-Server; CI führt Lint, Typecheck und Tests aus.
- Demo-Modus mit Mock-API (`npm run build:demo`), im Produktivbuild deaktiviert.
