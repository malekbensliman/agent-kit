// What of a text is drawn, and what draws nothing. Pure. What draws nothing is
// judged by its Unicode property and not by a list: controls (a terminal's
// escape among them, and with it the whole code it starts), format characters,
// line and paragraph separators and every default-ignorable one (the tag
// characters, which can spell a sentence nobody sees, among them). Such a
// character stays only where it belongs to what is seen: U+FE0F after an
// emoji or in a keycap, a joiner between two emoji or between two letters of
// a script that joins them, and the tags of a flag.

// A terminal's own codes, which it obeys and never draws, each whole: a color
// or a cursor's move (CSI), a link or a title (OSC), device, application and
// privacy strings and a start of string (DCS, APC, PM, SOS) with their text up
// to BEL or the string's end (ST), all in 7 bits and in 8, and the choice of a
// character set. A string that never closes goes to its line's end, whatever
// other code stands in it: terminals differ there, and hiding is the safe
// side. Every reader of a text takes them out with this one function, so
// what the masker judges is what is drawn.
const ESC = '\u001b'
// eslint-disable-next-line no-control-regex
const INTRODUCER = /[\u001b\u0090\u0098\u009b\u009d-\u009f]/g
const STRING_8BIT = new Set(['\u0090', '\u0098', '\u009d', '\u009e', '\u009f'])
const between = (c: string | undefined, low: string, high: string) => c !== undefined && c >= low && c <= high

/** Where the code that starts at `i` ends, or `i` when none starts there. */
function codeEnd(text: string, i: number): number {
  const n = text.length
  const c = text[i]
  const next = c === ESC ? text[i + 1] : undefined
  if (next === '[' || c === '\u009b') {
    let j = i + (next ? 2 : 1)
    while (between(text[j], '0', '?')) j += 1
    while (between(text[j], ' ', '/')) j += 1
    return between(text[j], '@', '~') ? j + 1 : i
  }
  if ((next !== undefined && ']PX^_'.includes(next)) || STRING_8BIT.has(c ?? '')) {
    for (let j = i + (next ? 2 : 1); j < n; j++) {
      const at = text[j]
      if (at === '\u0007' || at === '\u009c') return j + 1
      if (at === ESC && text[j + 1] === '\\') return j + 2
      if (at === '\n' || at === '\r') return j
    }
    return n
  }
  if (next !== undefined && '()*+'.includes(next) && between(text[i + 2], '0', '~')) return i + 3
  return i
}

/** The text with every terminal's code made `fill`, one for each of its characters. */
export function withoutCodes(text: string, fill: string): string {
  INTRODUCER.lastIndex = 0
  let out = ''
  let from = 0
  for (let hit = INTRODUCER.exec(text); hit; hit = INTRODUCER.exec(text)) {
    const end = codeEnd(text, hit.index)
    if (end === hit.index) continue
    out += text.slice(from, hit.index) + fill.repeat(end - hit.index)
    from = end
    INTRODUCER.lastIndex = end
  }
  return from ? out + text.slice(from) : text
}

const DRAWS_NOTHING = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u
const EMOJI = /\p{Extended_Pictographic}|\p{Emoji_Modifier}/u
const JOINING_SCRIPT = /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Mandaic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}\p{Script=Thaana}]/u
const BLACK_FLAG = '\u{1f3f4}'
const CANCEL_TAG = '\u{e007f}'
const KEYCAP = '\u20e3'
// The flags that tags spell: England, Scotland and Wales. Tags after 🏴 that
// spell anything else are a sentence nobody sees.
const TAG_FLAGS = new Set(['gbeng', 'gbsct', 'gbwls'].map(region => [...region].map(c => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('') + CANCEL_TAG))

/**
 * The text with what draws nothing made `fill`, except where it belongs to
 * what is seen: a terminal's code whole, its own text included, and every
 * other such character by itself. Tabs and line ends are seen, and stay. A
 * fill of one character leaves every other character at its place.
 */
export function visible(text: string, fill = ' '): string {
  // Most text holds nothing unseen: no character is looked at twice.
  if (!DRAWS_NOTHING.test(text)) return text
  const chars = [...withoutCodes(text, fill)]
  let out = ''
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!
    if (c === '\n' || c === '\t' || c === '\r' || !DRAWS_NOTHING.test(c)) {
      out += c
      continue
    }
    const before = chars[i - 1] ?? ''
    const after = chars[i + 1] ?? ''
    // An emoji's presentation, and a keycap's (1️⃣).
    if ((c === '\ufe0f' || c === '\ufe0e') && (EMOJI.test(before) || (after === KEYCAP && /^[0-9#*]$/.test(before)))) out += c
    // 👩\u200d💻 is one emoji, and Persian and Devanagari write their joiners between letters.
    else if (c === '\u200d' && (EMOJI.test(before) || before === '\ufe0f') && EMOJI.test(after)) out += c
    else if ((c === '\u200d' || c === '\u200c') && JOINING_SCRIPT.test(before) && JOINING_SCRIPT.test(after)) out += c
    else if (before === BLACK_FLAG && TAG_FLAGS.has(chars.slice(i, i + 6).join(''))) {
      out += chars.slice(i, i + 6).join('')
      i += 5
    } else out += fill.repeat(c.length)
  }
  return out
}
