import type { HostKeyPrompt, PasswordPrompt, TransferItem } from './types'

export interface EditUploadResult {
  id: string
  name: string
  ok: boolean
  conflict?: boolean
  error?: string
}

/** Events from the main process to the renderer: channel name → arguments. */
export interface SshoreEvents {
  'session:closed': [{ id: string; reason: string }]
  'transfer:update': [TransferItem[]]
  'transfer:reset': [TransferItem[]]
  'transfer:idle': [string[]]
  toast: [{ kind: 'info' | 'success' | 'error' | 'warning'; text: string }]
  'edit:changed': []
  'edit:uploaded': [EditUploadResult]
  'prompt:hostkey': [HostKeyPrompt]
  'prompt:password': [PasswordPrompt]
  /** An open prompt (host key/password) is moot, e.g. because the connection has failed meanwhile. */
  'prompt:cancel': [string]
  'term:data': [string, Uint8Array]
  'term:closed': [string]
}

/** Allowed channels (the preload forwards only these to the renderer). */
export const EVENT_CHANNELS: ReadonlyArray<keyof SshoreEvents> = [
  'session:closed',
  'transfer:update',
  'transfer:reset',
  'transfer:idle',
  'toast',
  'edit:changed',
  'edit:uploaded',
  'prompt:hostkey',
  'prompt:password',
  'prompt:cancel',
  'term:data',
  'term:closed'
]
