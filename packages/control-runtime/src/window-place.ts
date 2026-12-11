import { z } from "zod"

/**
 * Where a window was when its screenshot was taken, so a coordinate read off that picture is refused once it no longer
 * points where it did. A screenshot's view token carries it; before a coordinate action with that token the window is
 * read again (one `list_windows`), and the action is refused before any input when the window moved, was resized, left
 * the screen, or when another window of its app opened over it (a sheet, a dialog, an open panel). An action without a
 * token is sent as before.
 *
 * The scale is the screenshot's own: it can't change without the window's frame changing too, unless the display's
 * resolution changes under it, which a new screenshot catches.
 */
export interface WindowPlace {
  x: number
  y: number
  width: number
  height: number
  onScreen: boolean
  /** The app's other real windows over this one, by id: a sheet, a dialog or a panel opened since makes it change. */
  over: readonly number[]
}

const BoundsSchema = z.lazy(() => z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }))
/** The part of a `list_windows` answer a window's place is read from. */
export const ListedWindowsSchema = z.lazy(() =>
  z.looseObject({
    windows: z.array(
      z.looseObject({
        window_id: z.number().int(),
        pid: z.number().int(),
        title: z.string().nullable().optional(),
        bounds: BoundsSchema.optional(),
        z_index: z.number().nullable().optional(),
        is_on_screen: z.boolean().nullable().optional(),
      })
    ),
  })
)

export type ListedWindows = z.infer<typeof ListedWindowsSchema>
export type ListedWindow = ListedWindows["windows"][number]

/** A strip no taller or wider than a toolbar, or a tooltip: never what covers a window's content. */
const SLIVER = 40

/** The place of `windowId` in its app's listed windows, or nothing when it isn't listed. */
export function windowPlace(listed: ListedWindows, pid: number, windowId: number): WindowPlace | undefined {
  const windows = listed.windows.filter((window) => window.pid === pid)
  const self = windows.find((window) => window.window_id === windowId)
  if (!self?.bounds) return undefined
  const box = self.bounds
  const over = windows
    .filter((window) => {
      if (window.window_id === windowId || window.is_on_screen === false || !window.bounds) return false
      const { x, y, width, height } = window.bounds
      if (width <= SLIVER || height <= SLIVER) return false
      // Over it: in front where the stacking order is known, and covering part of it.
      const inFront = self.z_index == null || window.z_index == null || window.z_index > self.z_index
      const overlaps = x < box.x + box.width && x + width > box.x && y < box.y + box.height && y + height > box.y
      return inFront && overlaps
    })
    .map((window) => window.window_id)
    .sort((a, b) => a - b)
  return { x: box.x, y: box.y, width: box.width, height: box.height, onScreen: self.is_on_screen !== false, over }
}

/** What changed between a screenshot's place and the window's place now, in words, or nothing when it is the same. */
export function placeChange(before: WindowPlace, now: WindowPlace | undefined): string | undefined {
  if (!now) return "closed"
  if (!now.onScreen) return "left the screen"
  const moved = Math.abs(now.x - before.x) >= 1 || Math.abs(now.y - before.y) >= 1
  const resized = Math.abs(now.width - before.width) >= 1 || Math.abs(now.height - before.height) >= 1
  if (resized) return `was resized from ${size(before)} to ${size(now)}`
  if (moved) return `moved from ${Math.round(before.x)},${Math.round(before.y)} to ${Math.round(now.x)},${Math.round(now.y)}`
  const opened = now.over.filter((id) => !before.over.includes(id))
  if (opened.length) return `has a new window of its app over it (a sheet, dialog or panel: window ${opened.join(", ")})`
  return undefined
}

function size(place: WindowPlace) {
  return `${Math.round(place.width)}×${Math.round(place.height)}`
}

/** The refusal of a coordinate action whose screenshot no longer matches its window. */
export function placeRefusalMessage(change: string): string {
  return `This window ${change} since that screenshot, so its coordinates no longer point where they did. Nothing was sent. Take a new screenshot and use its view token (or act on an element by its ref).`
}
