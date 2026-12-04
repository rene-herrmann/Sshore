import { app, BrowserWindow, Menu, type MenuItemConstructorOptions, nativeTheme, session as electronSession, shell } from 'electron'
import { join } from 'node:path'
import { externalEditor } from './external-edit'
import { registerIpc } from './ipc'
import { cancelAllPrompts, emit } from './prompts'
import { addQuitCheck, confirmQuit, resetDirtyCount } from './quit'
import { sessions } from './sessions'
import { store } from './store'
import { transfers } from './transfer'

addQuitCheck(() =>
  externalEditor.hasUnsynced()
    ? 'Extern bearbeitete Dateien haben Änderungen, die noch nicht auf den Server hochgeladen wurden.'
    : undefined
)

const isMac = process.platform === 'darwin'
const ignore = (): undefined => undefined

/**
 * Beendet alles, was nur über die Oberfläche erreichbar ist: Sitzungen, Übertragungen, externe Bearbeitungen.
 * Verschwindet die Oberfläche (Fenster schließen, Neuladen, Beenden), dürfen sie nicht unsichtbar weiterlaufen.
 * Erst aufräumen, solange die Verbindungen noch stehen (Übertragungen entfernen ihre temporären Dateien, der externe
 * Editor seine Temp-Ordner), dann trennen und speichern. Gleichzeitige Aufrufe teilen sich denselben Lauf.
 */
let tearingDown: Promise<void> | null = null
function tearDown(): Promise<void> {
  sessions.dropPending() // auch bei einem laufenden Teardown: die Oberfläche, die verbinden wollte, ist erneut verschwunden
  tearingDown ??= (async () => {
    // Nur die Sitzungen der verschwundenen Oberfläche: eine, die währenddessen neu entsteht, gehört der neuen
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
  // Probleme beim Laden des Datenspeichers anzeigen, sobald die Oberfläche ihre Ereignisse abonniert hat
  win.webContents.once('did-finish-load', () => {
    const warning = store.takeLoadWarning()
    if (warning) setTimeout(() => emit('toast', { kind: 'warning', text: warning }), 1000)
  })

  // Warnung vor Datenverlust (ungespeicherte Editoren, laufende Übertragungen).
  // Unter macOS beendet das Schließen des Fensters die App nicht, beendet aber alle Verbindungen (siehe `closed`).
  win.on('close', (e) => {
    if (!confirmQuit(win, isMac ? 'window' : 'app')) e.preventDefault()
  })
  // Offene Passwort-/Host-Key-Fragen enden, wenn die Oberfläche neu lädt oder verschwindet
  win.webContents.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) {
      cancelAllPrompts()
      resetDirtyCount() // die neu geladene Oberfläche meldet ihren Stand selbst
      void tearDown() // sie kennt die bisherigen Sitzungen nicht mehr
    }
  })
  win.on('closed', () => {
    cancelAllPrompts()
    resetDirtyCount()
    void tearDown() // unter macOS läuft die App weiter, die Verbindungen dürfen es nicht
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
 * Ansichtsmenü ohne die Standard-Einträge zum Neuladen: Ein Neuladen beendet alle Verbindungen und Übertragungen
 * (siehe `did-start-navigation`) und fragt deshalb vorher nach. Entwicklerwerkzeuge gibt es nur in der Entwicklung.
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
    label: 'Ansicht',
    submenu: [
      // Nicht Cmd/Strg+R: diese Taste aktualisiert die Dateiliste (FilePane)
      { label: 'Neu laden', accelerator: 'CmdOrCtrl+Alt+R', click: reload(false) },
      { label: 'Neu laden (ohne Cache)', accelerator: 'CmdOrCtrl+Alt+Shift+R', click: reload(true) },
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
    await store.load()
    nativeTheme.themeSource = store.getSettings().theme

    // Die Oberfläche braucht keine Browser-Berechtigungen außer dem Schreiben in die Zwischenablage.
    // (Die Content-Security-Policy steht als <meta>-Tag im gebauten index.html, siehe electron.vite.config.ts.)
    electronSession.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'))

    registerIpc()
    buildMenu()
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
