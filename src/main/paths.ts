/**
 * Pure helpers for file names and paths (no Electron dependencies, hence easy to test).
 */

/**
 * Checks whether a file name delivered by the server can safely be used as a single path component.
 * Prevents path traversal ("../../x") when names from an untrusted server are joined locally.
 */
export function isSafeName(name: string, platform: NodeJS.Platform = process.platform): boolean {
  if (name === '' || name === '.' || name === '..') return false
  if (name.includes('/') || name.includes('\0')) return false
  // On Windows the backslash is a path separator, on Unix a valid name character.
  if (platform === 'win32') {
    if (/[\\:]/.test(name)) return false
    // Windows strips trailing dots and spaces ("x.exe." becomes "x.exe"); device names (CON, NUL, COM1 …) are not files
    if (/[. ]$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(name)) return false
  }
  return true
}

/**
 * Names on the server: only what can never be a single entry there is hidden. `:` and `\\` are valid characters on a
 * Linux server and must not disappear on Windows; whether a name can be written locally is
 * checked by `isSafeName` where a local path is built.
 */
export function isSafeRemoteName(name: string): boolean {
  return isSafeName(name, 'linux')
}

/** File extensions that can execute code when "opened with the default app". */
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
  // Ignore trailing dots and spaces: Windows removes them, so "x.exe." is "x.exe"
  const name = fileName.replace(/[. ]+$/, '')
  const i = name.lastIndexOf('.')
  if (i < 0) return false
  return RISKY_EXTENSIONS.has(name.slice(i + 1).toLowerCase())
}

/** Replaces a leading `~` with the home directory. */
export function expandTilde(path: string, home: string, sep: '/' | '\\' = '/'): string {
  if (path === '~') return home
  if (path.startsWith('~/') || path.startsWith('~\\')) {
    const rest = path.slice(2)
    return home.endsWith(sep) ? home + rest : home + sep + rest
  }
  return path
}
