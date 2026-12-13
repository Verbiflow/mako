import { problemType, type Problem, type ProblemType } from "@mako/protocol/envelope"
import { z } from "zod"

/** The largest picture a viewer draws, in device pixels. */
export const ControlVideoBoxSchema = z.lazy(() => z.object({
  width: z.number().int().min(16).max(8192),
  height: z.number().int().min(16).max(8192),
}).strict())

/**
 * A pinned watch ends when the preview changes source. Repeating a watch on the same stream updates
 * its maximum size and requests a fresh picture. Each message carries one ControlVideoPacket.
 */
export const ControlVideoWatchSchema = z.lazy(() => z.object({
  kind: z.literal("control-video"),
  conversationId: z.string().min(1).max(1024),
  sourceId: z.string().uuid().optional(),
  box: ControlVideoBoxSchema.optional(),
}).strict())
export type ControlVideoWatch = z.infer<typeof ControlVideoWatchSchema>

/**
 * How the machine ends a preview's video, each as its own problem: no turn drives the tab (it streams again when the
 * agent next acts), the preview ended, or the video failed.
 */
export const CONTROL_VIDEO_ENDINGS = {
  paused: { type: "unavailable", title: "Paused between turns" },
  gone: { type: "not-found", title: "The preview ended" },
  failed: { type: "failed", title: "The preview's video stopped" },
} as const satisfies Record<string, { type: ProblemType; title: string }>
export type ControlVideoEnding = keyof typeof CONTROL_VIDEO_ENDINGS
/** Why a watch of a conversation with no preview ends `gone`: said the same before control has loaded, when none has one. */
export const NOTHING_SHOWN = "Nothing is shown for this conversation"

/** Which of the machine's endings a stream's end is; `lost` for any other, such as the link closing under it. */
export function controlVideoEnding(problem: Problem | undefined): ControlVideoEnding | "lost" {
  if (!problem) return "lost"
  const type = problemType(problem)
  const matches = (ending: ControlVideoEnding) =>
    CONTROL_VIDEO_ENDINGS[ending].type === type && CONTROL_VIDEO_ENDINGS[ending].title === problem.title
  return matches("paused") ? "paused" : matches("gone") ? "gone" : matches("failed") ? "failed" : "lost"
}
