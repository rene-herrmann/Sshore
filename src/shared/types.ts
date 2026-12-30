export type AuthType = 'password' | 'key' | 'agent'

/** Stored profile. Secrets (password/passphrase) never leave the main process. */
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
  /** true if a password/passphrase is stored */
  hasSecret?: boolean
}

/** Input from the renderer when saving/connecting. `secret` = password or key passphrase. */
export interface SiteInput extends Omit<SiteProfile, 'id' | 'bookmarks' | 'hasSecret'> {
  id?: string
  bookmarks?: string[]
  secret?: string
  /** Store the secret in the profile (encrypted via OS keychain) */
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
  /** ms since epoch */
  mtime: number
  /** POSIX mode (remote/unix only) */
  mode?: number
}

export interface DirListing {
  path: string
  parent: string | null
  sep: '/' | '\\'
  entries: FileEntry[]
}

/** 'local' or a session ID */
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
  /** relative path with '/' */
  rel: string
  isDir: boolean
  size: number
  /** ms, source modification time (for uploads/downloads) */
  mtime: number
  reason: string
}

export interface HostKeyPrompt {
  requestId: string
  host: string
  port: number
  fingerprint: string
  /** stored, differing fingerprint */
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
  language: 'en' | 'de' | 'system'
  accent: string
  concurrency: number
  showHidden: boolean
  editorFontSize: number
  confirmDelete: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  language: 'system',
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
