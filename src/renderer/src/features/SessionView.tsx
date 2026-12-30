import { FileCode2, HardDrive, Plug, Plus, RotateCw, Terminal as TermIcon, Unplug, WifiOff, X } from 'lucide-react'
import { Spinner } from '../components/ui'
import { chooseDialog, newTabId, useStore, type Tab } from '../store'
import { EditorTab } from './EditorTab'
import { FilePane } from './FilePane'
import { TerminalTab } from './TerminalTab'
import { TransferPanel } from './TransferPanel'
import { msg } from '@shared/i18n'

export function SessionView({
  sessionId,
  visible,
  dark
}: {
  sessionId: string
  visible: boolean
  dark: boolean
}): React.JSX.Element | null {
  const session = useStore((s) => s.sessions[sessionId])
  const { openTab, closeTab, setActiveTab, reconnect, requestCloseSession } = useStore.getState()
  if (!session) return null

  const requestClose = async (tab: Tab): Promise<void> => {
    if (tab.kind === 'editor' && tab.dirty) {
      const c = await chooseDialog({
        title: msg().unsavedChanges,
        message: msg().unsavedClose(tab.title),
        choices: [
          { label: msg().cancel, value: 'cancel', variant: 'ghost' },
          { label: msg().discard, value: 'discard', variant: 'danger' }
        ]
      })
      if (c !== 'discard') return
    }
    closeTab(sessionId, tab.id)
  }

  const termCount = session.tabs.filter((tab) => tab.kind === 'terminal').length
  const lost = session.status !== 'connected'

  return (
    <div className="session" style={{ display: visible ? 'flex' : 'none' }}>
      <div className="subtabs" role="tablist">
        {session.tabs.map((t) => {
          const Icon = t.kind === 'files' ? HardDrive : t.kind === 'terminal' ? TermIcon : FileCode2
          return (
            <div
              key={t.id}
              className={`subtab ${session.activeTab === t.id ? 'on' : ''}`}
              role="tab"
              tabIndex={0}
              aria-selected={session.activeTab === t.id}
              onClick={() => setActiveTab(sessionId, t.id)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  setActiveTab(sessionId, t.id)
                }
              }}
              onAuxClick={(e) => e.button === 1 && t.kind !== 'files' && void requestClose(t)}
            >
              <Icon size={14} />
              <span className="subtab-title">{t.kind === 'files' ? msg().files : t.title}</span>
              {t.kind === 'editor' && t.dirty && <span className="dirty-dot" />}
              {t.kind !== 'files' && (
                <button
                  type="button"
                  className="icon-btn tiny"
                  onClick={(e) => {
                    e.stopPropagation()
                    void requestClose(t)
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )
        })}
        <button
          type="button"
          className="icon-btn"
          title={msg().newTerminal}
          onClick={() => openTab(sessionId, { id: newTabId(), kind: 'terminal', title: `Terminal ${termCount + 1}` })}
        >
          <Plus size={15} />
        </button>
        <div className="grow" />
        <span className="conn-chip">
          <span className={`status-dot ${lost ? 'bad' : 'good'}`} />
          {session.info.username}@{session.info.host}
        </span>
        <button type="button" className="btn sm ghost" onClick={() => void requestCloseSession(sessionId)}>
          <Unplug size={14} /> {msg().disconnect}
        </button>
      </div>

      <div className="session-body">
        {session.tabs.map((t) => {
          const active = visible && session.activeTab === t.id
          return (
            <div key={t.id} className="tab-content" style={{ display: session.activeTab === t.id ? 'flex' : 'none' }}>
              {t.kind === 'files' && (
                <div className="split">
                  <FilePane sessionId={sessionId} side="local" />
                  <FilePane sessionId={sessionId} side="remote" />
                </div>
              )}
              {t.kind === 'terminal' && <TerminalTab sessionId={sessionId} visible={active} dark={dark} />}
              {t.kind === 'editor' && (
                <EditorTab sessionId={sessionId} tabId={t.id} target={t.target} path={t.path} name={t.title} visible={active} dark={dark} />
              )}
            </div>
          )
        })}
        {lost && (
          <div className="lost-overlay">
            <div className="lost-card">
              {session.status === 'reconnecting' ? <Spinner size={26} /> : <WifiOff size={28} />}
              <h3>{session.status === 'reconnecting' ? msg().reconnecting : msg().disconnected}</h3>
              {session.lostReason && session.status !== 'reconnecting' && <p>{session.lostReason}</p>}
              <div className="row gap">
                <button
                  type="button"
                  className="btn primary"
                  disabled={session.status === 'reconnecting'}
                  onClick={() => void reconnect(sessionId)}
                >
                  <RotateCw size={14} /> {msg().reconnect}
                </button>
                <button type="button" className="btn" onClick={() => void requestCloseSession(sessionId)}>
                  <Plug size={14} /> {msg().close}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <TransferPanel sessionId={sessionId} />
    </div>
  )
}
