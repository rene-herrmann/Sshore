import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

async function boot(): Promise<void> {
  const root = document.getElementById('root')
  if (!root) throw new Error('Wurzelelement #root fehlt')
  if (!window.api) {
    // Ohne Electron-Preload (reiner Browser) läuft die UI nur im Entwicklungsmodus oder im Demo-Build gegen eine simulierte API.
    // In einem normalen Build wäre das irreführend: die App würde Verbindungen vortäuschen.
    if (import.meta.env.DEV || import.meta.env.VITE_DEMO) {
      const { installMockApi } = await import('./mockApi')
      installMockApi()
    } else {
      root.textContent = 'Sshore konnte nicht gestartet werden: Die Verbindung zum Hauptprozess fehlt (Preload nicht geladen).'
      return
    }
  }
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}
void boot()
