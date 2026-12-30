import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ show: vi.fn(), pending: false }))
vi.mock('electron', () => ({ dialog: { showMessageBoxSync: h.show } }))
vi.mock('../../src/main/transfer', () => ({ transfers: { hasPending: () => h.pending } }))

type Quit = typeof import('../../src/main/quit')
let q: Quit

beforeEach(async () => {
  vi.resetModules() // the module state (confirmed, counter) should start fresh for each test
  h.show.mockReset()
  h.pending = false
  q = await import('../../src/main/quit')
})

describe('confirmQuit', () => {
  it('does not ask if nothing would be lost', () => {
    expect(q.confirmQuit(null)).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
  })

  it('asks for unsaved editors and aborts on "Cancel"', () => {
    q.setDirtyCount(2)
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null)).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  it('also asks because of running transfers when quitting', () => {
    h.pending = true
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  // The window is the only UI: connections and transfers end with it (on macOS too).
  it('also asks because of transfers when closing the window', () => {
    h.pending = true
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'window')).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  it('also asks because of registered extra checks (e.g. external changes not uploaded)', () => {
    q.addQuitCheck(() => undefined)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
    q.addQuitCheck(() => 'Change not uploaded.')
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'app')).toBe(false)
    expect(h.show.mock.calls[0][0].detail).toMatch(/Change not uploaded/)
  })

  it('asks with its own text on reload and does not remember the confirmation', () => {
    h.pending = true
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'reload')).toBe(true)
    const opts = h.show.mock.calls[0][0]
    expect(opts.message).toMatch(/reload/)
    expect(opts.buttons[1]).toBe('Reload anyway')
    expect(q.confirmQuit(null, 'reload')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(2)
  })

  it('remembers a confirmed quit for the following steps (window close, before-quit)', () => {
    q.setDirtyCount(1)
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(q.confirmQuit(null, 'window')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  // Regression: a confirmed window close (macOS) permanently disabled all later confirmations.
  it('does not disable later confirmations after a confirmed window close', () => {
    q.setDirtyCount(1)
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'window')).toBe(true)
    q.resetDirtyCount() // the window is gone
    q.setDirtyCount(3) // new window, new unsaved changes
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'app')).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(2)
  })

  it('discards the counter of a UI that is gone', () => {
    q.setDirtyCount(4)
    q.resetDirtyCount()
    expect(q.confirmQuit(null)).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
  })

  it('ignores invalid counter values', () => {
    q.setDirtyCount('many')
    q.setDirtyCount(-3)
    q.setDirtyCount(Number.NaN)
    expect(q.confirmQuit(null)).toBe(true)
  })
})
