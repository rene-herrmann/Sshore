import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ show: vi.fn(), pending: false }))
vi.mock('electron', () => ({ dialog: { showMessageBoxSync: h.show } }))
vi.mock('../../src/main/transfer', () => ({ transfers: { hasPending: () => h.pending } }))

type Quit = typeof import('../../src/main/quit')
let q: Quit

beforeEach(async () => {
  vi.resetModules() // der Modulzustand (bestätigt, Zähler) soll pro Test neu beginnen
  h.show.mockReset()
  h.pending = false
  q = await import('../../src/main/quit')
})

describe('confirmQuit', () => {
  it('fragt nicht nach, wenn nichts verloren geht', () => {
    expect(q.confirmQuit(null)).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
  })

  it('fragt bei ungespeicherten Editoren und bricht bei "Abbrechen" ab', () => {
    q.setDirtyCount(2)
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null)).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  it('fragt beim Beenden auch wegen laufender Übertragungen', () => {
    h.pending = true
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  // Das Fenster ist die einzige Oberfläche: mit ihm enden Verbindungen und Übertragungen (auch unter macOS).
  it('fragt auch beim Schließen des Fensters wegen Übertragungen', () => {
    h.pending = true
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'window')).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  it('fragt auch wegen angemeldeter Zusatzprüfungen (z. B. nicht hochgeladene externe Änderungen)', () => {
    q.addQuitCheck(() => undefined)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
    q.addQuitCheck(() => 'Nicht hochgeladene Änderung.')
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'app')).toBe(false)
    expect(h.show.mock.calls[0][0].detail).toMatch(/Nicht hochgeladene Änderung/)
  })

  it('fragt beim Neuladen mit eigenem Text und merkt sich die Bestätigung nicht', () => {
    h.pending = true
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'reload')).toBe(true)
    const opts = h.show.mock.calls[0][0]
    expect(opts.message).toMatch(/neu laden/)
    expect(opts.buttons[1]).toBe('Trotzdem neu laden')
    expect(q.confirmQuit(null, 'reload')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(2)
  })

  it('merkt sich ein bestätigtes Beenden für die Folgeschritte (Fenster schließen, before-quit)', () => {
    q.setDirtyCount(1)
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'app')).toBe(true)
    expect(q.confirmQuit(null, 'window')).toBe(true)
    expect(h.show).toHaveBeenCalledTimes(1)
  })

  // Regression: ein bestätigtes Fensterschließen (macOS) schaltete alle späteren Rückfragen dauerhaft ab.
  it('schaltet nach einem bestätigten Fensterschließen spätere Rückfragen nicht ab', () => {
    q.setDirtyCount(1)
    h.show.mockReturnValue(1)
    expect(q.confirmQuit(null, 'window')).toBe(true)
    q.resetDirtyCount() // Fenster ist weg
    q.setDirtyCount(3) // neues Fenster, neue ungespeicherte Änderungen
    h.show.mockReturnValue(0)
    expect(q.confirmQuit(null, 'app')).toBe(false)
    expect(h.show).toHaveBeenCalledTimes(2)
  })

  it('verwirft den Zähler einer verschwundenen Oberfläche', () => {
    q.setDirtyCount(4)
    q.resetDirtyCount()
    expect(q.confirmQuit(null)).toBe(true)
    expect(h.show).not.toHaveBeenCalled()
  })

  it('ignoriert ungültige Zählerwerte', () => {
    q.setDirtyCount('viele')
    q.setDirtyCount(-3)
    q.setDirtyCount(Number.NaN)
    expect(q.confirmQuit(null)).toBe(true)
  })
})
