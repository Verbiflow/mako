import { z } from "zod"
import { AppshotTargetSchema } from "./appshots.js"

export const ScreenRectSchema = z.lazy(() => z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive().max(100_000),
  height: z.number().finite().positive().max(100_000),
}))

/**
 * What an agent's native pointer input is about to do, sent by its control session to the host before the input
 * (`native-pointer.ts`): the window, its frame on the screen in points, and where the pointer goes in the window's own
 * points from its top-left corner. A click or scroll is one point; a drag is its start and its end.
 */
export const NativePointRequestSchema = z.lazy(() => z.object({
  window: AppshotTargetSchema,
  bounds: ScreenRectSchema,
  points: z.array(z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    /** `press` for a click, `move` for a scroll or a hover, `drag` for where a drag that pressed at the point before it ends. */
    kind: z.enum(["press", "move", "drag"]),
  }).strict()).min(1).max(2),
  /** How long the driver takes over a drag, from its press to its release. */
  dragMs: z.number().int().min(0).max(10_000).optional(),
  /**
   * Whether the person can see where it lands on their screen: the window is on screen and no other window covers
   * the points. The screen's overlay draws only a visible pointer; the desk's card draws the window either way.
   */
  visible: z.boolean().optional(),
}).strict())
export type NativePointRequest = z.infer<typeof NativePointRequestSchema>

/**
 * The host's answer: how long it held the input while the pointer glided there, 0 when nobody watched; and whether a
 * screen could show the pointer at all (a desktop app is open on the host's machine), so the session knows whether to
 * check what the person can see before its next action.
 */
export const NativePointAnswerSchema = z.lazy(() => z.object({ heldMs: z.number().min(0), screen: z.boolean().optional() }))
export type NativePointAnswer = z.infer<typeof NativePointAnswerSchema>
