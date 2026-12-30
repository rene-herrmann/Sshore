import { ArrowDownToLine, ArrowUpFromLine, CheckCircle2, ChevronDown, ChevronUp, RotateCw, Trash2, X, XCircle } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TransferItem } from '@shared/types'
import { useStore } from '../store'
import { formatEta, formatSize, formatSpeed } from '../utils'
import { msg } from '@shared/i18n'

/** Rendering more rows at once would block the UI with very large queues. */
const MAX_ROWS = 200

function Row({ t }: { t: TransferItem }): React.JSX.Element {
  const pct = t.size > 0 ? Math.min(100, (t.transferred / t.size) * 100) : t.status === 'done' ? 100 : 0
  const eta = t.speed > 0 ? (t.size - t.transferred) / t.speed : 0
  const Dir = t.direction === 'upload' ? ArrowUpFromLine : ArrowDownToLine
  return (
    <div className={`tr-row ${t.status}`}>
      <Dir size={15} className="tr-dir" />
      <div className="tr-main">
        <div className="tr-name" title={t.direction === 'upload' ? `${t.localPath} → ${t.remotePath}` : `${t.remotePath} → ${t.localPath}`}>
          {t.name}
        </div>
        <div className="progress">
          <div className="bar" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <div className="tr-info">
        {t.status === 'active' && (
          <>
            <span>
              {formatSize(t.transferred)} / {formatSize(t.size)}
            </span>
            <span className="muted">
              {formatSpeed(t.speed)} {eta ? `· ${formatEta(eta)}` : ''}
            </span>
          </>
        )}
        {t.status === 'queued' && <span className="muted">{msg().waiting}</span>}
        {t.status === 'done' && (
          <span className="ok">
            <CheckCircle2 size={13} /> {formatSize(t.size)}
          </span>
        )}
        {t.status === 'error' && (
          <span className="err" title={t.error}>
            <XCircle size={13} /> {t.error}
          </span>
        )}
        {t.status === 'cancelled' && <span className="muted">{msg().cancelled}</span>}
      </div>
      <div className="tr-actions">
        {(t.status === 'active' || t.status === 'queued') && (
          <button type="button" className="icon-btn tiny" title={msg().cancel} onClick={() => void window.api.transfer.cancel(t.id)}>
            <X size={13} />
          </button>
        )}
        {(t.status === 'error' || t.status === 'cancelled') && (
          <button type="button" className="icon-btn tiny" title={msg().repeat} onClick={() => void window.api.transfer.retry(t.id)}>
            <RotateCw size={13} />
          </button>
        )}
      </div>
    </div>
  )
}

export function TransferPanel({ sessionId }: { sessionId: string }): React.JSX.Element | null {
  const transfers = useStore((s) => s.transfers)
  const order = useStore((s) => s.transferOrder)
  const [open, setOpen] = useState(false)
  const items = useMemo(() => order.map((id) => transfers[id]).filter((t) => t && t.sessionId === sessionId), [order, transfers, sessionId])

  const active = items.filter((t) => t.status === 'active')
  const queued = items.filter((t) => t.status === 'queued').length
  const done = items.filter((t) => t.status === 'done').length
  const failed = items.filter((t) => t.status === 'error').length
  const pending = items.filter((t) => t.status === 'active' || t.status === 'queued')
  const total = pending.reduce((n, t) => n + t.size, 0)
  const moved = pending.reduce((n, t) => n + t.transferred, 0)
  const speed = active.reduce((n, t) => n + t.speed, 0)
  const pct = total > 0 ? (moved / total) * 100 : pending.length ? 0 : 100

  // expand when new transfers start
  const wasBusy = useRef(false)
  useEffect(() => {
    const busy = pending.length > 0
    if (busy && !wasBusy.current) setOpen(true)
    wasBusy.current = busy
  }, [pending.length])

  if (!items.length) return null

  const finished = items.length - pending.length
  return (
    <div className={`transfers ${open ? 'open' : ''}`}>
      {/* biome-ignore lint/a11y/useSemanticElements: the header contains buttons itself, a <button> would be nested */}
      <div
        className="tr-head"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setOpen((o) => !o)
          }
        }}
      >
        <span className="tr-title">{msg().transfers}</span>
        {active.length + queued > 0 && (
          <span className="chip accent">
            {msg().activeCount(active.length + queued)}
            {speed > 0 ? ` · ${formatSpeed(speed)}` : ''}
          </span>
        )}
        {done > 0 && <span className="chip ok">{msg().doneCount(done)}</span>}
        {failed > 0 && <span className="chip err">{msg().failedCount(failed)}</span>}
        {pending.length > 0 && (
          <div className="progress slim head-progress">
            <div className="bar" style={{ width: `${pct}%` }} />
          </div>
        )}
        <div className="grow" />
        {pending.length > 0 && (
          <button
            type="button"
            className="btn sm ghost"
            onClick={(e) => {
              e.stopPropagation()
              void window.api.transfer.cancelAll(sessionId)
            }}
          >
            {msg().cancelAll}
          </button>
        )}
        {finished > 0 && (
          <button
            type="button"
            className="btn sm ghost"
            onClick={(e) => {
              e.stopPropagation()
              void window.api.transfer.clearFinished(sessionId)
            }}
          >
            <Trash2 size={13} /> {msg().clearFinished}
          </button>
        )}
        {open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
      </div>
      {open && (
        <div className="tr-list">
          {items
            .slice(-MAX_ROWS)
            .reverse()
            .map((t) => (
              <Row key={t.id} t={t} />
            ))}
          {items.length > MAX_ROWS && <div className="tr-more muted">{msg().olderEntries(items.length - MAX_ROWS)}</div>}
        </div>
      )}
    </div>
  )
}
