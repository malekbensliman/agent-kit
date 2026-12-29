// Formulas, diagrams and charts as pictures in the chat itself, each where
// Claude wrote it: a ```mermaid, ```math, ```plot or ```chart block is drawn in
// the block's place, and a formula written $$…$$ is made such a block first.
// Claude is told that this terminal draws them, once a session, and only what
// really is drawn here. A press on a picture shows its source, and back.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, PluginOptions } from 'claude-code'

import { afterDrawing } from '../shared/after'
import { readDrawn } from '../shared/pictures'
import { readMotion } from '../shared/motion'
import { glyph } from '../shared/look'
import type { InkChoice } from './ink'
import { forgetTheme, inkNow } from './ink'
import type { Item, Room } from './layout'
import { layoutDoc } from './layout'
import { cellAspect, cellHeight } from './model'
import type { PicturePart, PictureType } from './parts'
import { chatText, fencePicture, hashOf } from './parts'
import { hasTool, isInFlight, kick, pictureBytes, readPictures } from './typeset'

const pressed = atom({ plugin: 'cockpit', key: 'viewChatSources' } as const, [])
const told = atom({ plugin: 'cockpit', key: 'viewChatTold' } as const, null)
const draws = atom({ plugin: 'cockpit', key: 'viewChatDraws' } as const, null)
// The engine's own fact: a cell's size in pixels.
const cellPixels = atom({ plugin: 'engine', key: 'cellPixels' } as const, undefined)

/**
 * The blocks drawn in the chat. A `latex` block isn't: whoever asks for LaTeX
 * wants its source, and `math` is the word for a formula to be seen. Nor is
 * `csv`: it is data to copy.
 */
const DRAWN: Record<string, PictureType> = {
  math: 'math',
  katex: 'math',
  mermaid: 'diagram',
  dot: 'diagram',
  graphviz: 'diagram',
  gv: 'diagram',
  plot: 'chart',
  chart: 'chart',
  'vega-lite': 'chart',
  vegalite: 'chart',
  vl: 'chart',
}

const WORKING: Record<PictureType, string> = { math: 'typesetting a formula…', diagram: 'drawing a diagram…', chart: 'drawing a chart…', image: 'drawing…' }

// Set by registerChat.
const config: { isOn: boolean; ink: InkChoice } = { isOn: false, ink: 'auto' }
// Blocks and replies read lately: a row drawn again reads nothing again.
const blocks = new Map<string, PicturePart | undefined>()
const texts = new Map<string, string>()

function kept<T>(map: Map<string, T>, key: string, most: number, make: () => T): T {
  if (map.has(key)) return map.get(key) as T
  const made = make()
  map.set(key, made)
  if (map.size > most) map.delete(map.keys().next().value as string)
  return made
}

const blockOf = (lang: string, source: string) => kept(blocks, `${lang}\u0000${source}`, 120, () => fencePicture(lang, source))

/** A picture is as tall as the screen shows at once, or taller where its words would come out too small to read. */
const ROOM = { least: 20, most: 60, smallest: 0.6 }
const HINT = ' click for its source '

/** Claude Code's own tool for a chart, which draws it with characters. */
const PLAIN_CHART = 'mcp__easel__chart'

type Can = { math: boolean; scenes: boolean }

async function toolsHere($: EngineInterface): Promise<Can> {
  const [typst, latex, dvipng] = await Promise.all([hasTool($, 'typst'), hasTool($, 'latex'), hasTool($, 'dvipng')])
  return { math: latex && dvipng, scenes: typst }
}

const live: { isAsking: boolean } = { isAsking: false }

/** What the person can ask for and get as a picture in the chat, for a drawing to say; '' where nothing is drawn, or it isn't known yet. */
export async function askFor($: EngineInterface): Promise<string> {
  if (!config.isOn || !(await readDrawn($))?.isDrawn) return ''
  const can = await read($, draws)
  if (can === null && !live.isAsking) {
    live.isAsking = true
    // The tools are asked after without keeping the drawing waiting: it is drawn again with the answer.
    afterDrawing($, async () => {
      try {
        const found = await toolsHere($)
        await update($, draws, () => found)
      } finally {
        live.isAsking = false
      }
    })
  }
  const kinds = [...(can?.scenes ? ['a diagram', 'a chart'] : []), ...(can?.math ? ['a formula'] : [])]
  return kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1)}` : (kinds[0] ?? '')
}

/** What Claude is told, and only of what is drawn here; '' where nothing is. */
export function toldOf(can: Can, tools: readonly string[] = []): string {
  if (!can.math && !can.scenes) return ''
  const lines = [
    '# Pictures in this terminal',
    'This terminal draws the fenced blocks below as pictures, in their place in your reply. Use one whenever a formula, a diagram or a chart helps or is asked for, instead of drawing it with characters, and do not repeat it in characters. Write each at the top level of the reply, not inside a list, a quote or a table.',
  ]
  if (can.scenes && tools.includes(PLAIN_CHART)) lines.push(`For a chart write a \`\`\`chart block, not a call of ${PLAIN_CHART}: that one draws with characters.`)
  if (can.math) lines.push('- ```math: one formula in LaTeX (amsmath). Inside a sentence write short ones as $…$.')
  if (can.scenes) {
    lines.push(
      '- ```mermaid: flowchart, sequence, state, class, ER and pie diagrams. Keep labels short.',
      '- ```plot: functions of x, one setting a line: `title: …`, `x: -4..4`, numbers such as `mu = 0`, up to six curves as `y: exp(-x^2/2) "its name"`, and `fill: -1..1 "68%"` or `mark: 1.96 "95%"` to point at a range or a place.',
      '- ```chart: data. First `type: bar`, `line`, `area`, `point` or `pie`, then `title: …`, `unit: …` if there is one, then CSV rows under a header row.',
    )
  }
  return lines.join('\n')
}

// The answer the terminal gives comes a moment after the session starts: worth a short wait, since what Claude is told then stays.
async function whatToTell($: EngineInterface, tools: readonly string[]): Promise<string | undefined> {
  let drawn = await readDrawn($)
  for (let waited = 0; drawn === null && waited < 3000; waited += 100) {
    await $.clock.sleep(100)
    drawn = await readDrawn($)
  }
  if (drawn === null) return undefined
  if (!drawn.isDrawn) return ''
  return toldOf(await toolsHere($), tools)
}

export function registerChat(on: On, options: PluginOptions) {
  config.isOn = options.viewInChat !== false && options.viewPictures !== false
  if (!config.isOn) return
  config.ink = options.viewInk === 'any' || options.viewInk === 'dark' || options.viewInk === 'light' ? options.viewInk : 'auto'

  on('prompt.compose', {}, async ($, e, next) => {
    const composed = await next(e)
    try {
      if (!e.surfaces.includes('terminal') || e.traits.some(t => t === 'print' || t === 'bare' || t === 'teammate')) return composed
      let text = await read($, told)
      if (text === null) {
        const found = await whatToTell($, e.tools)
        if (found === undefined) return composed
        await update($, told, had => had ?? found)
        text = (await read($, told)) ?? found
      }
      return text ? { sections: [...composed.sections, { id: 'cockpit:pictures', text, scope: 'session' as const }] } : composed
    } catch {
      return composed
    }
  })

  // A new conversation has none of the pictures pressed in the last one.
  on('session.end', {}, async ($, e, next) => {
    if (e.reason === 'clear' || e.reason === 'resume') await update($, pressed, () => []).catch(() => undefined)
    return next(e)
  })

  on('config.set', {}, async ($, e, next) => {
    const set = await next(e)
    forgetTheme()
    return set
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    let text = e.props.text
    try {
      const drawn = await readDrawn($)
      if (drawn) text = kept(texts, `${drawn.isDrawn}${hashOf(text)}`, 60, () => chatText(e.props.text, drawn.isDrawn))
    } catch {
      // The reply as it was written.
    }
    return next(text === e.props.text ? e : { ...e, props: { ...e.props, text } })
  })

  on('ui.render', { component: 'CodeBlock', props: { language: Object.keys(DRAWN) } }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const drawn = await readDrawn($)
    if (!drawn?.isDrawn) return next(e)
    const { Box, Button, Image, Text } = $.ui.resolve(e)
    const { language, source, isClosed } = e.props
    const type = DRAWN[language] ?? 'diagram'
    // The block's first line is there and the rest is on its way: its words say what comes.
    if (!isClosed) return <Text color="inactive">{`${glyph('running', await readMotion($))} ${WORKING[type]}`}</Text>
    const part = blockOf(language, source)
    if (!part) return next(e)
    const [cell, open, pictures, ink] = await Promise.all([read($, cellPixels), read($, pressed), readPictures($), inkNow($, config.ink)])
    const room: Room = {
      cols: Math.max(20, (e.viewport?.columns ?? 100) - 4),
      rows: Math.max(ROOM.least, Math.min(ROOM.most, (e.viewport?.rows ?? 48) - 8)),
      smallest: ROOM.smallest,
      aspect: cellAspect(cell),
      cellHeight: cellHeight(cell),
      ink,
      base: '/',
      home: '/',
      root: '/',
    }
    const doc = { parts: [part], held: {}, cut: 0 }
    const item = layoutDoc(doc, pictures, room, { hasPictures: true, allSources: false, sources: new Set(open.filter(id => id === part.id)), isInFlight }).items[0]
    if (item?.kind !== 'picture') return next(e)
    const turn = () => update($, pressed, list => (list.includes(part.id) ? list.filter(id => id !== part.id) : [...list, part.id].slice(-200)))

    let bytes: string | undefined
    if (item.state === 'ready' && item.file) {
      bytes = await pictureBytes($, item.file)
      // Its file has gone: it is made again.
      if (bytes === undefined && item.job) kick($, [item.job])
    }
    if (item.state === 'pending' && item.job) kick($, [item.job])

    if (bytes !== undefined) {
      const alt = part.alt || ' '
      // The button keeps a cell at its left for the bar that marks it: taken from the margin, the picture stands in line with the text.
      return (
        <Box flexDirection="column">
          <Box key="picture-box" marginLeft={-1} alignSelf="flex-start">
            <Button key="picture-button" plain label={alt} onPress={turn}>
              <Image key="picture" source={{ png: bytes }} columns={item.cells.cols} rows={item.cells.rows} alt={alt} />
            </Button>
            <Box position="absolute" top={0} left={Math.max(1, Math.min(item.cells.cols + 2, room.cols - HINT.length))} display="none" hover={{ display: 'flex' }}>
              <Text color="inactive" backgroundColor="userMessageBackground">
                {HINT}
              </Text>
            </Box>
          </Box>
          {part.skipped ? <Text color="inactive">{part.skipped}</Text> : null}
        </Box>
      )
    }
    if (item.state === 'pending' || item.state === 'ready') {
      // On the main screen a row that has scrolled off is never drawn again: its source stands there until the picture does.
      if (e.viewport?.isFullscreen !== true) return next(e)
      return (
        <Box flexDirection="column" height={item.rows}>
          <Text color="inactive">{`${glyph('running', await readMotion($))} ${WORKING[type]}`}</Text>
        </Box>
      )
    }
    // As its source: asked for, with the way back to the picture, or with the reason under it.
    const why = whyNot(item)
    if (item.why !== 'asked' && !why) return next(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        {why ? <Text color="inactive">{why}</Text> : <Button key="picture-button" plain dimColor label="▴ picture" onPress={turn} />}
      </Box>
    )
  })
}

/** Why a block stays its source; nothing for one whose source was asked for. */
function whyNot(item: Extract<Item, { kind: 'picture' }>): string | undefined {
  if (item.why === undefined || item.why === 'asked') return undefined
  return item.tool ? `${item.why}: install ${item.tool} to see it drawn` : item.why
}
