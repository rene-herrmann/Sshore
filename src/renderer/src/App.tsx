import { Plus, Server, Settings, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { DialogHost, Toasts } from './components/ui'
import { ConnectionsPage } from './features/ConnectionsPage'
import { ChmodModal, SettingsModal, SyncModal } from './features/Modals'
import { SessionView } from './features/SessionView'
import { useStore } from './store'
import { msg } from '@shared/i18n'

function useDark(): boolean {
  const theme = useStore((s) => s.settings.theme)
  const [sys, setSys] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const h = (e: MediaQueryListEvent): void => setSys(e.matches)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  return theme === 'dark' || (theme === 'system' && sys)
}

export default function App(): React.JSX.Element {
  const ready = useStore((s) => s.ready)
  const settings = useStore((s) => s.settings)
  const sessions = useStore((s) => s.sessions)
  const order = useStore((s) => s.sessionOrder)
  const active = useStore((s) => s.active)
  const modal = useStore((s) => s.modal)
  const dark = useDark()

  useEffect(() => {
    void useStore.getState().init()
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.dataset.theme = dark ? 'dark' : 'light'
    root.dataset.platform = window.api.platform
    root.style.setProperty('--accent', settings.accent)
    window.api.app.setTheme(settings.theme, dark)
  }, [dark, settings.accent, settings.theme])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault()
        useStore.getState().setModal({ kind: 'settings' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const { setActive, requestCloseSession, setModal } = useStore.getState()

  if (!ready) return <div className="app" />

  return (
    <div className="app">
      <header className="titlebar">
        <div className="tabstrip">
          <button type="button" className={`apptab home ${active === 'home' ? 'on' : ''}`} onClick={() => setActive('home')}>
            <Server size={14} />
            <span>{msg().connections}</span>
          </button>
          {order.map((id) => {
            const s = sessions[id]
            if (!s) return null
            return (
              <div
                key={id}
                role="tab"
                tabIndex={0}
                aria-selected={active === id}
                className={`apptab ${active === id ? 'on' : ''}`}
                onClick={() => setActive(id)}
                onKeyDown={(e) => e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && setActive(id)}
                onAuxClick={(e) => e.button === 1 && void requestCloseSession(id)}
              >
                <span
                  className={`dot ${s.status !== 'connected' ? 'lost' : ''}`}
                  style={{ background: s.status === 'connected' ? (s.info.color ?? 'var(--accent)') : undefined }}
                />
                <span className="apptab-title">{s.info.name}</span>
                <button
                  type="button"
                  className="icon-btn tiny"
                  onClick={(e) => {
                    e.stopPropagation()
                    void requestCloseSession(id)
                  }}
                  title={msg().closeConnection}
                >
                  <X size={12} />
                </button>
              </div>
            )
          })}
          <button type="button" className="icon-btn" title={msg().newConnection} onClick={() => setActive('home')}>
            <Plus size={15} />
          </button>
        </div>
        <div className="grow drag" />
        <button type="button" className="icon-btn nodrag" title={msg().settingsShortcut} onClick={() => setModal({ kind: 'settings' })}>
          <Settings size={16} />
        </button>
        <div className="overlay-gap" />
      </header>

      <div className="content">
        <div className="page" style={{ display: active === 'home' ? 'flex' : 'none' }}>
          <ConnectionsPage />
        </div>
        {order.map((id) => (
          <SessionView key={id} sessionId={id} visible={active === id} dark={dark} />
        ))}
      </div>

      {modal?.kind === 'settings' && <SettingsModal />}
      {modal?.kind === 'sync' && <SyncModal sessionId={modal.sessionId} />}
      {modal?.kind === 'chmod' && <ChmodModal sessionId={modal.sessionId} entries={modal.entries} />}
      <DialogHost />
      <Toasts />
    </div>
  )
}
