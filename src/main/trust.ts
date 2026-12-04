import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Nur die eigene Oberfläche (Dev-Server bzw. gebündelte index.html) darf IPC-Kanäle aufrufen.
 * Schützt davor, dass fremder Inhalt in einem Frame/Fenster Dateizugriffe oder Verbindungen auslöst.
 */
export function isTrustedUrl(url: string): boolean {
  try {
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (dev) return new URL(url).origin === new URL(dev).origin
    return url.startsWith(pathToFileURL(join(__dirname, '../renderer/index.html')).href)
  } catch {
    return false
  }
}
