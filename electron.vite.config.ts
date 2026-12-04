import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

/**
 * Content-Security-Policy als <meta>-Tag – wirkt auch beim Laden per file:// (anders als ein Response-Header).
 * Nur im Build: der Dev-Server braucht Inline-Skripte und WebSockets für Hot-Reload.
 * 'unsafe-inline' bei Styles ist für Monaco und xterm nötig.
 */
const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'"
].join('; ')

const cspPlugin = {
  name: 'sshore-csp',
  apply: 'build' as const,
  transformIndexHtml: (html: string): string => {
    const charset = /<meta charset="utf-8"\s*\/?>/i
    // Lieber der Build bricht ab, als dass die App ohne Content-Security-Policy ausgeliefert wird
    if (!charset.test(html))
      throw new Error('CSP: <meta charset> in src/renderer/index.html nicht gefunden – Plugin in electron.vite.config.ts anpassen')
    return html.replace(charset, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  preload: {
    resolve: { alias: { '@shared': resolve('src/shared') } }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: { '@renderer': resolve('src/renderer/src'), '@shared': resolve('src/shared') }
    },
    define: { __APP_VERSION__: JSON.stringify(version) },
    plugins: [react(), cspPlugin]
  }
})
