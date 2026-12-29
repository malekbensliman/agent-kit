// What other areas add to the targets row, and the band's own settings. Pure.
//
// The band stands outermost on `AbovePrompt` and calls `next(e)`; an inner
// area with something to say answers a Box keyed `segment-<area>`, holding
// the next one in. The engine's own node means nobody had anything to say.
import { cells } from './cells'

type Node = { type?: unknown; props?: Record<string, unknown> | null; children?: unknown[] }

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && 'type' in value

/** Whether another area answered a part of the targets row. */
export const isSegment = (value: unknown): boolean => {
  if (!isNode(value)) return false
  const key = (value as { key?: unknown }).key ?? value.props?.key
  return typeof key === 'string' && key.startsWith('segment-')
}

/**
 * The parts the chain holds, each by itself: an area's own children in a Box
 * of its own, then the parts nested in it. So each part stands apart, with a
 * separator, and wraps to a line by itself.
 */
export function segmentParts<T>(value: T, depth = 0): T[] {
  if (depth > 16 || !isSegment(value)) return []
  const node = value as unknown as Node
  const children = node.children ?? []
  const own = children.filter(child => !isSegment(child))
  return [...(own.length ? [{ ...node, children: own } as unknown as T] : []), ...children.filter(isSegment).flatMap(child => segmentParts(child as T, depth + 1))]
}

/**
 * About how many cells a drawn part takes: its texts, a button's label, and
 * the gaps of each row of boxes. Enough to place it on a line; it is drawn as
 * it came, never cut.
 */
export function measure(value: unknown, depth = 0): number {
  if (depth > 32) return 0
  if (typeof value === 'string' || typeof value === 'number') return cells(String(value))
  if (Array.isArray(value)) return value.reduce((n: number, child) => n + measure(child, depth + 1), 0)
  if (!isNode(value)) return 0
  const props = value.props ?? {}
  if (props.display === 'none' || props.position === 'absolute') return 0
  const children = (value.children ?? (props.children as unknown[] | undefined) ?? []).flat(8).filter(c => c !== null && c !== undefined && c !== false && c !== '')
  if (value.type === 'Button') {
    const label = typeof props.label === 'string' ? cells(props.label) : children.reduce((n: number, c) => n + measure(c, depth + 1), 0)
    return label + (typeof props.hotkey === 'string' ? 3 : 0) + (props.plain ? 0 : 4)
  }
  const widths = children.map(c => measure(c, depth + 1))
  if (value.type === 'Box' && String(props.flexDirection ?? 'row').startsWith('column')) return Math.max(0, ...widths)
  const gap = value.type === 'Box' ? gapCells(props.columnGap ?? props.gap) : 0
  return widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, widths.filter(w => w > 0).length - 1)
}

const gapCells = (gap: unknown) => (typeof gap === 'number' ? gap : gap === 'md' ? 2 : gap === 'lg' ? 3 : gap === 'xl' ? 4 : gap ? 1 : 0)

/** The band's own settings, brought into range: `agents` on unless off, finished bars kept 5 to 600 seconds. */
export function bandOptions(options: Readonly<Record<string, unknown>>): { showAgents: boolean; keepMs: number } {
  const seconds = Number(options.autoCloseSeconds)
  const kept = Number.isFinite(seconds) && typeof options.autoCloseSeconds !== 'boolean' && options.autoCloseSeconds !== '' ? Math.round(seconds) : 30
  return { showAgents: options.agents !== false, keepMs: Math.min(600, Math.max(5, kept)) * 1000 }
}
