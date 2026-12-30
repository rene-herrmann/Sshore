import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { msg } from '@shared/i18n'

async function boot(): Promise<void> {
  const root = document.getElementById('root')
  if (!root) throw new Error('Root element #root is missing')
  if (!window.api) {
    // Without the Electron preload (plain browser) the UI only runs in development mode or in the demo build against a simulated API.
    // In a normal build that would be misleading: the app would fake connections.
    if (import.meta.env.DEV || import.meta.env.VITE_DEMO) {
      const { installMockApi } = await import('./mockApi')
      installMockApi()
    } else {
      root.textContent = msg().preloadMissing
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
