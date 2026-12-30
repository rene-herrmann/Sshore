import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * Only the app's own UI (dev server or bundled index.html) may call IPC channels.
 * Protects against foreign content in a frame/window triggering file access or connections.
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
