# Sicherheitsrichtlinie

Sshore verwaltet Zugangsdaten und Dateien auf entfernten Servern – Sicherheitsprobleme nehmen wir ernst.

## Sicherheitslücke melden

Bitte **kein öffentliches Issue** eröffnen. Nutze stattdessen die
[private Meldung über GitHub](https://github.com/rene-herrmann/Sshore/security/advisories/new)
("Report a vulnerability"). Beschreibe, wie sich das Problem nachstellen lässt und welche Version betroffen ist.

Du bekommst eine Rückmeldung, sobald die Meldung geprüft wurde. Bitte gib uns angemessen Zeit für einen Fix, bevor du Details veröffentlichst.

## Unterstützte Versionen

Sicherheitskorrekturen erscheinen für die jeweils neueste veröffentlichte Version.

## Sicherheitsmodell (Kurzfassung)

- Der Renderer läuft ohne Node-Zugriff (`contextIsolation`, `sandbox`) und mit Content-Security-Policy. Der Main-Prozess akzeptiert IPC-Aufrufe nur von der eigenen Oberfläche und prüft alle Argumente.
- Passwörter und Passphrasen verlassen den Main-Prozess nie und werden nur über den System-Schlüsselbund (`safeStorage`) gespeichert. Ist keiner verfügbar (z. B. Linux ohne Keyring), wird das Speichern abgelehnt statt im Klartext zu erfolgen.
- Host-Keys werden per Fingerabdruck bestätigt und pro `host:port` gemerkt; Änderungen lösen eine deutliche Warnung aus.
- Vom Server gelieferte Dateinamen werden geprüft (kein Path-Traversal beim Download oder Sync).
- Datenverlust-Schutz: Übertragungen schreiben zuerst in eine temporäre Datei; lokales Löschen nutzt den Papierkorb und fragt nach, falls es keinen gibt.
