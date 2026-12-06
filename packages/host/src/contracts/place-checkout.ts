import { z } from "zod"

/**
 * `mako:place-checkout`: another of the account's devices asks this one for its checkout of a project's Git remote,
 * found among its clones and the folders its Threads work in, or cloned into its projects folder when it has none
 * (`PlacedCheckouts`). What a start on this device from elsewhere works in (`LiveStartOptions.device`), and what a move
 * here makes its worktree in.
 */
export const PlaceCheckoutInputSchema = z.lazy(() => z.object({
  /** The project's remote as the asking device's `origin` names it: a URL or `user@host:path`, never a path here. */
  remote: z.string().min(1),
}))
export type PlaceCheckoutInput = z.infer<typeof PlaceCheckoutInputSchema>

/** The checkout's folder on this device, or why there's none (a clone that failed, a remote that's a path). */
export const PlaceCheckoutSchema = z.lazy(() => z.union([z.object({ folder: z.string() }), z.object({ refused: z.string() })]))
export type PlaceCheckout = z.infer<typeof PlaceCheckoutSchema>

/**
 * Whether a remote can be cloned from another device: a URL or an scp-like address. A path names a folder on the
 * asking device, which isn't here; one starting with a dash would read as an option.
 */
export function cloneableRemote(remote: string): boolean {
  const text = remote.trim()
  if (!text || text.startsWith("-")) return false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return !/^file:/i.test(text)
  return /^(?:[^@/\s]+@)?[^:/\s]+:(?!\/\/)\S+$/.test(text)
}
