import type { AuthType, SiteInput } from './types'

const AUTH_TYPES: ReadonlyArray<AuthType> = ['password', 'key', 'agent']

/** Validierte Stammdaten eines Profils (ohne Geheimnis, ID und Lesezeichen). */
export type NormalizedSite = Omit<SiteInput, 'id' | 'bookmarks' | 'secret' | 'saveSecret'>

const optString = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * Prüft und bereinigt die Eingabe für ein Profil. Unbekannte Felder werden verworfen.
 * @throws Error mit verständlicher Meldung bei ungültigen Angaben
 */
export function normalizeSite(input: unknown): NormalizedSite {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const host = optString(raw.host)
  if (!host) throw new Error('Host fehlt')
  const username = optString(raw.username)
  if (!username) throw new Error('Benutzername fehlt')
  const port = raw.port === undefined || raw.port === '' ? 22 : Number(raw.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Ungültiger Port')
  if (!AUTH_TYPES.includes(raw.authType as AuthType)) throw new Error('Ungültige Authentifizierungsart')
  const authType = raw.authType as AuthType
  const privateKeyPath = optString(raw.privateKeyPath)
  if (authType === 'key' && !privateKeyPath) throw new Error('Kein privater Schlüssel angegeben')
  const color = typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : undefined
  return {
    name: optString(raw.name) ?? `${username}@${host}`,
    host,
    port,
    username,
    authType,
    privateKeyPath,
    remotePath: optString(raw.remotePath),
    localPath: optString(raw.localPath),
    folder: optString(raw.folder),
    color
  }
}

/** Schlüssel für die Known-Hosts-Tabelle (Hostnamen sind nicht case-sensitiv). */
export function hostKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`
}
