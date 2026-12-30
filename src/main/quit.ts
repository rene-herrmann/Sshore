import { dialog, type BrowserWindow } from 'electron'
import { transfers } from './transfer'
import { msg } from '@shared/i18n'

let dirtyEditors = 0
let confirmed = false

/** Additional reasons for a confirmation, registered by other modules (e.g. external edits not uploaded). */
const checks: Array<() => string | undefined> = []
export function addQuitCheck(check: () => string | undefined): void {
  checks.push(check)
}

/** Reported by the renderer: number of editor tabs with unsaved changes. */
export function setDirtyCount(n: unknown): void {
  dirtyEditors = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0
}

/** The UI is gone (window closed or reloaded): its reported counter no longer applies. */
export function resetDirtyCount(): void {
  dirtyEditors = 0
}

/**
 * `app`: the application quits. `window`: only the window closes (macOS: the app keeps running, but its connections
 * end with the window). `reload`: the UI reloads, connections and transfers end as well.
 */
export type QuitScope = 'app' | 'window' | 'reload'

const TEXTS: Record<QuitScope, () => { message: string; confirm: string }> = {
  app: () => ({ message: msg().quitApp, confirm: msg().quitAppConfirm }),
  window: () => ({ message: msg().quitWindow, confirm: msg().quitWindowConfirm }),
  reload: () => ({ message: msg().quitReload, confirm: msg().quitReloadConfirm })
}

/**
 * Asks for confirmation if closing/quitting would lose data
 * (unsaved editor changes, when quitting also running transfers). `true` = may quit.
 */
export function confirmQuit(win?: BrowserWindow | null, scope: QuitScope = 'app'): boolean {
  if (confirmed) return true
  const reasons: string[] = []
  if (dirtyEditors > 0) reasons.push(msg().quitDirtyEditors(dirtyEditors))
  // Also when closing the window: without a UI there is no access to connections and transfers, so they are ended
  if (transfers.hasPending()) reasons.push(msg().quitTransfers)
  for (const check of checks) {
    const reason = check()
    if (reason) reasons.push(reason)
  }
  if (!reasons.length) return true
  if (scope === 'reload') reasons.push(msg().quitReloadDisconnects)
  const options = {
    type: 'warning' as const,
    buttons: [msg().cancel, TEXTS[scope]().confirm],
    defaultId: 0,
    cancelId: 0,
    message: TEXTS[scope]().message,
    detail: reasons.join('\n')
  }
  const response = win && !win.isDestroyed() ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)
  if (response !== 1) return false
  // Only a confirmed quit of the app applies to the following steps (window close, before-quit);
  // a confirmed window close must not disable later confirmations.
  if (scope === 'app') confirmed = true
  return true
}
