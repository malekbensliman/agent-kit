// Cells a text takes on a terminal, and texts cut to a number of cells. No `$`.

// Emoji drawn as pictures take two cells: the blocks of them, and the signs
// below U+1F000 that have an emoji presentation of their own (✅ ❌ ✨ ⚡ ⭐ ⏳).
const EMOJI_SIGNS = new Set([
  0x231a, 0x231b, 0x23e9, 0x23ea, 0x23eb, 0x23ec, 0x23f0, 0x23f3, 0x25fd, 0x25fe, 0x2614, 0x2615, 0x267f, 0x2693, 0x26a1, 0x26aa, 0x26ab, 0x26bd, 0x26be,
  0x26c4, 0x26c5, 0x26ce, 0x26d4, 0x26ea, 0x26f2, 0x26f3, 0x26f5, 0x26fa, 0x26fd, 0x2705, 0x270a, 0x270b, 0x2728, 0x274c, 0x274e, 0x2753, 0x2754, 0x2755,
  0x2757, 0x2795, 0x2796, 0x2797, 0x27b0, 0x27bf, 0x2b1b, 0x2b1c, 0x2b50, 0x2b55,
])

const isWide = (c: number) =>
  (c >= 0x1100 && c <= 0x115f) || (c >= 0x2648 && c <= 0x2653) || EMOJI_SIGNS.has(c) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
  (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ||
  c === 0x1f004 || c === 0x1f0cf || c === 0x1f18e || (c >= 0x1f191 && c <= 0x1f19a) || (c >= 0x1f200 && c <= 0x1f2ff) || (c >= 0x1f300 && c <= 0x1faff) ||
  (c >= 0x20000 && c <= 0x3fffd)
const isZero = (c: number) => (c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || (c >= 0xfe00 && c <= 0xfe0f)

/** Cells a text takes on a terminal: a wide character two, a joining mark none, a sign asked to be an emoji (U+FE0F after it) two. */
export function cols(s: string): number {
  const points = [...s].map(ch => ch.codePointAt(0) ?? 0)
  let n = 0
  points.forEach((c, i) => {
    if (isZero(c)) return
    n += isWide(c) || points[i + 1] === 0xfe0f ? 2 : 1
  })
  return n
}

// Characters with what joins them: a sign and its U+FE0F stay together.
function clusters(s: string): string[] {
  const out: string[] = []
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0
    if (out.length && isZero(c)) out[out.length - 1] += ch
    else out.push(ch)
  }
  return out
}

/** The text cut to `width` cells, an ellipsis in the last when cut. */
export function fit(s: string, width: number): string {
  if (width <= 0) return ''
  if (cols(s) <= width) return s
  let out = ''
  let n = 0
  for (const ch of clusters(s)) {
    const w = cols(ch)
    if (n + w > width - 1) break
    out += ch
    n += w
  }
  return `${out}…`
}
