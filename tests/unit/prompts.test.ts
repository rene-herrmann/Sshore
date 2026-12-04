import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: h.send } }] }
}))

import { answer, ask } from '../../src/main/prompts'

beforeEach(() => h.send.mockReset())

describe('ask', () => {
  it('liefert die Antwort des Renderers', async () => {
    const p = ask<{ accept: boolean }>('prompt:hostkey', { host: 'h' })
    const [channel, payload] = h.send.mock.calls[0]
    expect(channel).toBe('prompt:hostkey')
    answer(payload.requestId, { accept: true })
    await expect(p).resolves.toEqual({ accept: true })
  })

  it('beendet die Abfrage und blendet den Dialog aus, wenn sie abgebrochen wird', async () => {
    const ac = new AbortController()
    const p = ask('prompt:password', { host: 'h' }, ac.signal)
    const requestId = h.send.mock.calls[0][1].requestId
    ac.abort()
    await expect(p).resolves.toBeUndefined()
    expect(h.send).toHaveBeenCalledWith('prompt:cancel', requestId)
    answer(requestId, { value: 'zu spät' }) // darf nichts mehr bewirken und nicht werfen
  })

  it('fragt gar nicht erst, wenn schon abgebrochen wurde', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(ask('prompt:password', { host: 'h' }, ac.signal)).resolves.toBeUndefined()
    expect(h.send).not.toHaveBeenCalled()
  })
})
