import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import net from 'node:net'
import { homedir } from 'node:os'
import { Client, utils, type HostFingerprintVerifier } from 'ssh2'
import type { PasswordPrompt, HostKeyPrompt, SessionInfo, SiteInput } from '@shared/types'
import { isPasswordPrompt } from './auth-prompts'
import { type FsBackend, type LocalFs, RemoteFs, localFs } from './backends'
import { ask, emit } from './prompts'
import { store } from './store'

interface ResolvedConfig {
  name: string
  host: string
  port: number
  username: string
  authType: 'password' | 'key' | 'agent'
  password?: string
  privateKey?: Buffer
  passphrase?: string
  remotePath?: string
  localPath?: string
  profileId?: string
  color?: string
}

export interface Session {
  id: string
  config: ResolvedConfig
  client: Client
  remote: RemoteFs
  info: SessionInfo
  closed: boolean
  onClose: Array<() => void>
}

const MAX_PASSPHRASE_PROMPTS = 3

function fingerprintOf(hexSha256: string): string {
  return 'SHA256:' + Buffer.from(hexSha256, 'hex').toString('base64').replace(/=+$/, '')
}

function runCloseHooks(session: Session): void {
  const hooks = session.onClose
  session.onClose = []
  for (const cb of hooks) {
    try {
      cb()
    } catch {
      /* ignorieren */
    }
  }
}

function agentSocket(): string | undefined {
  if (process.platform === 'win32') return process.env.SSH_AUTH_SOCK || '\\\\.\\pipe\\openssh-ssh-agent'
  return process.env.SSH_AUTH_SOCK
}

class SessionManager {
  private sessions = new Map<string, Session>()
  /** Zählt Neuanfänge der Oberfläche: Verbindungen, die davor angefordert wurden, werden verworfen (siehe `dropPending`). */
  private epoch = 0
  /** Zeit bis zum Ende der Anmeldung; Wartezeit auf Eingaben des Benutzers (Host-Key, Passwort, Code) zählt nicht mit. */
  connectTimeoutMs = 20_000

  get(id: string): Session {
    const s = this.sessions.get(id)
    if (!s || s.closed) throw new Error('Verbindung nicht mehr aktiv')
    return s
  }

  /** Liefert das Dateisystem-Backend: 'local' oder eine Session-ID */
  fs(target: string): FsBackend {
    return target === 'local' ? localFs : this.get(target).remote
  }

  localFs(): LocalFs {
    return localFs
  }

  all(): Session[] {
    return [...this.sessions.values()]
  }

  private async resolve(input: SiteInput): Promise<ResolvedConfig> {
    const stored = input.id ? store.getProfile(input.id) : undefined
    const base: ResolvedConfig = {
      name: input.name || `${input.username}@${input.host}`,
      host: input.host.trim(),
      port: input.port || 22,
      username: input.username.trim(),
      authType: input.authType,
      remotePath: input.remotePath,
      localPath: input.localPath,
      profileId: stored?.id,
      color: input.color
    }
    // Ein gespeichertes Geheimnis wird nur an das Ziel gesendet, für das es gespeichert wurde.
    const sameTarget = !!stored && stored.host === base.host && stored.port === base.port && stored.username === base.username
    let secret = input.secret ?? (sameTarget ? store.decryptSecret(stored) : undefined)

    if (input.authType === 'password') {
      if (!secret) {
        const r = await ask<{ value?: string }>('prompt:password', {
          host: base.host,
          username: base.username,
          kind: 'password'
        } satisfies Omit<PasswordPrompt, 'requestId'>)
        if (r?.value === undefined) throw new Error('Abgebrochen')
        secret = r.value
      }
      base.password = secret
    } else if (input.authType === 'agent') {
      if (!agentSocket()) throw new Error('Kein SSH-Agent gefunden (SSH_AUTH_SOCK ist nicht gesetzt)')
    } else if (input.authType === 'key') {
      if (!input.privateKeyPath) throw new Error('Kein privater Schlüssel angegeben')
      const keyPath = input.privateKeyPath.replace(/^~(?=$|[\\/])/, homedir())
      let buf: Buffer
      try {
        buf = await fs.readFile(keyPath)
      } catch {
        throw new Error(`Schlüsseldatei nicht lesbar: ${keyPath}`)
      }
      let pass = secret
      for (let prompts = 0; ; prompts++) {
        const parsed = utils.parseKey(buf, pass)
        if (!(parsed instanceof Error)) break
        if (!/passphrase|encrypted/i.test(parsed.message)) throw new Error(`Ungültiger Schlüssel: ${parsed.message}`)
        if (prompts >= MAX_PASSPHRASE_PROMPTS) throw new Error('Passphrase falsch')
        const r = await ask<{ value?: string }>('prompt:password', {
          host: base.host,
          username: base.username,
          kind: 'passphrase',
          prompt: pass !== undefined ? 'Passphrase falsch – bitte erneut versuchen' : undefined
        } satisfies Omit<PasswordPrompt, 'requestId'>)
        if (r?.value === undefined) throw new Error('Abgebrochen')
        pass = r.value
      }
      base.privateKey = buf
      base.passphrase = pass
    }
    return base
  }

  private openClient(cfg: ResolvedConfig): Promise<{ client: Client; remote: RemoteFs; home: string }> {
    return new Promise((resolve, reject) => {
      const client = new Client()
      // Eigener Socket und eigener Timer statt `readyTimeout` von ssh2: dessen Frist läuft auch, während der Benutzer
      // den Host-Key bestätigt oder einen Code eingibt, und lässt sich nicht anhalten.
      const sock = net.connect({ host: cfg.host, port: cfg.port })
      /** Beendet offene Abfragen dieser Verbindung, sobald sie scheitert. */
      const askAbort = new AbortController()
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const arm = (): void => {
        clearTimeout(timer)
        if (settled) return
        timer = setTimeout(() => fail(new Error('Zeitüberschreitung beim Verbindungsaufbau')), this.connectTimeoutMs)
      }
      /** Hält die Frist an, solange auf den Benutzer gewartet wird. */
      const whileAsking = async <T>(fn: () => Promise<T>): Promise<T> => {
        clearTimeout(timer)
        try {
          return await fn()
        } finally {
          arm()
        }
      }
      const fail = (e: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        askAbort.abort()
        sock.destroy() // `client.end()` allein beendet einen noch nicht verbundenen Socket nicht
        client.end()
        reject(e)
      }

      client.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => {
        void (async () => {
          const answers: string[] = []
          for (const p of prompts) {
            if (cfg.password && answers.length === 0 && isPasswordPrompt(p.prompt, p.echo)) {
              answers.push(cfg.password)
              continue
            }
            const r = await whileAsking(() =>
              ask<{ value?: string }>(
                'prompt:password',
                {
                  host: cfg.host,
                  username: cfg.username,
                  kind: 'keyboard-interactive',
                  prompt: p.prompt
                } satisfies Omit<PasswordPrompt, 'requestId'>,
                askAbort.signal
              )
            )
            answers.push(r?.value ?? '')
          }
          if (!settled) finish(answers) // nach einem Fehlschlag gibt es niemanden mehr, der die Antwort braucht
        })()
      })

      client.on('error', (e) => fail(e))
      // Schließt der Server vor dem Handshake-Ende ohne Fehler, darf der Verbindungsaufbau nicht hängen bleiben
      client.on('close', () => fail(new Error('Verbindung vom Server getrennt')))
      client.on('ready', () => {
        client.sftp((err, sftp) => {
          if (err) return fail(err)
          const remote = new RemoteFs(sftp)
          remote
            .realpath('.')
            .catch(() => '/')
            .then((home) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve({ client, remote, home })
            })
        })
      })

      arm()
      const options: Parameters<Client['connect']>[0] = {
        sock,
        host: cfg.host,
        port: cfg.port,
        username: cfg.username,
        password: cfg.authType === 'password' ? cfg.password : undefined,
        privateKey: cfg.privateKey,
        passphrase: cfg.passphrase,
        agent: cfg.authType === 'agent' ? agentSocket() : undefined,
        tryKeyboard: cfg.authType === 'password',
        readyTimeout: 0,
        keepaliveInterval: 15000,
        keepaliveCountMax: 4,
        hostHash: 'sha256',
        // Asynchrone Variante (2 Parameter); die ssh2-Typen deklarieren hier fälschlich boolean
        hostVerifier: ((hex: string, callback: (valid: boolean) => void) => {
          void whileAsking(() => this.verifyHost(cfg, fingerprintOf(hex), askAbort.signal)).then(
            (ok) => !settled && callback(ok),
            () => !settled && callback(false)
          )
        }) as unknown as HostFingerprintVerifier
      }
      try {
        client.connect(options)
      } catch (e) {
        fail(e as Error) // z. B. ein Schlüssel, den ssh2 nicht lesen kann: Socket und Timer nicht liegen lassen
      }
    })
  }

  private async verifyHost(cfg: ResolvedConfig, fingerprint: string, signal?: AbortSignal): Promise<boolean> {
    const known = store.getKnownHost(cfg.host, cfg.port)
    if (known === fingerprint) return true
    const r = await ask<{ accept?: boolean }>(
      'prompt:hostkey',
      {
        host: cfg.host,
        port: cfg.port,
        fingerprint,
        previous: known
      } satisfies Omit<HostKeyPrompt, 'requestId'>,
      signal
    )
    if (!r?.accept) return false
    store.setKnownHost(cfg.host, cfg.port, fingerprint)
    return true
  }

  private attach(session: Session): void {
    const { client } = session
    const onGone = (reason: string): void => {
      if (session.closed || session.client !== client) return
      session.closed = true
      runCloseHooks(session)
      emit('session:closed', { id: session.id, reason })
    }
    client.on('close', () => onGone('Verbindung getrennt'))
    client.on('error', (e) => onGone(e.message))
  }

  private buildInfo(id: string, cfg: ResolvedConfig, home: string): SessionInfo {
    return {
      id,
      profileId: cfg.profileId,
      name: cfg.name,
      host: cfg.host,
      username: cfg.username,
      color: cfg.color,
      homePath: home,
      startRemotePath: cfg.remotePath || home,
      startLocalPath: cfg.localPath || app.getPath('home')
    }
  }

  /**
   * Verwirft alle Verbindungen, die gerade aufgebaut werden. Verschwindet die Oberfläche (Neuladen, Fenster schließen),
   * kann niemand mehr eine Sitzung übernehmen, die erst danach fertig wird.
   */
  dropPending(): void {
    this.epoch++
  }

  async connect(input: SiteInput): Promise<SessionInfo> {
    const epoch = this.epoch
    const cfg = await this.resolve(input)
    const { client, remote, home } = await this.openClient(cfg)
    if (epoch !== this.epoch) {
      client.end()
      throw new Error('Abgebrochen')
    }
    const id = randomUUID()
    const session: Session = {
      id,
      config: cfg,
      client,
      remote,
      info: this.buildInfo(id, cfg, home),
      closed: false,
      onClose: []
    }
    this.sessions.set(id, session)
    this.attach(session)
    return session.info
  }

  /** Stellt eine getrennte Session unter derselben ID wieder her. */
  async reconnect(id: string): Promise<SessionInfo> {
    const old = this.sessions.get(id)
    if (!old) throw new Error('Unbekannte Sitzung')
    if (!old.closed) {
      old.closed = true
      runCloseHooks(old)
      old.client.end()
    }
    const { client, remote, home } = await this.openClient(old.config)
    // Wurde die Sitzung während des Verbindens getrennt (oder läuft bereits eine andere Wiederverbindung),
    // darf diese Verbindung nicht wieder eingetragen werden – sie wäre sonst ein unverwalteter Leak.
    if (this.sessions.get(id) !== old) {
      client.end()
      throw new Error('Verbindung wurde in der Zwischenzeit geschlossen')
    }
    const session: Session = {
      id,
      config: old.config,
      client,
      remote,
      info: this.buildInfo(id, old.config, home),
      closed: false,
      onClose: []
    }
    this.sessions.set(id, session)
    this.attach(session)
    return session.info
  }

  disconnect(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    this.sessions.delete(id)
    if (!s.closed) {
      s.closed = true
      runCloseHooks(s)
      s.client.end()
    }
  }

  ids(): string[] {
    return [...this.sessions.keys()]
  }

  /** Trennt die genannten Sitzungen (Standard: alle). Bereits getrennte werden übergangen. */
  disconnectAll(ids: string[] = this.ids()): void {
    for (const id of ids) if (this.sessions.has(id)) this.disconnect(id)
  }
}

export const sessions = new SessionManager()
