# Security policy

Sshore handles credentials and files on remote servers, so we take security issues seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use
[private reporting on GitHub](https://github.com/rene-herrmann/Sshore/security/advisories/new)
("Report a vulnerability") instead. Describe how to reproduce the problem and which version is affected.

You will hear back once the report has been reviewed. Please give us reasonable time for a fix before publishing details.

## Supported versions

Security fixes are released for the latest published version.

## Security model (summary)

- The renderer runs without Node access (`contextIsolation`, `sandbox`) and with a Content Security Policy. The main process only accepts IPC calls from its own interface and checks all arguments.
- Passwords and passphrases never leave the main process and are only stored through the system keychain (`safeStorage`). If none is available (e.g. Linux without a keyring), saving is refused instead of storing them in plain text.
- Host keys are confirmed by fingerprint and remembered per `host:port`; changes trigger a clear warning.
- File names delivered by the server are checked (no path traversal on download or sync).
- Data loss protection: transfers write to a temporary file first; local deletion uses the trash and asks if there is none.
