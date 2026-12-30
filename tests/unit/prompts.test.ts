import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: h.send } }] }
}))

import { answer, ask } from '../../src/main/prompts'

beforeEach(() => h.send.mockReset())

describe('ask', () => {
  it('returns the answer of the renderer', async () => {
    const p = ask<{ accept: boolean }>('prompt:hostkey', { host: 'h' })
    const [channel, payload] = h.send.mock.calls[0]
    expect(channel).toBe('prompt:hostkey')
    answer(payload.requestId, { accept: true })
    await expect(p).resolves.toEqual({ accept: true })
  })

  it('ends the prompt and hides the dialog when it is aborted', async () => {
    const ac = new AbortController()
    const p = ask('prompt:password', { host: 'h' }, ac.signal)
    const requestId = h.send.mock.calls[0][1].requestId
    ac.abort()
    await expect(p).resolves.toBeUndefined()
    expect(h.send).toHaveBeenCalledWith('prompt:cancel', requestId)
    answer(requestId, { value: 'too late' }) // must have no effect anymore and not throw
  })

  it('does not even ask if already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    await expect(ask('prompt:password', { host: 'h' }, ac.signal)).resolves.toBeUndefined()
    expect(h.send).not.toHaveBeenCalled()
  })
})
