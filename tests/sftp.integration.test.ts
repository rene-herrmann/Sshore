/**
 * Integration tests against a real SSH/SFTP server.
 * Only run if SSHORE_TEST_SSH is set, e.g.:
 *   SSHORE_TEST_SSH="127.0.0.1:2299:user:/path/to/key" SSHORE_TEST_DIR=/tmp/sshore npm test
 * Alternatively use the Docker server from docker-compose.yml (see README).
 */
import { createHash, randomBytes } from 'node:crypto'
import net from 'node:net'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: { isEncryptionAvailable: () => false },
  dialog: { showMessageBox: async () => ({ response: 1 }) },
  shell: { trashItem: async () => Promise.reject(new Error('no trash in tests')), openPath: async () => '' }
}))
vi.mock('../src/main/prompts', () => ({
  ask: vi.fn(async () => ({ accept: true })),
  emit: vi.fn(),
  answer: vi.fn(),
  cancelAllPrompts: vi.fn()
}))

const cfg = process.env.SSHORE_TEST_SSH?.split(':')
const run = cfg && cfg.length >= 4 ? describe : describe.skip

const sha = (p: string): string => createHash('sha256').update(readFileSync(p)).digest('hex')

run('SFTP integration', () => {
  const [host, port, username, keyPath] = cfg ?? []
  const baseDir = process.env.SSHORE_TEST_DIR ?? join(tmpdir(), 'sshore-test')
  const remoteRoot = join(baseDir, 'remote-' + randomBytes(4).toString('hex'))
  let local: string
  let sid: string

  // dynamic imports so that vi.mock applies first
  let sessions: typeof import('../src/main/sessions').sessions
  let transfers: typeof import('../src/main/transfer').transfers
  let sync: typeof import('../src/main/sync')

  async function idle(): Promise<void> {
    const start = Date.now()
    for (;;) {
      const items = transfers.list()
      if (!items.some((i) => i.status === 'queued' || i.status === 'active')) return
      if (Date.now() - start > 30_000) throw new Error('Transfers do not finish')
      await new Promise((r) => setTimeout(r, 50))
    }
  }

  beforeAll(async () => {
    ;({ sessions } = await import('../src/main/sessions'))
    ;({ transfers } = await import('../src/main/transfer'))
    sync = await import('../src/main/sync')
    mkdirSync(remoteRoot, { recursive: true })
    local = mkdtempSync(join(tmpdir(), 'sshore-local-'))
    const info = await sessions.connect({ name: 'test', host, port: Number(port), username, authType: 'key', privateKeyPath: keyPath })
    sid = info.id
  })

  afterAll(() => {
    sessions.disconnectAll()
    rmSync(remoteRoot, { recursive: true, force: true })
    rmSync(local, { recursive: true, force: true })
  })

  it('does not count the time waiting for the host key dialog towards the connection timeout', async () => {
    const prompts = await import('../src/main/prompts')
    const { store } = await import('../src/main/store')
    store.setKnownHost(host, Number(port), 'SHA256:unknown') // forces the prompt
    vi.mocked(prompts.ask).mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 900))
      return { accept: true }
    })
    sessions.connectTimeoutMs = 300
    try {
      const info = await sessions.connect({ name: 'z', host, port: Number(port), username, authType: 'key', privateKeyPath: keyPath })
      sessions.disconnect(info.id)
      expect(prompts.ask).toHaveBeenCalledWith('prompt:hostkey', expect.anything(), expect.anything())
    } finally {
      sessions.connectTimeoutMs = 20_000
    }
  })

  it('aborts a connection attempt that makes no progress', async () => {
    const silent = net.createServer() // accepts connections but never sends anything
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r))
    const { port: silentPort } = silent.address() as net.AddressInfo
    sessions.connectTimeoutMs = 300
    try {
      await expect(
        sessions.connect({ name: 's', host: '127.0.0.1', port: silentPort, username, authType: 'key', privateKeyPath: keyPath })
      ).rejects.toThrow('timed out')
    } finally {
      sessions.connectTimeoutMs = 20_000
      silent.close()
    }
  })

  it('discards a connection still being established during teardown', async () => {
    const before = sessions.ids().length
    const pending = sessions.connect({ name: 'x', host, port: Number(port), username, authType: 'key', privateKeyPath: keyPath })
    sessions.dropPending()
    await expect(pending).rejects.toThrow('Cancelled')
    expect(sessions.ids().length).toBe(before)
    // later connections are not affected
    const info = await sessions.connect({ name: 'y', host, port: Number(port), username, authType: 'key', privateKeyPath: keyPath })
    expect(sessions.ids()).toContain(info.id)
    sessions.disconnect(info.id)
  })

  it('removes a symlink to a folder without deleting its content', async () => {
    const rfs = sessions.get(sid).remote
    const dir = remoteRoot + '/linktest'
    await rfs.mkdirp(dir + '/target')
    await rfs.writeText(dir + '/target/important.txt', 'stays')
    await new Promise<void>((resolve, reject) => rfs.sftp.symlink(dir + '/target', dir + '/link', (e) => (e ? reject(e) : resolve())))
    await rfs.remove(dir + '/link', true)
    expect(await rfs.stat(dir + '/link')).toBeNull()
    expect((await rfs.readText(dir + '/target/important.txt')).content).toBe('stays')
  })

  it('lists the home directory', async () => {
    const l = await sessions.fs(sid).list('')
    expect(l.path.startsWith('/')).toBe(true)
    expect(Array.isArray(l.entries)).toBe(true)
  })

  it('file operations: mkdir, writeText, readText, rename, chmod, remove', async () => {
    const fs = sessions.fs(sid)
    const dir = remoteRoot + '/ops'
    await fs.mkdirp(dir + '/a/b')
    await fs.writeText(dir + '/hello.txt', 'Grüße 👋\nline 2')
    const t = await fs.readText(dir + '/hello.txt')
    expect(t.content).toBe('Grüße 👋\nline 2')

    await fs.rename(dir + '/hello.txt', dir + '/renamed.txt')
    expect(await fs.stat(dir + '/hello.txt')).toBeNull()
    await fs.chmod(dir + '/renamed.txt', 0o600, false)
    expect(((await fs.stat(dir + '/renamed.txt'))!.mode ?? 0) & 0o777).toBe(0o600)

    // conflict detection when saving
    await new Promise((r) => setTimeout(r, 1100))
    await fs.writeText(dir + '/renamed.txt', 'changed externally')
    await expect(fs.writeText(dir + '/renamed.txt', 'mine', t.mtime)).rejects.toThrow('CONFLICT')

    // binary files are detected
    await fs.writeText(dir + '/bin.dat', 'a\u0000b')
    await expect(fs.readText(dir + '/bin.dat')).rejects.toThrow('BINARY')

    const listing = await fs.list(dir)
    expect(listing.entries.map((e) => e.name).sort()).toEqual(['a', 'bin.dat', 'renamed.txt'])
    await fs.remove(dir, true)
    expect(await fs.stat(dir)).toBeNull()
  })

  it('upload and download of folders including content, empty folders and mtime', async () => {
    const src = join(local, 'proj')
    mkdirSync(join(src, 'sub/deep'), { recursive: true })
    mkdirSync(join(src, 'empty'))
    writeFileSync(join(src, 'a.txt'), 'alpha')
    writeFileSync(join(src, 'sub/b.txt'), 'beta')
    writeFileSync(join(src, 'sub/deep/big.bin'), randomBytes(5 * 1024 * 1024))
    const old = new Date('2024-05-06T07:08:09Z')
    utimesSync(join(src, 'a.txt'), old, old)

    await transfers.enqueue(sid, 'upload', [src], remoteRoot)
    await idle()
    expect(transfers.list().filter((t) => t.status === 'error')).toEqual([])

    const rfs = sessions.fs(sid)
    const names = (await rfs.list(remoteRoot + '/proj')).entries.map((e) => e.name).sort()
    expect(names).toEqual(['a.txt', 'empty', 'sub'])
    const ra = await rfs.stat(remoteRoot + '/proj/a.txt')
    expect(Math.abs(ra!.mtime - old.getTime())).toBeLessThan(2000)

    const dl = join(local, 'download')
    mkdirSync(dl)
    await transfers.enqueue(sid, 'download', [remoteRoot + '/proj'], dl)
    await idle()
    expect(transfers.list().filter((t) => t.status === 'error')).toEqual([])
    expect(readFileSync(join(dl, 'proj/a.txt'), 'utf8')).toBe('alpha')
    expect(statSync(join(dl, 'proj/empty')).isDirectory()).toBe(true)
    expect(sha(join(dl, 'proj/sub/deep/big.bin'))).toBe(sha(join(src, 'sub/deep/big.bin')))
    expect(Math.abs(statSync(join(dl, 'proj/a.txt')).mtimeMs - old.getTime())).toBeLessThan(2000)
  })

  it('folder with a broken link: the rest is still transferred', async () => {
    const { symlinkSync } = await import('node:fs')
    const prompts = await import('../src/main/prompts')
    const src = join(local, 'links')
    mkdirSync(src, { recursive: true })
    writeFileSync(join(src, 'a.txt'), 'before the link')
    symlinkSync('/does/not/exist', join(src, 'broken'))
    writeFileSync(join(src, 'z.txt'), 'after the link')
    vi.mocked(prompts.emit).mockClear()

    await transfers.enqueue(sid, 'upload', [src], remoteRoot)
    await idle()
    const rfs = sessions.get(sid).remote
    expect((await rfs.list(remoteRoot + '/links')).entries.map((e) => e.name).sort()).toEqual(['a.txt', 'z.txt'])
    expect(prompts.emit).not.toHaveBeenCalledWith('toast', expect.anything()) // broken links are not worth an error message

    // other direction: broken link on the server
    await new Promise<void>((resolve, reject) =>
      rfs.sftp.symlink('/does/not/exist', remoteRoot + '/links/broken-remote', (e) => (e ? reject(e) : resolve()))
    )
    const dl = join(local, 'links-down')
    mkdirSync(dl)
    await transfers.enqueue(sid, 'download', [remoteRoot + '/links'], dl)
    await idle()
    expect(readFileSync(join(dl, 'links/a.txt'), 'utf8')).toBe('before the link')
    expect(readFileSync(join(dl, 'links/z.txt'), 'utf8')).toBe('after the link')
    expect(prompts.emit).not.toHaveBeenCalledWith('toast', expect.anything())
  })

  it('synchronization: comparison and execution (local → server, with deletion)', async () => {
    const src = join(local, 'proj')
    writeFileSync(join(src, 'a.txt'), 'alpha changed!') // different size
    writeFileSync(join(src, 'new.txt'), 'new')
    await sessions.fs(sid).writeText(remoteRoot + '/proj/extraneous.txt', 'get rid of it')

    const opts = { sessionId: sid, localDir: src, remoteDir: remoteRoot + '/proj', direction: 'toRemote' as const, deleteExtraneous: true }
    const actions = await sync.compare(opts)
    const summary = actions.map((a) => `${a.type}:${a.rel}`).sort()
    expect(summary).toEqual(['deleteRemote:extraneous.txt', 'upload:a.txt', 'upload:new.txt'])

    const res = await sync.execute(opts, actions)
    expect(res.errors).toEqual([])
    await idle()
    const rfs = sessions.fs(sid)
    expect((await rfs.readText(remoteRoot + '/proj/a.txt')).content).toBe('alpha changed!')
    expect(await rfs.stat(remoteRoot + '/proj/extraneous.txt')).toBeNull()

    // identical afterwards
    expect(await sync.compare(opts)).toEqual([])
  })

  it('terminal: open a shell, run a command, receive output', async () => {
    const { emit } = await import('../src/main/prompts')
    const { terminals } = await import('../src/main/terminal')
    const calls = (emit as unknown as ReturnType<typeof vi.fn>).mock.calls
    const id = await terminals.open(sid, 80, 24)
    terminals.write(id, 'echo sshore-$((20+22))\n')
    const seen = (): string =>
      calls
        .filter((c) => c[0] === 'term:data' && c[1] === id)
        .map((c) => Buffer.from(c[2] as Buffer).toString('utf8'))
        .join('')
    const start = Date.now()
    while (!seen().includes('sshore-42') && Date.now() - start < 8000) await new Promise((r) => setTimeout(r, 50))
    expect(seen()).toContain('sshore-42')
    terminals.close(id)
  })

  it('writeText replaces atomically and keeps the permissions', async () => {
    const rfs = sessions.fs(sid)
    const f = remoteRoot + '/atomic.txt'
    await rfs.writeText(f, 'old')
    await rfs.chmod(f, 0o640, false)
    await rfs.writeText(f, 'new')
    expect((await rfs.readText(f)).content).toBe('new')
    expect(((await rfs.stat(f))?.mode ?? 0) & 0o777).toBe(0o640)
    const names = (await rfs.list(remoteRoot)).entries.map((e) => e.name)
    expect(names.filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it('external editing: a change to the local temp file is uploaded automatically', async () => {
    const { externalEditor } = await import('../src/main/external-edit')
    const rfs = sessions.fs(sid)
    const remote = remoteRoot + '/ext.txt'
    await rfs.writeText(remote, 'before')
    const info = await externalEditor.open(sid, remote)
    expect(readFileSync(info.localPath, 'utf8')).toBe('before')
    await new Promise((r) => setTimeout(r, 1200)) // establish the watchFile baseline
    writeFileSync(info.localPath, 'after (edited externally)')
    const start = Date.now()
    let content = ''
    while (Date.now() - start < 8000) {
      content = (await rfs.readText(remote)).content
      if (content.startsWith('after')) break
      await new Promise((r) => setTimeout(r, 200))
    }
    expect(content).toBe('after (edited externally)')
    await externalEditor.stop(info.id)
  })

  it('upload over an existing file keeps its permissions (e.g. the execute bit)', async () => {
    const rfs = sessions.fs(sid)
    const remote = remoteRoot + '/deploy.sh'
    await rfs.writeText(remote, '#!/bin/sh\necho old\n')
    await rfs.chmod(remote, 0o755, false)
    const src = join(local, 'deploy.sh')
    writeFileSync(src, '#!/bin/sh\necho new\n')
    await transfers.enqueue(sid, 'upload', [src], remoteRoot)
    await idle()
    expect((await rfs.readText(remote)).content).toContain('echo new')
    expect(((await rfs.stat(remote))?.mode ?? 0) & 0o777).toBe(0o755)
    expect((await rfs.list(remoteRoot)).entries.filter((e) => e.name.endsWith('.part'))).toEqual([])
  })

  it('disconnecting while reconnecting does not recreate the session', async () => {
    const info = await sessions.connect({ name: 'race', host, port: Number(port), username, authType: 'key', privateKeyPath: keyPath })
    const pending = sessions.reconnect(info.id)
    sessions.disconnect(info.id)
    await expect(pending).rejects.toThrow('closed')
    expect(() => sessions.get(info.id)).toThrow()
  })

  it('cancel and retry a transfer', async () => {
    const big = join(local, 'big2.bin')
    writeFileSync(big, randomBytes(2 * 1024 * 1024))
    await transfers.enqueue(sid, 'upload', [big], remoteRoot)
    const item = transfers.list().find((t) => t.name === 'big2.bin')!
    transfers.cancel(item.id)
    await idle()
    const after = transfers.list().find((t) => t.id === item.id)!
    expect(['cancelled', 'done']).toContain(after.status)
    if (after.status === 'cancelled') {
      expect(await sessions.fs(sid).stat(remoteRoot + '/big2.bin')).toBeNull()
      transfers.retry(item.id)
      await idle()
      expect(transfers.list().find((t) => t.id === item.id)!.status).toBe('done')
    }
    expect(await sessions.fs(sid).stat(remoteRoot + '/big2.bin')).not.toBeNull()
  })
  it('upload replaces an existing file without leaving temporary files', async () => {
    const rfs = sessions.fs(sid)
    const remote = remoteRoot + '/replace.txt'
    await rfs.writeText(remote, 'OLD')
    const f = join(local, 'replace.txt')
    writeFileSync(f, 'NEW')
    await transfers.enqueue(sid, 'upload', [f], remoteRoot)
    await idle()
    expect(transfers.list().filter((t) => t.status === 'error')).toEqual([])
    expect((await rfs.readText(remote)).content).toBe('NEW')
    const names = (await rfs.list(remoteRoot)).entries.map((e) => e.name)
    expect(names.filter((n) => n.endsWith('.part'))).toEqual([])
  })

  it('resolves ~ in the path', async () => {
    const home = (await sessions.fs(sid).list('')).path
    const viaTilde = await sessions.fs(sid).list('~')
    expect(viaTilde.path).toBe(home)
  })

  it('recursive chmod does not follow symlinks and keeps folders accessible', async () => {
    const rfs = sessions.fs(sid) as import('../src/main/backends').RemoteFs
    const base = remoteRoot + '/perm'
    await rfs.mkdirp(base + '/sub')
    await rfs.writeText(base + '/sub/f.txt', 'x')
    await rfs.writeText(base + '/outside.txt', 'x')
    await rfs.chmod(base + '/outside.txt', 0o600, false)
    await new Promise<void>((res, rej) => rfs.sftp.symlink(base + '/outside.txt', base + '/sub/link', (e) => (e ? rej(e) : res())))
    await new Promise<void>((res, rej) => rfs.sftp.symlink(base, base + '/sub/loop', (e) => (e ? rej(e) : res())))
    await rfs.chmod(base + '/sub', 0o640, true)
    expect(((await rfs.stat(base + '/sub/f.txt'))!.mode ?? 0) & 0o777).toBe(0o640)
    expect(((await rfs.stat(base + '/sub'))!.mode ?? 0) & 0o777).toBe(0o750)
    expect(((await rfs.stat(base + '/outside.txt'))!.mode ?? 0) & 0o777).toBe(0o600)
  })
})
