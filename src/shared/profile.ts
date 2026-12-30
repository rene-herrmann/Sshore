import type { AuthType, SiteInput } from './types'
import { msg } from '@shared/i18n'

const AUTH_TYPES: ReadonlyArray<AuthType> = ['password', 'key', 'agent']

/** Validated core data of a profile (without secret, ID and bookmarks). */
export type NormalizedSite = Omit<SiteInput, 'id' | 'bookmarks' | 'secret' | 'saveSecret'>

const optString = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

/**
 * Validates and cleans the input for a profile. Unknown fields are discarded.
 * @throws Error with a readable message on invalid values
 */
export function normalizeSite(input: unknown): NormalizedSite {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const host = optString(raw.host)
  if (!host) throw new Error(msg().hostMissing)
  const username = optString(raw.username)
  if (!username) throw new Error(msg().usernameMissing)
  const port = raw.port === undefined || raw.port === '' ? 22 : Number(raw.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(msg().invalidPort)
  if (!AUTH_TYPES.includes(raw.authType as AuthType)) throw new Error(msg().invalidAuthType)
  const authType = raw.authType as AuthType
  const privateKeyPath = optString(raw.privateKeyPath)
  if (authType === 'key' && !privateKeyPath) throw new Error(msg().noKey)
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

/** Key for the known hosts table (host names are not case-sensitive). */
export function hostKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`
}
