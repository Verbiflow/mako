import { z } from "zod"

/**
 * What an agent's control session asks the host before each input it sends to an app's window on the person's own
 * screen (`native-drive.ts`): which app and window it drives, and with which driver action. The host shows the person
 * that Mako drives the window and answers whether the input may go (`NativeDrives` in the host).
 */
export const NativeDriveRequestSchema = z.lazy(() => z.object({
  pid: z.number().int().positive(),
  /** Absent for a keyboard action addressed to the app's focused window. */
  windowId: z.number().int().positive().optional(),
  tool: z.string().min(1).max(100),
}).strict())
export type NativeDriveRequest = z.infer<typeof NativeDriveRequestSchema>

/**
 * What the person did that paused an agent: pressed a button or scrolled in the window it drives, typed while its app
 * was in front, or pressed Escape anywhere.
 */
export const PersonInputSchema = z.enum(["press", "scroll", "key", "escape"])
export type PersonInput = z.infer<typeof PersonInputSchema>

/**
 * The host's answer: the input may go (`active`); the person took over and the Thread's computer use waits until they
 * press Resume or send their next message (`paused`); or they pressed Stop, which ends it for this turn (`stopped`).
 */
export const NativeDriveAnswerSchema = z.lazy(() => z.discriminatedUnion("state", [
  z.object({ state: z.literal("active") }).strict(),
  z.object({ state: z.literal("paused"), input: PersonInputSchema }).strict(),
  z.object({ state: z.literal("stopped") }).strict(),
]))
export type NativeDriveAnswer = z.infer<typeof NativeDriveAnswerSchema>
