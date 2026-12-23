import { z } from "zod"

/**
 * Where the app is in the update cycle.
 *
 * `unsupported` is the normal state when running from a checkout: there is no
 * feed and never will be, and the UI should say that rather than sit on
 * "checking" forever. `ready` is the only state with a button attached — the
 * install is always a decision, never a surprise mid-turn.
 */
export interface UpdateState {
  status:
    | "idle"
    | "checking"
    | "current"
    | "downloading"
    | "ready"
    | "error"
    | "unsupported"
  /** The version currently running. */
  version: string
  /** The version waiting, once there is one. */
  available?: string
  /** Download percentage, while downloading. */
  progress?: number
  notes?: string
  error?: string
}

/** What the desktop app, which runs the updater, tells its host (`desktop-channel.ts`). */
export const UpdateStateSchema = z.object({
  status: z.enum(["idle", "checking", "current", "downloading", "ready", "error", "unsupported"]),
  version: z.string().max(100),
  available: z.string().max(100).optional(),
  progress: z.number().min(0).max(100).optional(),
  notes: z.string().max(4000).optional(),
  error: z.string().max(4000).optional(),
}) satisfies z.ZodType<UpdateState>
