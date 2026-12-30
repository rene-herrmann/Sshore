import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, nativeTheme, session as electronSession, shell } from 'electron'
import { join } from 'node:path'
import { externalEditor } from './external-edit'
import { registerIpc } from './ipc'
import { cancelAllPrompts, emit } from './prompts'
import { addQuitCheck, confirmQuit, resetDirtyCount } from './quit'
import { sessions } from './sessions'
import { store } from './store'
import { transfers } from './transfer'
import { msg, resolveLanguage, setLanguage } from '@shared/i18n'

addQuitCheck(() => (externalEditor.hasUnsynced() ? msg().quitExternalEdits : undefined))

const isMac = process.platform === 'darwin'
const ignore = (): undefined => undefined

/**
 * Ends everything that is only reachable through the UI: sessions, transfers, external edits.
 * If the UI goes away (window close, reload, quit), they must not keep running invisibly.
 * Clean up first, while the connections are still up (transfers remove their temporary files, the external
 * editor its temp folders), then disconnect and save. Concurrent calls share the same run.
 */
let tearingDown: Promise<void> | null = null
function tearDown(): Promise<void> {
  sessions.dropPending() // also during a running teardown: the UI that wanted to connect is gone again
  tearingDown ??= (async () => {
    // Only the sessions of the UI that went away: one created in the meantime belongs to the new one
    const ids = sessions.ids()
    await transfers.settle(3000).catch(ignore)
    await externalEditor.stopAll().catch(ignore)
    sessions.disconnectAll(ids)
    await store.flush().catch(ignore)
  })().finally(() => {
    tearingDown = null
  })
  return tearingDown
}

function createWindow(): void {
  const dark = nativeTheme.shouldUseDarkColors
  const win = new BrowserWindow({
    width: 1360,
    height: 840,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: dark ? '#0e1015' : '#f4f5f9',
    title: 'Sshore',
    icon: isMac ? undefined : app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../resources/icon.png'),
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    trafficLightPosition: isMac ? { x: 16, y: 14 } : undefined,
    titleBarOverlay: isMac ? undefined : { color: dark ? '#12141a' : '#eef0f5', symbolColor: dark ? '#cfd3dc' : '#2a2f3a', height: 44 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())
  // Show problems from loading the data store once the UI has subscribed to its events
  win.webContents.once('did-finish-load', () => {
    const warning = store.takeLoadWarning()
    if (warning) setTimeout(() => emit('toast', { kind: 'warning', text: warning }), 1000)
  })

  // Warn about data loss (unsaved editors, running transfers).
  // On macOS closing the window does not quit the app, but it ends all connections (see `closed`).
  win.on('close', (e) => {
    if (!confirmQuit(win, isMac ? 'window' : 'app')) e.preventDefault()
  })
  // Pending password/host key prompts end when the UI reloads or goes away
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) {
      cancelAllPrompts()
      resetDirtyCount() // the reloaded UI reports its state itself
      void tearDown() // it no longer knows the previous sessions
    }
  })
  win.on('closed', () => {
    cancelAllPrompts()
    resetDirtyCount()
    void tearDown() // on macOS the app keeps running, the connections must not
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault()
  })

  if (process.env['ELECTRON_RENDERER_URL']) void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

/**
 * View menu without the default reload entries: a reload ends all connections and transfers
 * (see `did-start-navigation`) and therefore asks first. Developer tools only exist in development.
 */
function viewMenu(): MenuItemConstructorOptions {
  const reload =
    (force: boolean) =>
    (_item: unknown, win: Electron.BaseWindow | undefined): void => {
      const w = win instanceof BrowserWindow ? win : BrowserWindow.getFocusedWindow()
      if (!w || !confirmQuit(w, 'reload')) return
      if (force) w.webContents.reloadIgnoringCache()
      else w.webContents.reload()
    }
  return {
    label: msg().menuView,
    submenu: [
      // Not Cmd/Ctrl+R: that key refreshes the file list (FilePane)
      { label: msg().menuReload, accelerator: 'CmdOrCtrl+Alt+R', click: reload(false) },
      { label: msg().menuReloadNoCache, accelerator: 'CmdOrCtrl+Alt+Shift+R', click: reload(true) },
      ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' }
    ]
  }
}

/** Applies the configured UI language to everything the main process shows. */
function applyLanguage(): void {
  setLanguage(resolveLanguage(store.getSettings().language, app.getLocale()))
  buildMenu()
}

function buildMenu(): void {
  if (!isMac && app.isPackaged) {
    Menu.setApplicationMenu(null)
    return
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      { role: 'editMenu' as const },
      viewMenu(),
      { role: 'windowMenu' as const }
    ])
  )
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0]
    if (w) {
      if (w.isMinimized()) w.restore()
      w.focus()
    }
  })

  app.whenReady().then(async () => {
    setLanguage(resolveLanguage('system', app.getLocale())) // for warnings raised while loading
    await store.load()
    applyLanguage()
    nativeTheme.themeSource = store.getSettings().theme

    // The UI needs no browser permissions other than writing to the clipboard.
    // (The Content Security Policy is a <meta> tag in the built index.html, see electron.vite.config.ts.)
    electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'))

    registerIpc(applyLanguage)
    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })

  let cleaned = false
  app.on('before-quit', (e) => {
    if (cleaned) return
    if (!confirmQuit(BrowserWindow.getAllWindows()[0])) {
      e.preventDefault()
      return
    }
    e.preventDefault()
    cleaned = true
    void tearDown().then(() => app.quit())
  })
}
