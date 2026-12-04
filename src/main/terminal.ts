import { randomUUID } from 'node:crypto'
import type { ClientChannel } from 'ssh2'
import { emit } from './prompts'
import { sessions } from './sessions'

interface Term {
  stream: ClientChannel
  sessionId: string
}

const clamp = (n: unknown, min: number, max: number, fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback

class Terminals {
  private terms = new Map<string, Term>()
  private hooked = new Set<string>()

  open(sessionId: string, cols: number, rows: number): Promise<string> {
    const session = sessions.get(sessionId)
    return new Promise((resolve, reject) => {
      session.client.shell({ term: 'xterm-256color', cols: clamp(cols, 1, 1000, 80), rows: clamp(rows, 1, 500, 24) }, (err, stream) => {
        if (err) return reject(err)
        const id = randomUUID()
        this.terms.set(id, { stream, sessionId })
        stream.on('data', (d: Buffer) => emit('term:data', id, d))
        stream.stderr.on('data', (d: Buffer) => emit('term:data', id, d))
        // Ohne Listener würde ein Schreibfehler (z. B. nach Verbindungsabbruch) als unbehandelter Fehler den Main-Prozess treffen
        stream.on('error', () => undefined)
        stream.on('close', () => {
          this.terms.delete(id)
          emit('term:closed', id)
        })
        if (!this.hooked.has(sessionId)) {
          this.hooked.add(sessionId)
          session.onClose.push(() => {
            this.hooked.delete(sessionId)
            for (const [tid, t] of [...this.terms]) {
              if (t.sessionId === sessionId) {
                this.terms.delete(tid)
                emit('term:closed', tid)
              }
            }
          })
        }
        resolve(id)
      })
    })
  }

  write(id: string, data: string): void {
    if (typeof data !== 'string') return
    const t = this.terms.get(id)
    if (t?.stream.writable) t.stream.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.terms.get(id)?.stream.setWindow(clamp(rows, 1, 500, 24), clamp(cols, 1, 1000, 80), 0, 0)
  }

  close(id: string): void {
    const t = this.terms.get(id)
    if (!t) return
    this.terms.delete(id)
    t.stream.close()
  }
}

export const terminals = new Terminals()
