import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  FolderPlus,
  FolderSync,
  Monitor,
  Moon,
  Settings as SettingsIcon,
  Shield,
  Sun,
  Trash2
} from 'lucide-react'
import { useId, useMemo, useRef, useState } from 'react'
import type { SyncAction, SyncDirection, SyncOptions } from '@shared/types'
import { Modal, Spinner, Switch } from '../components/ui'
import { confirmDialog, useStore } from '../store'
import { errMsg, formatSize } from '../utils'
import { msg } from '@shared/i18n'

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
export const ACCENTS = ['#6d7cff', '#3b9cff', '#19c3a6', '#4cc16b', '#f5a524', '#ff6b6b', '#ff5c8a', '#a56bff']

export function SettingsModal(): React.JSX.Element {
  const settings = useStore((s) => s.settings)
  const update = useStore((s) => s.updateSettings)
  const close = (): void => useStore.getState().setModal(null)
  return (
    <Modal
      title={msg().settings}
      icon={SettingsIcon}
      onClose={close}
      width={500}
      footer={
        <button type="button" className="btn primary" onClick={close}>
          {msg().done}
        </button>
      }
    >
      <div className="settings">
        <div className="set-row">
          <div>
            <div className="set-title">{msg().appearance}</div>
            <div className="set-sub">{msg().appearanceHint}</div>
          </div>
          <div className="segmented compact">
            {(
              [
                ['system', msg().themeSystem, Monitor],
                ['light', msg().themeLight, Sun],
                ['dark', msg().themeDark, Moon]
              ] as const
            ).map(([v, l, I]) => (
              <button type="button" key={v} className={settings.theme === v ? 'on' : ''} onClick={() => void update({ theme: v })}>
                <I size={14} /> {l}
              </button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">{msg().language}</div>
          </div>
          <div className="segmented compact">
            {(
              [
                ['system', msg().themeSystem],
                ['en', 'English'],
                ['de', 'Deutsch']
              ] as const
            ).map(([v, l]) => (
              <button type="button" key={v} className={settings.language === v ? 'on' : ''} onClick={() => void update({ language: v })}>
                {l}
              </button>
            ))}
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">{msg().accentColor}</div>
          </div>
          <div className="swatches">
            {ACCENTS.map((c) => (
              <button
                type="button"
                key={c}
                className={`swatch ${settings.accent === c ? 'on' : ''}`}
                style={{ background: c }}
                onClick={() => void update({ accent: c })}
                aria-label={c}
              />
            ))}
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">{msg().parallelTransfers}</div>
            <div className="set-sub">{msg().parallelTransfersHint}</div>
          </div>
          <div className="stepper">
            <button type="button" className="icon-btn" onClick={() => void update({ concurrency: Math.max(1, settings.concurrency - 1) })}>
              −
            </button>
            <span>{settings.concurrency}</span>
            <button type="button" className="icon-btn" onClick={() => void update({ concurrency: Math.min(8, settings.concurrency + 1) })}>
              +
            </button>
          </div>
        </div>
        <div className="set-row">
          <div>
            <div className="set-title">{msg().editorFontSize}</div>
          </div>
          <div className="stepper">
            <button
              type="button"
              className="icon-btn"
              onClick={() => void update({ editorFontSize: Math.max(10, settings.editorFontSize - 1) })}
            >
              −
            </button>
            <span>{settings.editorFontSize}</span>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void update({ editorFontSize: Math.min(24, settings.editorFontSize + 1) })}
            >
              +
            </button>
          </div>
        </div>
        <Switch label={msg().showHiddenDefault} checked={settings.showHidden} onChange={(v) => void update({ showHidden: v })} />
        <Switch label={msg().confirmBeforeDelete} checked={settings.confirmDelete} onChange={(v) => void update({ confirmDelete: v })} />
        <p className="set-foot">
          Sshore {__APP_VERSION__} · {msg().passwordsFootnote}
        </p>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------------------------------------
// Permissions (chmod)
// ---------------------------------------------------------------------------------------------
export function ChmodModal({
  sessionId,
  entries
}: {
  sessionId: string
  entries: { name: string; path: string; isDir: boolean; mode?: number }[]
}): React.JSX.Element {
  const uid = useId()
  // Special bits (setuid/setgid/sticky) are preserved
  const [mode, setMode] = useState((entries[0]?.mode ?? 0o644) & 0o7777)
  // Text in the octal field while typing (null = derived from the permissions); otherwise the field could not be cleared
  const [octalText, setOctalText] = useState<string | null>(null)
  const [recursive, setRecursive] = useState(false)
  const [busy, setBusy] = useState(false)
  const { toast, bump, setModal } = useStore.getState()
  const hasDir = entries.some((e) => e.isDir)
  const close = (): void => setModal(null)

  const bit = (b: number): boolean => (mode & b) !== 0
  const toggle = (b: number): void => {
    setOctalText(null)
    setMode((m) => m ^ b)
  }
  const rows: [string, number][] = [
    [msg().owner, 0o100],
    [msg().group, 0o010],
    [msg().others, 0o001]
  ]

  const apply = async (): Promise<void> => {
    setBusy(true)
    try {
      for (const e of entries) await window.api.fs.chmod(sessionId, e.path, mode, recursive && e.isDir)
      toast('success', msg().permissionsChanged)
      bump(sessionId)
      close()
    } catch (e) {
      toast('error', errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={msg().changePermissions}
      icon={Shield}
      onClose={close}
      width={420}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close}>
            {msg().cancel}
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {msg().apply}
          </button>
        </>
      }
    >
      <p className="dialog-text">{entries.length === 1 ? entries[0].name : msg().entries(entries.length)}</p>
      <div className="perm-grid">
        <div className="perm-row head">
          <span />
          <span className="ph">{msg().read}</span>
          <span className="ph">{msg().write}</span>
          <span className="ph">{msg().execute}</span>
        </div>
        {rows.map(([label, x]) => (
          <div key={label} className="perm-row">
            <span className="pl">{label}</span>
            {[4, 2, 1].map((p) => (
              <input key={p} type="checkbox" checked={bit(x * p)} onChange={() => toggle(x * p)} />
            ))}
          </div>
        ))}
      </div>
      <div className="field" style={{ marginTop: 14 }}>
        <label htmlFor={`${uid}-octal`}>{msg().octal}</label>
        <input
          id={`${uid}-octal`}
          className="input mono"
          style={{ width: 90 }}
          maxLength={4}
          value={octalText ?? mode.toString(8).padStart(3, '0')}
          onChange={(e) => {
            const v = e.target.value
            if (!/^[0-7]{0,4}$/.test(v)) return
            setOctalText(v)
            if (v) setMode(parseInt(v, 8))
          }}
          onBlur={() => setOctalText(null)}
        />
      </div>
      {entries.length > 1 && <p className="dialog-text muted">{msg().permissionsForAll}</p>}
      {hasDir && <Switch label={msg().applyRecursively} checked={recursive} onChange={setRecursive} />}
      {hasDir && recursive && <p className="dialog-text muted">{msg().recursiveHint}</p>}
    </Modal>
  )
}

// ---------------------------------------------------------------------------------------------
// Synchronization
// ---------------------------------------------------------------------------------------------
const typeMeta: Record<SyncAction['type'], { label: () => string; Icon: typeof Trash2; cls: string }> = {
  upload: { label: () => msg().upload, Icon: ArrowUpFromLine, cls: 'ok' },
  download: { label: () => msg().download, Icon: ArrowDownToLine, cls: 'ok' },
  mkdirLocal: { label: () => msg().folderLocal, Icon: FolderPlus, cls: 'muted' },
  mkdirRemote: { label: () => msg().folderServer, Icon: FolderPlus, cls: 'muted' },
  deleteLocal: { label: () => msg().deleteLocal, Icon: Trash2, cls: 'err' },
  deleteRemote: { label: () => msg().deleteOnServer, Icon: Trash2, cls: 'err' },
  conflict: { label: () => msg().conflict, Icon: AlertTriangle, cls: 'caution' }
}

export function SyncModal({ sessionId }: { sessionId: string }): React.JSX.Element {
  const uid = useId()
  const session = useStore((s) => s.sessions[sessionId])
  const { toast, setModal, bump } = useStore.getState()
  const [localDir, setLocalDir] = useState(session?.localPath ?? '')
  const [remoteDir, setRemoteDir] = useState(session?.remotePath ?? '')
  const [direction, setDirection] = useState<SyncDirection>('toRemote')
  const [del, setDel] = useState(false)
  const [actions, setActions] = useState<SyncAction[] | null>(null)
  /** The options `actions` was computed with: exactly what is shown gets executed. */
  const [compared, setCompared] = useState<SyncOptions | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<'compare' | 'run' | null>(null)
  const [error, setError] = useState('')
  const close = (): void => setModal(null)
  const opts: SyncOptions = { sessionId, localDir, remoteDir, direction, deleteExtraneous: del }
  const latestOpts = useRef(opts)
  latestOpts.current = opts
  const sameOpts = (a: SyncOptions, b: SyncOptions): boolean =>
    a.localDir === b.localDir && a.remoteDir === b.remoteDir && a.direction === b.direction && a.deleteExtraneous === b.deleteExtraneous
  // Conflicts are informational only and cannot be selected
  const selectable = (actions ?? []).filter((a) => a.type !== 'conflict')

  const counts = useMemo(() => {
    const c: Partial<Record<SyncAction['type'], number>> = {}
    for (const a of actions ?? []) if (selected.has(a.id)) c[a.type] = (c[a.type] ?? 0) + 1
    return c
  }, [actions, selected])
  const bytes = (actions ?? [])
    .filter((a) => selected.has(a.id) && (a.type === 'upload' || a.type === 'download'))
    .reduce((n, a) => n + a.size, 0)

  const compare = async (): Promise<void> => {
    const used = opts
    setBusy('compare')
    setError('')
    setActions(null)
    setCompared(null)
    try {
      const a = await window.api.sync.compare(used)
      // If something changed in the meantime, the result no longer matches what the dialog shows
      if (!sameOpts(used, latestOpts.current)) return
      setActions(a)
      setCompared(used)
      // Conflicts are not resolved automatically, they are informational only
      setSelected(new Set(a.filter((x) => x.type !== 'conflict').map((x) => x.id)))
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy(null)
    }
  }

  const run = async (): Promise<void> => {
    if (!actions || !compared) return
    const deletes = (counts.deleteLocal ?? 0) + (counts.deleteRemote ?? 0)
    if (deletes > 0) {
      const where = [
        counts.deleteRemote ? msg().deletesOnServer(counts.deleteRemote) : '',
        counts.deleteLocal ? msg().deletesLocally(counts.deleteLocal) : ''
      ]
        .filter(Boolean)
        .join(msg().and)
      const ok = await confirmDialog(msg().confirmDeletion, msg().syncDeletes(where), msg().synchronize, true)
      if (!ok) return
    }
    setBusy('run')
    try {
      const { errors } = await window.api.sync.execute(
        compared,
        actions.filter((a) => selected.has(a.id))
      )
      if (errors.length) toast('error', msg().syncErrors(errors.length, errors[0]))
      else toast('info', msg().syncStarted)
      bump(sessionId)
      close()
    } catch (e) {
      setError(errMsg(e))
      setBusy(null)
    }
  }

  return (
    <Modal
      title={msg().syncFolders}
      icon={FolderSync}
      onClose={close}
      width={720}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close}>
            {msg().cancel}
          </button>
          <button type="button" className="btn" disabled={!!busy || !localDir || !remoteDir} onClick={() => void compare()}>
            {busy === 'compare' ? <Spinner /> : null} {msg().compare}
          </button>
          <button type="button" className="btn primary" disabled={!!busy || !actions || selected.size === 0} onClick={() => void run()}>
            {busy === 'run' ? <Spinner /> : null} {msg().synchronize} ({selected.size})
          </button>
        </>
      }
    >
      <div className="sync-paths">
        <div className="field">
          <label htmlFor={`${uid}-local`}>{msg().localFolder}</label>
          <input
            id={`${uid}-local`}
            className="input"
            value={localDir}
            onChange={(e) => {
              setLocalDir(e.target.value)
              setActions(null)
              setCompared(null)
            }}
            spellCheck={false}
          />
        </div>
        <ArrowLeftRight size={16} className="faint sync-arrow" />
        <div className="field">
          <label htmlFor={`${uid}-remote`}>{msg().serverFolder}</label>
          <input
            id={`${uid}-remote`}
            className="input"
            value={remoteDir}
            onChange={(e) => {
              setRemoteDir(e.target.value)
              setActions(null)
              setCompared(null)
            }}
            spellCheck={false}
          />
        </div>
      </div>
      <div className="segmented" style={{ margin: '14px 0 4px' }}>
        {(
          [
            ['toRemote', msg().toRemote, ArrowUpFromLine],
            ['toLocal', msg().toLocal, ArrowDownToLine],
            ['both', msg().bothWays, ArrowLeftRight]
          ] as const
        ).map(([v, l, I]) => (
          <button
            type="button"
            key={v}
            className={direction === v ? 'on' : ''}
            onClick={() => {
              setDirection(v)
              setActions(null)
              setCompared(null)
            }}
          >
            <I size={14} /> {l}
          </button>
        ))}
      </div>
      {direction !== 'both' && (
        <Switch
          label={direction === 'toRemote' ? msg().deleteOnServerExtraneous : msg().deleteLocalExtraneous}
          checked={del}
          onChange={(v) => {
            setDel(v)
            setActions(null)
            setCompared(null)
          }}
        />
      )}
      {error && <div className="form-error">{error}</div>}
      {actions && (
        <div className="sync-result">
          {actions.length === 0 ? (
            <div className="sync-empty">{msg().foldersIdentical}</div>
          ) : (
            <>
              <div className="sync-summary">
                {(Object.keys(counts) as SyncAction['type'][]).map((t) => (
                  <span key={t} className={`chip ${typeMeta[t].cls}`}>
                    {counts[t]} × {typeMeta[t].label()}
                  </span>
                ))}
                {bytes > 0 && <span className="chip">{formatSize(bytes)}</span>}
                <div className="grow" />
                <button
                  type="button"
                  className="btn sm ghost"
                  disabled={!selectable.length}
                  onClick={() =>
                    setSelected(selectable.every((a) => selected.has(a.id)) ? new Set() : new Set(selectable.map((a) => a.id)))
                  }
                >
                  {selectable.length > 0 && selectable.every((a) => selected.has(a.id)) ? msg().selectNone : msg().selectEverything}
                </button>
              </div>
              <div className="sync-list">
                {actions.map((a) => {
                  const m = typeMeta[a.type]
                  return (
                    <label key={a.id} className={`sync-row ${selected.has(a.id) ? '' : 'off'}`}>
                      <input
                        type="checkbox"
                        checked={selected.has(a.id)}
                        disabled={a.type === 'conflict'}
                        onChange={() =>
                          setSelected((s) => {
                            const n = new Set(s)
                            if (n.has(a.id)) n.delete(a.id)
                            else n.add(a.id)
                            return n
                          })
                        }
                      />
                      <m.Icon size={14} className={m.cls} />
                      <span className="sync-rel" title={a.rel}>
                        {a.rel}
                      </span>
                      <span className="muted sync-reason">{a.reason}</span>
                      <span className="muted sync-size">{a.isDir ? '' : formatSize(a.size)}</span>
                    </label>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  )
}
