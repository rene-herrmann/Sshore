// Erzeugt resources/icon.png (1024x1024) ohne externe Abhängigkeiten.
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const N = 1024
const SS = 3 // Supersampling pro Achse
const px = Buffer.alloc(N * N * 4)

const lerp = (a, b, t) => a + (b - a) * t
const c1 = [92, 108, 255]
const c2 = [160, 92, 255]

function inRoundRect(x, y, r) {
  const m = 64 // Rand
  const lo = m,
    hi = N - m
  if (x < lo || x > hi || y < lo || y > hi) return false
  const cx = Math.min(Math.max(x, lo + r), hi - r)
  const cy = Math.min(Math.max(y, lo + r), hi - r)
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
}
const inRect = (x, y, x0, y0, x1, y1) => x >= x0 && x <= x1 && y >= y0 && y <= y1
function inTri(x, y, a, b, c) {
  const s = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])
  const p = [x, y]
  const d1 = s(p, a, b),
    d2 = s(p, b, c),
    d3 = s(p, c, a)
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))
}
// Zwei Pfeile (Upload links, Download rechts)
function glyph(x, y) {
  // Upload ↑
  if (inRect(x, y, 330, 400, 394, 740)) return true
  if (inTri(x, y, [362, 270], [250, 410], [474, 410])) return true
  // Download ↓
  if (inRect(x, y, 630, 284, 694, 624)) return true
  if (inTri(x, y, [662, 754], [550, 614], [774, 614])) return true
  return false
}

for (let j = 0; j < N; j++) {
  for (let i = 0; i < N; i++) {
    let cover = 0,
      white = 0
    for (let sj = 0; sj < SS; sj++)
      for (let si = 0; si < SS; si++) {
        const x = i + (si + 0.5) / SS,
          y = j + (sj + 0.5) / SS
        if (inRoundRect(x, y, 230)) {
          cover++
          if (glyph(x, y)) white++
        }
      }
    const t = (i + j) / (2 * N)
    const base = [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]
    const w = cover ? white / cover : 0
    const o = (j * N + i) * 4
    px[o] = lerp(base[0], 255, w)
    px[o + 1] = lerp(base[1], 255, w)
    px[o + 2] = lerp(base[2], 255, w)
    px[o + 3] = Math.round((cover / (SS * SS)) * 255)
  }
}

// PNG kodieren
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const c = Buffer.alloc(4)
  c.writeUInt32BE(crc(td))
  return Buffer.concat([len, td, c])
}
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(N, 0)
ihdr.writeUInt32BE(N, 4)
ihdr[8] = 8
ihdr[9] = 6
const raw = Buffer.alloc((N * 4 + 1) * N)
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0
  px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4)
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
])
mkdirSync('resources', { recursive: true })
writeFileSync('resources/icon.png', png)
console.log('resources/icon.png geschrieben', png.length, 'Bytes')
