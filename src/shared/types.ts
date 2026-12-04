export type AuthType = 'password' | 'key' | 'agent'

/** Gespeichertes Profil. Geheimnisse (Passwort/Passphrase) verlassen den Main-Prozess nie. */
export interface SiteProfile {
  id: string
  name: string
  host: string
  port: number
  username: string
  authType: AuthType
  privateKeyPath?: string
  remotePath?: string
  localPath?: string
  folder?: string
  color?: string
  bookmarks: string[]
  /** true wenn ein Passwort/Passphrase gespeichert ist */
  hasSecret?: boolean
}

/** Eingabe vom Renderer beim Speichern/Verbinden. `secret` = Passwort bzw. Key-Passphrase. */
export interface SiteInput extends Omit<SiteProfile, 'id' | 'bookmarks' | 'hasSecret'> {
  id?: string
  bookmarks?: string[]
  secret?: string
  /** Secret im Profil speichern (verschlüsselt über OS-Keychain) */
  saveSecret?: boolean
}

export interface SessionInfo {
  id: string
  profileId?: string
  name: string
  host: string
  username: string
  color?: string
  homePath: string
  startRemotePath: string
  startLocalPath: string
}

export interface FileEntry {
  name: string
  path: string
  isDir: boolean
  isSymlink: boolean
  size: number
  /** ms seit Epoch */
  mtime: number
  /** POSIX mode (nur remote/unix) */
  mode?: number
}

export interface DirListing {
  path: string
  parent: string | null
  sep: '/' | '\\'
  entries: FileEntry[]
}

/** 'local' oder eine Session-ID */
export type FsTarget = string

export type TransferDirection = 'upload' | 'download'
export type TransferStatus = 'queued' | 'active' | 'done' | 'error' | 'cancelled'

export interface TransferItem {
  id: string
  sessionId: string
  direction: TransferDirection
  name: string
  localPath: string
  remotePath: string
  size: number
  transferred: number
  status: TransferStatus
  speed: number
  error?: string
  addedAt: number
  finishedAt?: number
}

export type SyncDirection = 'toRemote' | 'toLocal' | 'both'

export interface SyncOptions {
  sessionId: string
  localDir: string
  remoteDir: string
  direction: SyncDirection
  deleteExtraneous: boolean
}

export type SyncActionType = 'upload' | 'download' | 'deleteLocal' | 'deleteRemote' | 'mkdirLocal' | 'mkdirRemote' | 'conflict'

export interface SyncAction {
  id: string
  type: SyncActionType
  /** relativer Pfad mit '/' */
  rel: string
  isDir: boolean
  size: number
  /** ms, Quell-Änderungsdatum (für Up-/Downloads) */
  mtime: number
  reason: string
}

export interface HostKeyPrompt {
  requestId: string
  host: string
  port: number
  fingerprint: string
  /** gespeicherter, abweichender Fingerprint */
  previous?: string
}

export interface PasswordPrompt {
  requestId: string
  host: string
  username: string
  kind: 'password' | 'passphrase' | 'keyboard-interactive'
  prompt?: string
}

export interface TextFile {
  content: string
  size: number
  mtime: number
}

export interface AppSettings {
  theme: 'dark' | 'light' | 'system'
  accent: string
  concurrency: number
  showHidden: boolean
  editorFontSize: number
  confirmDelete: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  accent: '#6d7cff',
  concurrency: 3,
  showHidden: true,
  editorFontSize: 13,
  confirmDelete: true
}

export interface ExternalEditInfo {
  id: string
  sessionId: string
  remotePath: string
  localPath: string
  name: string
}
