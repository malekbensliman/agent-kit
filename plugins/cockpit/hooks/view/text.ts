// Cutting text between whole characters: a cut by UTF-16 units can leave half
// an emoji, a letter without its accent, or a flag split in two, and typst or
// the terminal then draws garbage. No `$`.

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined

/** The first `max` UTF-16 units of a text, never half of a surrogate pair. */
export function headOf(text: string, max: number): string {
  if (text.length <= max) return text
  const code = text.charCodeAt(max - 1)
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max)
}

/** The text's first `count` characters as a person counts them, or the whole text when it is shorter. */
function firstCharacters(text: string, count: number): string {
  // Only so much is looked at: a character is rarely more than a dozen units.
  const near = headOf(text, count * 16)
  if (segmenter) {
    let end = 0
    let n = 0
    for (const s of segmenter.segment(near)) {
      if (n === count) return near.slice(0, end)
      end = s.index + s.segment.length
      n++
    }
    return near.slice(0, end)
  }
  // Without a segmenter: whole code points, and no joiner, variation selector or mark left hanging.
  let out = ''
  let n = 0
  for (const ch of near) {
    const isJoined = /^[\u200d\ufe0e\ufe0f\u0300-\u036f\u{1f3fb}-\u{1f3ff}]$/u.test(ch) || out.endsWith('\u200d')
    if (n >= count && !isJoined) break
    out += ch
    if (!isJoined) n++
  }
  return out
}

/** How many characters a person would count in a short text. */
export function characterCount(text: string): number {
  return segmenter ? [...segmenter.segment(text)].length : [...text].length
}

/** The text at most `max` characters long, cut with an ellipsis between whole characters. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text
  const kept = firstCharacters(text, max)
  if (kept.length === text.length) return text
  return `${firstCharacters(text, Math.max(0, max - 1))}…`
}
