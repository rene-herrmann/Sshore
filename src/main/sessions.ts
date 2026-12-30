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
import { msg } from '@shared/i18n'
import { localizeError } from '@shared/errors'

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
      /* ignore */
    }
  }
}

function agentSocket(): string | undefined {
  if (process.platform === 'win32') return process.env.SSH_AUTH_SOCK || '\\\\.\\pipe\\openssh-ssh-agent'
  return process.env.SSH_AUTH_SOCK
}

class SessionManager {
  private sessions = new Map<string, Session>()
  /** Counts restarts of the UI: connections requested before are discarded (see `dropPending`). */
  private epoch = 0
  /** Time until authentication completes; waiting for user input (host key, password, code) does not count. */
  connectTimeoutMs = 20_000

  get(id: string): Session {
    const s = this.sessions.get(id)
    if (!s || s.closed) throw new Error(msg().connectionInactive)
    return s
  }

  /** Returns the file system backend: 'local' or a session ID */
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
    // A stored secret is only sent to the destination it was stored for.
    const sameTarget = !!stored && stored.host === base.host && stored.port === base.port && stored.username === base.username
    let secret = input.secret ?? (sameTarget ? store.decryptSecret(stored) : undefined)

    if (input.authType === 'password') {
      if (!secret) {
        const r = await ask<{ value?: string }>('prompt:password', {
          host: base.host,
          username: base.username,
          kind: 'password'
        } satisfies Omit<PasswordPrompt, 'requestId'>)
        if (r?.value === undefined) throw new Error(msg().cancelled)
        secret = r.value
      }
      base.password = secret
    } else if (input.authType === 'agent') {
      if (!agentSocket()) throw new Error(msg().noAgent)
    } else if (input.authType === 'key') {
      if (!input.privateKeyPath) throw new Error(msg().noKey)
      const keyPath = input.privateKeyPath.replace(/^~(?=$|[\\/])/, homedir())
      let buf: Buffer
      try {
        buf = await fs.readFile(keyPath)
      } catch {
        throw new Error(msg().keyUnreadable(keyPath))
      }
      let pass = secret
      for (let prompts = 0; ; prompts++) {
        const parsed = utils.parseKey(buf, pass)
        if (!(parsed instanceof Error)) break
        if (!/passphrase|encrypted/i.test(parsed.message)) throw new Error(msg().invalidKey(parsed.message))
        if (prompts >= MAX_PASSPHRASE_PROMPTS) throw new Error(msg().wrongPassphrase)
        const r = await ask<{ value?: string }>('prompt:password', {
          host: base.host,
          username: base.username,
          kind: 'passphrase',
          prompt: pass !== undefined ? msg().wrongPassphraseRetry : undefined
        } satisfies Omit<PasswordPrompt, 'requestId'>)
        if (r?.value === undefined) throw new Error(msg().cancelled)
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
      // Own socket and own timer instead of ssh2's `readyTimeout`: its deadline also runs while the user
      // confirms the host key or enters a code, and it cannot be paused.
      const sock = net.connect({ host: cfg.host, port: cfg.port })
      /** Ends this connection's open prompts as soon as it fails. */
      const askAbort = new AbortController()
      let settled = false
      let timer: NodeJS.Timeout | undefined
      const arm = (): void => {
        clearTimeout(timer)
        if (settled) return
        timer = setTimeout(() => fail(new Error(msg().connectTimeout)), this.connectTimeoutMs)
      }
      /** Pauses the deadline while waiting for the user. */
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
        sock.destroy() // `client.end()` alone does not end a socket that is not connected yet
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
          if (!settled) finish(answers) // after a failure nobody needs the answer anymore
        })()
      })

      client.on('error', (e) => fail(e))
      // If the server closes before the handshake ends without an error, connecting must not hang
      client.on('close', () => fail(new Error(msg().closedByServer)))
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
        // Asynchronous variant (2 parameters); the ssh2 types wrongly declare boolean here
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
        fail(e as Error) // e.g. a key ssh2 cannot read: do not leave socket and timer behind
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
    client.on('close', () => onGone(msg().connectionLost))
    client.on('error', (e) => onGone(localizeError(e.message)))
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
   * Discards all connections currently being established. If the UI goes away (reload, window close),
   * nobody can take over a session that only finishes afterwards.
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
      throw new Error(msg().cancelled)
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

  /** Restores a disconnected session under the same ID. */
  async reconnect(id: string): Promise<SessionInfo> {
    const old = this.sessions.get(id)
    if (!old) throw new Error(msg().unknownSession)
    if (!old.closed) {
      old.closed = true
      runCloseHooks(old)
      old.client.end()
    }
    const { client, remote, home } = await this.openClient(old.config)
    // If the session was disconnected while connecting (or another reconnect is already running),
    // this connection must not be registered again – it would otherwise be an unmanaged leak.
    if (this.sessions.get(id) !== old) {
      client.end()
      throw new Error(msg().closedMeanwhile)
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

  /** Disconnects the given sessions (default: all). Already disconnected ones are skipped. */
  disconnectAll(ids: string[] = this.ids()): void {
    for (const id of ids) if (this.sessions.has(id)) this.disconnect(id)
  }
}

export const sessions = new SessionManager()
