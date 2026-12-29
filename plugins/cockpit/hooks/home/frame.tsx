// What the sidebar does to a tab's drawing on a terminal, so that every tab
// looks and handles alike and none has to see to it: where the focus ring
// starts, which keys show, and how a row to press is lit. No `$`.
import type { ElementTable, RenderElement } from 'claude-code'

type Node = { type?: unknown; props?: Record<string, unknown> | null; children?: unknown }

// Deeper than any tab draws.
const DEEPEST = 60

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && 'type' in value
const isColumn = (node: Node) => node.type === 'Box' && node.props?.flexDirection === 'column'
const childrenOf = (node: Node): readonly unknown[] => (Array.isArray(node.children) ? node.children : node.children === undefined ? [] : [node.children])

/** A row to press: a plain button with a content of its own, in a column. A label beside others is no row. */
const isRow = (node: Node, inColumn: boolean) => inColumn && node.type === 'Button' && node.props?.plain === true && childrenOf(node).length > 0

/** The first button that passes, in the order they are drawn. */
function find(value: unknown, test: (node: Node, inColumn: boolean) => boolean, inColumn = false, depth = 0): Node | undefined {
  if (depth > DEEPEST) return undefined
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = find(child, test, inColumn, depth + 1)
      if (found) return found
    }
    return undefined
  }
  if (!isNode(value)) return undefined
  if (value.type === 'Button') return typeof value.props?.key === 'string' && test(value, inColumn) ? value : undefined
  return find(value.children, test, isColumn(value), depth + 1)
}

/**
 * A tab's drawing in the sidebar, and the key of the button the focus ring
 * starts at: the one the tab marked, else its first row, else its first
 * button; never a name in the strip above.
 */
export function framed(ui: ElementTable, body: RenderElement, hasKeyboard: boolean): { body: RenderElement; start?: string } {
  const start = find(body, node => node.props?.autoFocus === true) ?? find(body, isRow) ?? find(body, () => true)
  return { body: dress(ui, body, { start, hasKeyboard }, false, 0) as RenderElement, ...(start ? { start: start.props?.key as string } : {}) }
}

type Dress = { start: Node | undefined; hasKeyboard: boolean }

// What stays as it is is not copied.
function dress(ui: ElementTable, value: unknown, how: Dress, inColumn: boolean, depth: number): unknown {
  if (depth > DEEPEST) return value
  if (Array.isArray(value)) {
    const next = value.map(child => dress(ui, child, how, inColumn, depth + 1))
    return next.some((child, i) => child !== value[i]) ? next : value
  }
  if (!isNode(value)) return value
  if (value.type === 'Button') return dressButton(ui, value, how, inColumn)
  if (value.children === undefined) return value
  const children = dress(ui, value.children, how, isColumn(value), depth + 1)
  return children === value.children ? value : { ...value, children }
}

function dressButton(ui: ElementTable, node: Node, { start, hasKeyboard }: Dress, inColumn: boolean): unknown {
  const { hotkey, ...rest } = node.props ?? {}
  // A key that shows is one that works: while the prompt has the keyboard, none does.
  const props: Record<string, unknown> = { ...rest, ...(hotkey !== undefined && hasKeyboard ? { hotkey } : {}), ...(node === start ? { autoFocus: true } : {}) }
  if (!isRow(node, inColumn)) return { ...node, props }
  const { Box, Text } = ui
  // A plain button is inverted whole under the ring or the pointer. One with a
  // box in it is marked by a bar in a cell it keeps at its left: that cell is
  // taken from the margin, so the row's words stay in line with the rest.
  const children = childrenOf(node).filter(child => child !== '')
  const button = { ...node, props, children: children.some(child => isNode(child) && child.type === 'Box') ? children : [<Box>{children.map(cell => (typeof cell === 'string' ? <Text>{cell}</Text> : cell)) as RenderElement[]}</Box>] }
  return (
    <Box key={`row-${String(props.key)}`} marginLeft={-1} hover={{ backgroundColor: 'userMessageBackground' }}>
      {button as unknown as RenderElement}
    </Box>
  )
}
