/**
 * Reine Hilfsfunktionen für Dateinamen und Pfade (ohne Electron-Abhängigkeiten, daher leicht testbar).
 */

/**
 * Prüft, ob ein vom Server gelieferter Dateiname sicher als einzelne Pfadkomponente verwendet werden kann.
 * Verhindert Path-Traversal ("../../x"), wenn Namen eines nicht vertrauenswürdigen Servers lokal zusammengesetzt werden.
 */
export function isSafeName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (name === '' || name === '.' || name === '..') return false
  if (name.includes('/') || name.includes('\0')) return false
  // Unter Windows ist der Backslash ein Pfadtrenner, unter Unix ein gültiges Namenszeichen.
  if (platform === 'win32') {
    if (/[\\:]/.test(name)) return false
    // Windows schneidet Punkte und Leerzeichen am Ende ab ("x.exe." wird zu "x.exe"); Gerätenamen (CON, NUL, COM1 …) sind keine Dateien
    if (/[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) return false
  }
  return true
}

/**
 * Namen auf dem Server: Nur was dort nie ein einzelner Eintrag sein kann, wird ausgeblendet. `:` und `\\` sind auf einem
 * Linux-Server gültige Zeichen und dürfen unter Windows nicht verschwinden; ob ein Name lokal geschrieben werden kann,
 * prüft `isSafeName` an der Stelle, an der ein lokaler Pfad entsteht.
 */
export function isSafeRemoteName(name: string): boolean {
  return isSafeName(name, 'linux')
}

/** Dateiendungen, die beim "Öffnen mit Standard-App" Code ausführen können. */
const RISKY_EXTENSIONS = new Set([
  'action',
  'app',
  'appimage',
  'applescript',
  'appref-ms',
  'bat',
  'chm',
  'cmd',
  'com',
  'command',
  'cpl',
  'desktop',
  'dmg',
  'docm',
  'dotm',
  'exe',
  'gadget',
  'hta',
  'inetloc',
  'jar',
  'jnlp',
  'js',
  'jse',
  'library-ms',
  'lnk',
  'msc',
  'msi',
  'msp',
  'mst',
  'pif',
  'pkg',
  'potm',
  'ppam',
  'pptm',
  'ps1',
  'ps1xml',
  'ps2',
  'psc1',
  'psc2',
  'pyw',
  'pyz',
  'pyzw',
  'reg',
  'run',
  'scf',
  'scpt',
  'scptd',
  'scr',
  'settingcontent-ms',
  'sh',
  'slk',
  'terminal',
  'url',
  'vb',
  'vbe',
  'vbs',
  'webloc',
  'workflow',
  'wsc',
  'wsf',
  'wsh',
  'xlam',
  'xlsm'
])

export function isRiskyToOpen(fileName: string): boolean {
  // Abschließende Punkte und Leerzeichen ignorieren: Windows entfernt sie, "x.exe." ist also "x.exe"
  const name = fileName.replace(/[. ]+$/, '')
  const i = name.lastIndexOf('.')
  if (i < 0) return false
  return RISKY_EXTENSIONS.has(name.slice(i + 1).toLowerCase())
}

/** Ersetzt führendes `~` durch das Home-Verzeichnis. */
export function expandTilde(path: string, home: string, sep: '/' | '\\' = '/'): string {
  if (path === '~') return home
  if (path.startsWith('~/') || path.startsWith('~\\')) {
    const rest = path.slice(2)
    return home.endsWith(sep) ? home + rest : home + sep + rest
  }
  return path
}
