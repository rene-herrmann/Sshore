import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { RotateCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errMsg } from '../utils'
import { msg } from '@shared/i18n'

const darkTheme = {
  background: '#101218',
  foreground: '#d7dae0',
  cursor: '#8d99ff',
  selectionBackground: '#3b4170aa',
  black: '#1b1e27',
  red: '#ff6b7a',
  green: '#7ee0a0',
  yellow: '#f5c76a',
  blue: '#7aa2ff',
  magenta: '#c490ff',
  cyan: '#6fd8e8',
  white: '#d7dae0'
}
const lightTheme = {
  background: '#ffffff',
  foreground: '#2a2f3a',
  cursor: '#4f5cd6',
  selectionBackground: '#c9cffa',
  black: '#2a2f3a',
  red: '#d6384a',
  green: '#1f9d55',
  yellow: '#b7791f',
  blue: '#3a62d6',
  magenta: '#8e44d6',
  cyan: '#13808f',
  white: '#8a90a0'
}

export function TerminalTab({ sessionId, visible, dark }: { sessionId: string; visible: boolean; dark: boolean }): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const [closed, setClosed] = useState(false)
  const [run, setRun] = useState(0)

  // biome-ignore lint/correctness/useExhaustiveDependencies: the terminal is only rebuilt per connection or restart; theme and size have their own effects
  useEffect(() => {
    if (!host.current) return
    setClosed(false)
    const term = new Terminal({
      fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: dark ? darkTheme : lightTheme
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current)
    fit.fit()
    termRef.current = term
    fitRef.current = fit

    let id: string | null = null
    let dead = false
    const early: Array<[string, Uint8Array]> = []
    const offData = window.api.on('term:data', (tid: string, data: Uint8Array) => {
      if (id === null) early.push([tid, data])
      else if (tid === id) term.write(data)
    })
    const offClosed = window.api.on('term:closed', (tid: string) => {
      if (tid === id) {
        term.write(`\r\n\x1b[2m[${msg().sessionEnded}]\x1b[0m\r\n`)
        setClosed(true)
      }
    })

    window.api.term
      .open(sessionId, term.cols, term.rows)
      .then((tid) => {
        if (dead) {
          window.api.term.close(tid)
          return
        }
        id = tid
        for (const [t, d] of early) if (t === tid) term.write(d)
        early.length = 0
        term.onData((d) => window.api.term.write(tid, d))
        term.onResize(({ cols, rows }) => window.api.term.resize(tid, cols, rows))
        term.focus()
      })
      .catch((e) => {
        term.write(`\x1b[31m${msg().terminalFailed(errMsg(e))}\x1b[0m\r\n`)
        setClosed(true)
      })

    const ro = new ResizeObserver(() => {
      if (host.current && host.current.clientWidth > 0) {
        try {
          fit.fit()
        } catch {
          /* not visible yet */
        }
      }
    })
    ro.observe(host.current)

    return () => {
      dead = true
      ro.disconnect()
      offData()
      offClosed()
      if (id) window.api.term.close(id)
      term.dispose()
    }
  }, [sessionId, run])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = dark ? darkTheme : lightTheme
  }, [dark])

  useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        try {
          fitRef.current?.fit()
        } catch {
          /* ignore */
        }
        termRef.current?.focus()
      })
    }
  }, [visible])

  return (
    <div className="terminal-tab">
      <div className="term-host" ref={host} />
      {closed && (
        <button type="button" className="btn term-restart" onClick={() => setRun((r) => r + 1)}>
          <RotateCw size={14} /> {msg().newSession}
        </button>
      )}
    </div>
  )
}
