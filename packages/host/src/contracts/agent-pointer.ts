/** The desktop's agent pointer overlay and its page: where on a display a Thread's pointer is drawn. */

/**
 * One move of a Thread's pointer as the desktop's overlay page draws it (`src/agent-pointer/page.ts`): in the window's
 * points, with the window's top-left corner in the page's pixels (its display's points).
 */
export interface AgentPointerMove {
  id: string
  at: number
  x: number
  y: number
  pressed: boolean
  glideMs: number
  width: number
  height: number
  left: number
  top: number
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** How much of `rect` a display's `bounds` show, in square points. */
export function displayOverlap(rect: Rect, bounds: Rect): number {
  const width = Math.min(rect.x + rect.width, bounds.x + bounds.width) - Math.max(rect.x, bounds.x)
  const height = Math.min(rect.y + rect.height, bounds.y + bounds.height) - Math.max(rect.y, bounds.y)
  return Math.max(0, width) * Math.max(0, height)
}

/** A move for the overlay page of the display at `display`: the window's corner from the display's own corner. */
export function agentPointerMove(
  pointer: { conversationId: string; at: number; x: number; y: number; pressed: boolean; glideMs: number; width: number; height: number; screen: Rect },
  display: Rect
): AgentPointerMove {
  return {
    id: pointer.conversationId,
    at: pointer.at,
    x: pointer.x,
    y: pointer.y,
    pressed: pointer.pressed,
    glideMs: pointer.glideMs,
    width: pointer.width,
    height: pointer.height,
    left: pointer.screen.x - display.x,
    top: pointer.screen.y - display.y,
  }
}
