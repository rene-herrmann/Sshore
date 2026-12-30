import { BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import type { ExternalEditInfo, SiteInput, TransferDirection } from '@shared/types'
import { isSameFile } from './backends'
import { externalEditor } from './external-edit'
import { confirmRiskyOpen } from './open-guard'
import { answer, emit } from './prompts'
import { setDirtyCount } from './quit'
import { sessions } from './sessions'
import { store } from './store'
import { compare, execute } from './sync'
import { terminals } from './terminal'
import { transfers } from './transfer'
import { isTrustedUrl } from './trust'
import { msg } from '@shared/i18n'
import { localizeError } from '@shared/errors'

// ---------------------------------------------------------------------------------------------
// Registration: every call is checked for its sender
// ---------------------------------------------------------------------------------------------
// biome-ignore lint/suspicious/noExplicitAny: arguments come unchecked from the renderer and are validated in the handlers
type Handler = (...args: any[]) => unknown

function trusted(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return isTrustedUrl(e.senderFrame?.url ?? '')
}

function handle(channel: string, fn: Handler): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error(msg().senderNotAllowed)
    return fn(...args)
  })
}

/** Event without a reply (fire-and-forget). */
// biome-ignore lint/suspicious/noExplicitAny: see handler
function listen(channel: string, fn: (e: IpcMainEvent, ...args: any[]) => unknown): void {
  // Invalid input from the renderer must not cause an unhandled exception in the main process (not even asynchronously)
  const report = (err: unknown): void => console.error(`[sshore] ${channel}:`, err instanceof Error ? (err.stack ?? err.message) : err)
  ipcMain.on(channel, (e, ...args) => {
    if (!trusted(e)) return
    try {
      Promise.resolve(fn(e, ...args)).catch(report)
    } catch (err) {
      report(err)
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Argument checks (the renderer is considered untrusted)
// ---------------------------------------------------------------------------------------------
const str = (v: unknown, what = 'Argument'): string => {
  if (typeof v !== 'string') throw new Error(msg().invalid(what))
  return v
}
const strArray = (v: unknown, what = 'Argument'): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(msg().invalid(what))
  return v as string[]
}
const int = (v: unknown, min: number, max: number, what = 'Argument'): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(msg().invalid(what))
  return v
}

export function registerIpc(onSettingsChanged: () => void): void {
  // Profiles & settings
  handle('profiles:list', () => store.listProfiles())
  handle('profiles:save', (input: SiteInput) => store.saveProfile(input))
  handle('profiles:delete', (id) => store.deleteProfile(str(id)))
  handle('profiles:duplicate', (id) => store.duplicateProfile(str(id)))
  handle('profiles:setBookmarks', (id, b) => store.setBookmarks(str(id), strArray(b)))
  handle('settings:get', () => store.getSettings())
  handle('settings:set', (patch) => {
    const settings = store.setSettings(patch)
    onSettingsChanged()
    return settings
  })

  // Sessions
  handle('session:connect', (input: SiteInput) => sessions.connect(input))
  handle('session:reconnect', (id) => sessions.reconnect(str(id)))
  handle('session:disconnect', async (id) => {
    const sid = str(id)
    // Cancel the connection's transfers and let them clean up their temporary files while the connection is still up
    try {
      await transfers.settle(3000, sid)
      sessions.disconnect(sid)
    } finally {
      transfers.release(sid)
    }
  })

  // File system (local + remote)
  handle('fs:list', (target, path) => sessions.fs(str(target)).list(str(path)))
  handle('fs:mkdir', async (target, path) => {
    const fs = sessions.fs(str(target))
    if (await fs.stat(str(path))) throw new Error(msg().entryExists)
    await fs.mkdir(path)
  })
  handle('fs:rename', async (target, from, to) => {
    const fs = sessions.fs(str(target))
    if (str(from) === str(to)) return
    // On case-insensitive file systems "foo" → "Foo" is not a collision: both names are the same file.
    // On case-sensitive volumes (possible on macOS too) they are two files, so it remains a collision.
    if ((await fs.stat(to)) && !(target === 'local' && (await isSameFile(from, to)))) {
      throw new Error(msg().entryExists)
    }
    await fs.rename(from, to)
  })
  handle('fs:remove', (target, path, isDir, permanent) => sessions.fs(str(target)).remove(str(path), !!isDir, permanent === true))
  handle('fs:chmod', (target, path, mode, rec) => sessions.fs(str(target)).chmod(str(path), int(mode, 0, 0o7777, 'mode'), !!rec))
  handle('fs:readText', (target, path) => sessions.fs(str(target)).readText(str(path)))
  handle('fs:createFile', async (target, path) => {
    const fs = sessions.fs(str(target))
    if (await fs.stat(str(path))) throw new Error(msg().entryExists)
    await fs.writeText(path, '')
  })
  handle('fs:writeText', (target, path, content, mtime) => {
    if (mtime !== undefined && typeof mtime !== 'number') throw new Error(msg().invalid('argument'))
    return sessions.fs(str(target)).writeText(str(path), str(content, 'Inhalt'), mtime)
  })
  handle('fs:drives', () => sessions.localFs().drives())
  handle('fs:openLocal', async (path) => {
    const p = str(path)
    if (!(await confirmRiskyOpen(basename(p)))) return
    const err = await shell.openPath(p)
    if (err) throw new Error(err)
  })
  handle('fs:revealLocal', (path) => shell.showItemInFolder(str(path)))
  handle('fs:pickKeyFile', async () => {
    const options = {
      title: msg().choosePrivateKey,
      defaultPath: join(homedir(), '.ssh'),
      properties: ['openFile', 'showHiddenFiles'] as Array<'openFile' | 'showHiddenFiles'>
    }
    const win = BrowserWindow.getFocusedWindow()
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return r.canceled ? undefined : r.filePaths[0]
  })
  handle('fs:pickFolder', async () => {
    const options = { properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'> }
    const win = BrowserWindow.getFocusedWindow()
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return r.canceled ? undefined : r.filePaths[0]
  })

  // Transfers
  handle('transfer:enqueue', (sid, dir, sources, dest) => {
    const direction = dir as TransferDirection
    if (direction !== 'upload' && direction !== 'download') throw new Error(msg().invalid('direction'))
    // Do not await: preparation (traversing folders) runs in the background, errors arrive as a toast.
    transfers.enqueue(str(sid), direction, strArray(sources), str(dest)).catch((e: Error) => {
      emit('toast', { kind: 'error', text: msg().transferStartFailed(localizeError(e.message)) })
    })
  })
  handle('transfer:list', () => transfers.list())
  handle('transfer:cancel', (id) => transfers.cancel(str(id)))
  handle('transfer:cancelAll', (sid) => transfers.cancelAll(str(sid)))
  handle('transfer:retry', (id) => transfers.retry(str(id)))
  handle('transfer:clearFinished', (sid) => transfers.clearFinished(str(sid)))

  // Sync
  handle('sync:compare', (opts) => compare(opts))
  handle('sync:execute', (opts, actions) => execute(opts, actions))

  // External editing
  handle('edit:open', (sid, path): Promise<ExternalEditInfo> => externalEditor.open(str(sid), str(path)))
  handle('edit:stop', (id) => externalEditor.stop(str(id)))
  handle('edit:list', () => externalEditor.list())

  // Terminal
  handle('term:open', (sid, cols, rows) => terminals.open(str(sid), int(cols, 1, 1000), int(rows, 1, 500)))
  listen('term:write', (_e, id, data) => terminals.write(str(id), data))
  listen('term:resize', (_e, id, cols, rows) => terminals.resize(str(id), cols, rows))
  listen('term:close', (_e, id) => terminals.close(str(id)))

  // Prompts
  listen('prompt:answer', (_e, requestId, value) => answer(str(requestId), value))

  // App
  listen('app:setDirty', (_e, count) => setDirtyCount(count))
  listen('app:setTheme', (e, theme, dark) => {
    if (theme !== 'dark' && theme !== 'light' && theme !== 'system') return
    nativeTheme.themeSource = theme
    const win = BrowserWindow.fromWebContents(e.sender)
    if (win && process.platform !== 'darwin') {
      try {
        win.setTitleBarOverlay({ color: dark ? '#12141a' : '#eef0f5', symbolColor: dark ? '#cfd3dc' : '#2a2f3a' })
      } catch {
        /* overlay not available */
      }
    }
  })
}
