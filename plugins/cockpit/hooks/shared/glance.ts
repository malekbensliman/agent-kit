// What an area says of itself in a few words, for the home page. Each area
// exports a function that answers with one, from what it already knows: a
// glance waits for no read of its own.
import type { Look } from './look'

export type Glance = {
  text: string
  /** Its state, where it has one: the glyph and the color it is drawn in. */
  look?: Look
}
