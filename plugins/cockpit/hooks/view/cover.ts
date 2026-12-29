// Credentials covered as they will be drawn, not only as they are written:
// the Markdown element unescapes `ghp\_…` and `&#95;` into a whole token, and
// latex draws `\text{ghp}\_\text{…}` as one. No `$`.
import { coverTokens, findTokens } from '../shared/secrets'

// The named entities that write a character a token is made of.
const NAMED: Record<string, string> = { lowbar: '_', UnderBar: '_', dash: '-', hyphen: '-', period: '.', sol: '/', plus: '+', equals: '=', colon: ':', num: '#', commat: '@', amp: '&' }

const ESCAPABLE = /[!-/:-@[-`{-~]/
const ENTITY = /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z]{2,8});/y

// One entity as its character, or undefined where it isn't one this reads.
function entity(body: string): string | undefined {
  if (body.startsWith('#')) {
    const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : undefined
  }
  return NAMED[body]
}

/**
 * The text with every credential replaced by `…`: those written whole, and
 * those the Markdown element would make whole by taking out a backslash or
 * reading an entity. Linear in the text's length.
 */
export function coverAll(text: string): string {
  const plainly = coverTokens(text)
  if (!/[\\&]/.test(plainly)) return plainly
  // The text as drawn, and where each of its characters starts in what is written.
  let view = ''
  const from: number[] = []
  for (let i = 0; i < plainly.length; ) {
    const ch = plainly[i] as string
    if (ch === '\\' && ESCAPABLE.test(plainly[i + 1] ?? '')) {
      from.push(i)
      view += plainly[i + 1]
      i += 2
      continue
    }
    if (ch === '&') {
      ENTITY.lastIndex = i
      const m = ENTITY.exec(plainly)
      const decoded = m ? entity(m[1] ?? '') : undefined
      if (m && decoded !== undefined) {
        for (let k = 0; k < decoded.length; k++) from.push(i)
        view += decoded
        i += m[0].length
        continue
      }
    }
    from.push(i)
    view += ch
    i++
  }
  // The shared search, with all its readings: a key block, a key split by a color code, one glued to the next.
  const ranges: [number, number][] = findTokens(view).map(t => [from[t.from] ?? 0, t.to < from.length ? (from[t.to] as number) : plainly.length])
  if (!ranges.length) return plainly
  ranges.sort((a, b) => a[0] - b[0])
  let out = ''
  let at = 0
  for (const [start, end] of ranges) {
    if (end <= at) continue
    out += `${plainly.slice(at, Math.max(at, start))}${start >= at ? '…' : ''}`
    at = end
  }
  return out + plainly.slice(at)
}

/** Whether a formula, as latex will draw it, spells a credential: its commands and braces taken out. */
export function spellsToken(tex: string): boolean {
  const drawn = tex
    .replace(/\\[A-Za-z]+\*?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\\(.)/g, '$1')
  return findTokens(drawn).length > 0
}
