import { afterEach, describe, expect, it } from 'vitest'
import { localizeError } from '../../src/shared/errors'
import { msg, setLanguage } from '../../src/shared/i18n'

afterEach(() => setLanguage('en'))

describe('localizeError', () => {
  it('translates system, SFTP and ssh2 errors and keeps the details', () => {
    setLanguage('de')
    expect(localizeError('connect ECONNREFUSED 10.0.0.1:22')).toBe('Verbindung abgelehnt (connect ECONNREFUSED 10.0.0.1:22)')
    expect(localizeError("ENOENT: no such file or directory, open '/x'")).toMatch(/^Datei oder Ordner nicht gefunden \(/)
    expect(localizeError('Permission denied')).toBe('Zugriff verweigert (Permission denied)')
    expect(localizeError('All configured authentication methods failed')).toMatch(/^Anmeldung fehlgeschlagen/)
  })
  it('leaves unknown messages, codes and our own texts unchanged', () => {
    for (const m of ['CONFLICT', 'BINARY', 'NOT_UTF8', 'something odd', msg().connectTimeout, localizeError('Permission denied')])
      expect(localizeError(m)).toBe(m)
  })
})
