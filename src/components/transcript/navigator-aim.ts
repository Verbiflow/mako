/** A pointer position in client pixels. */
export interface Point {
  x: number
  y: number
}

/** The edge of the open card that faces the ticks: the card opens inward of the rail, so it is the card's right. */
export interface NearEdge {
  right: number
  top: number
  bottom: number
}

/**
 * Whether a pointer that moved from `from` to `to` is heading into the open card: `to` lies inside the triangle from
 * `from` to the card's near edge. A pointer going from a tick to its card crosses its neighbours' ticks on the way, and
 * the card must not follow them while the pointer is plainly on its way to it. A move straight up or down the rail,
 * or away from the card, is not heading into it, so reading the ticks one by one still follows the pointer at once.
 */
export function headingInto(from: Point, to: Point, card: NearEdge): boolean {
  if (to.x >= from.x || from.x <= card.right) return false
  const top = { x: card.right, y: card.top }
  const bottom = { x: card.right, y: card.bottom }
  const side = (a: Point, b: Point) => (b.x - a.x) * (to.y - a.y) - (b.y - a.y) * (to.x - a.x)
  const sides = [side(from, top), side(top, bottom), side(bottom, from)]
  return !(sides.some((each) => each < 0) && sides.some((each) => each > 0))
}
