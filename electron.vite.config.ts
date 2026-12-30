import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

/**
 * Content Security Policy as a <meta> tag – also applies when loading via file:// (unlike a response header).
 * Build only: the dev server needs inline scripts and WebSockets for hot reload.
 * 'unsafe-inline' for styles is required by Monaco and xterm.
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
    // Better to fail the build than ship the app without a Content Security Policy
    if (!charset.test(html))
      throw new Error('CSP: <meta charset> in src/renderer/index.html not found – adjust the plugin in electron.vite.config.ts')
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
