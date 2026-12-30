import { AlertTriangle, CheckCircle2, Info, Loader2, ShieldAlert, X, XCircle, type LucideIcon } from 'lucide-react'
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { closeAsk, useStore, type AskDialog } from '../store'
import { msg } from '@shared/i18n'

// ---------------------------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------------------------
/** Open dialogs in opening order: Escape only applies to the topmost one. */
const modalStack: symbol[] = []

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 480,
  icon: Icon
}: {
  title: string
  onClose?: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
  icon?: LucideIcon
}): React.JSX.Element {
  const token = useRef(Symbol('modal')).current
  useEffect(() => {
    modalStack.push(token)
    return () => {
      const i = modalStack.indexOf(token)
      if (i >= 0) modalStack.splice(i, 1)
    }
  }, [token])
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !onClose) return
      // If another dialog is on top (e.g. a confirmation), Escape only closes that one
      if (modalStack[modalStack.length - 1] !== token) return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, token])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop is only a convenience, Escape and the close button are the keyboard paths
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="modal" style={{ width }} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          {Icon && <Icon size={18} className="modal-icon" />}
          <h2>{title}</h2>
          {onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label={msg().close}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Spinner({ size = 16 }: { size?: number }): React.JSX.Element {
  return <Loader2 size={size} className="spin" />
}

export function Switch({
  checked,
  onChange,
  label
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}): React.JSX.Element {
  return (
    <div className="switch-row">
      <span>{label}</span>
      <button
        type="button"
        className={`switch ${checked ? 'on' : ''}`}
        onClick={() => onChange(!checked)}
        role="switch"
        aria-checked={checked}
        aria-label={label}
      >
        <span className="knob" />
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------------------------
const toastIcons = { info: Info, success: CheckCircle2, error: XCircle, warning: AlertTriangle }

export function Toasts(): React.JSX.Element {
  const toasts = useStore((s) => s.toasts)
  const dismiss = useStore((s) => s.dismissToast)
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => {
        const I = toastIcons[t.kind]
        return (
          <button type="button" key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)} title={msg().close}>
            <I size={16} />
            <span>{t.text}</span>
          </button>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------------------------
export interface MenuItem {
  label?: string
  icon?: LucideIcon
  onClick?: () => void
  danger?: boolean
  disabled?: boolean
  separator?: boolean
  hint?: string
}

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x, y })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      x: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(y, window.innerHeight - r.height - 8))
    })
  }, [x, y])

  useEffect(() => {
    const close = (): void => onClose()
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('keydown', key)
    window.addEventListener('wheel', close, { passive: true })
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', key)
      window.removeEventListener('wheel', close)
    }
  }, [onClose])

  // Stable keys from label + occurrence (separators have no label)
  const seen = new Map<string, number>()
  const keyed = items.map((it) => {
    const base = it.separator ? '--sep' : (it.label ?? '')
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    return { it, key: `${base}#${n}` }
  })

  return (
    <div ref={ref} className="ctx" role="menu" style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {keyed.map(({ it, key }) =>
        it.separator ? (
          <div key={key} className="ctx-sep" />
        ) : (
          <button
            type="button"
            role="menuitem"
            key={key}
            className={`ctx-item ${it.danger ? 'danger' : ''}`}
            disabled={it.disabled}
            onClick={() => {
              onClose()
              it.onClick?.()
            }}
          >
            {it.icon ? <it.icon size={15} /> : <span style={{ width: 15 }} />}
            <span className="grow">{it.label}</span>
            {it.hint && <kbd>{it.hint}</kbd>}
          </button>
        )
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Dialoge (Prompt / Auswahl / Host-Key / Passwort)
// Dialogs (prompt / choice / host key / password)
function PromptDialog({ d }: { d: Extract<AskDialog, { kind: 'prompt' }> }): React.JSX.Element {
  const [value, setValue] = useState(d.initial ?? '')
  const ref = useRef<HTMLInputElement>(null)
  const inputId = useId()
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    if (d.selectBase) {
      const dot = (d.initial ?? '').lastIndexOf('.')
      el.setSelectionRange(0, dot > 0 ? dot : el.value.length)
    } else el.select()
  }, [d])
  const close = (v: string | null): void => {
    closeAsk()
    d.resolve(v)
  }
  return (
    <Modal
      title={d.title}
      width={420}
      onClose={() => close(null)}
      footer={
        <>
          <button type="button" className="btn ghost" onClick={() => close(null)}>
            {msg().cancel}
          </button>
          <button type="button" className="btn primary" disabled={!value.trim()} onClick={() => close(value.trim())}>
            {d.confirmText ?? msg().ok}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) close(value.trim())
        }}
      >
        {d.label && (
          <label className="field-label" htmlFor={inputId}>
            {d.label}
          </label>
        )}
        <input
          id={inputId}
          ref={ref}
          className="input"
          value={value}
          placeholder={d.placeholder}
          onChange={(e) => setValue(e.target.value)}
        />
      </form>
    </Modal>
  )
}

function ChooseDialog({ d }: { d: Extract<AskDialog, { kind: 'choose' }> }): React.JSX.Element {
  const close = (v: string | null): void => {
    closeAsk()
    d.resolve(v)
  }
  return (
    <Modal
      title={d.title}
      width={440}
      onClose={() => close(null)}
      footer={d.choices.map((c) => (
        <button
          type="button"
          key={c.value}
          className={`btn ${c.variant ?? 'ghost'}`}
          // biome-ignore lint/a11y/noAutofocus: dialog – focus belongs on the primary action
          autoFocus={c.variant === 'primary'}
          onClick={() => close(c.value)}
        >
          {c.label}
        </button>
      ))}
    >
      <p className="dialog-text">{d.message}</p>
    </Modal>
  )
}

export function DialogHost(): React.JSX.Element | null {
  const ask = useStore((s) => s.askQueue[0])
  const prompts = useStore((s) => s.mainPrompts)
  const answer = useStore((s) => s.answerPrompt)
  const [pw, setPw] = useState('')
  const current = prompts[0]
  // biome-ignore lint/correctness/useExhaustiveDependencies: requestId serves as trigger – the field is cleared for every new prompt
  useEffect(() => setPw(''), [current?.requestId])

  return (
    <>
      {ask?.kind === 'prompt' && <PromptDialog key={ask.title + ask.initial} d={ask} />}
      {ask?.kind === 'choose' && <ChooseDialog key={ask.title + ask.message} d={ask} />}
      {current?.type === 'hostkey' && (
        <Modal
          title={current.previous ? msg().hostKeyChanged : msg().unknownServer}
          icon={current.previous ? ShieldAlert : Info}
          width={520}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => answer(current.requestId, { accept: false })}>
                {msg().cancel}
              </button>
              <button
                type="button"
                className={`btn ${current.previous ? 'danger' : 'primary'}`}
                onClick={() => answer(current.requestId, { accept: true })}
              >
                {current.previous ? msg().connectAnyway : msg().trustAndConnect}
              </button>
            </>
          }
        >
          {current.previous ? (
            <p className="dialog-text warn">
              {msg().fingerprintOf} <b>{current.host}</b> {msg().fingerprintDiffers}
            </p>
          ) : (
            <p className="dialog-text">
              {msg().authenticityOf}{' '}
              <b>
                {current.host}:{current.port}
              </b>{' '}
              {msg().authenticityUnverified}
            </p>
          )}
          <div className="field-label">{msg().newFingerprint}</div>
          <code className="fingerprint">{current.fingerprint}</code>
          {current.previous && (
            <>
              <div className="field-label">{msg().previouslyStored}</div>
              <code className="fingerprint old">{current.previous}</code>
            </>
          )}
        </Modal>
      )}
      {current?.type === 'password' && (
        <Modal
          title={
            current.kind === 'passphrase'
              ? msg().keyPassphrase
              : current.kind === 'password'
                ? msg().passwordRequired
                : msg().additionalInput
          }
          width={420}
          onClose={() => answer(current.requestId, undefined)}
          footer={
            <>
              <button type="button" className="btn ghost" onClick={() => answer(current.requestId, undefined)}>
                {msg().cancel}
              </button>
              <button type="button" className="btn primary" onClick={() => answer(current.requestId, { value: pw })}>
                {msg().continue}
              </button>
            </>
          }
        >
          <form
            onSubmit={(e) => {
              e.preventDefault()
              answer(current.requestId, { value: pw })
            }}
          >
            <p className="dialog-text">
              {current.prompt ??
                (current.kind === 'passphrase' ? msg().unlockKey : msg().passwordFor(`${current.username}@${current.host}`))}
            </p>
            <input
              className="input"
              type="password"
              // biome-ignore lint/a11y/noAutofocus: dialog – focus belongs on the only input field
              autoFocus
              value={pw}
              onChange={(e) => setPw(e.target.value)}
            />
          </form>
        </Modal>
      )}
    </>
  )
}
