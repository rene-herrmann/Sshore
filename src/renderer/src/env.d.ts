/// <reference types="vite/client" />
import type { SshoreApi } from '@shared/api'

declare global {
  interface Window {
    api: SshoreApi
  }
  /** Version aus package.json, beim Build eingesetzt (electron.vite.config.ts). */
  const __APP_VERSION__: string
}
