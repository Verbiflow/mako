import { z } from "zod"
import type { PlaceHarnessBlock } from "./place-harnesses.js"

/**
 * `mako:thread-move-check`: what moving a Thread to another of the person's devices would meet, weighed by the host
 * that runs it before anything is made or released (docs/device-network.md, section 4). The place picker of an open
 * Thread says it on the device's row with its one fix, and `thread_move` refuses with it before asking anyone.
 *
 * - `ready`: nothing stops it; the move weighs it all again as it goes.
 * - `kept`: the Thread can't move now, wherever to (its tree, a turn in the project folder, a tab not yet started):
 *   said in place of the rows, as for the cloud.
 * - `unreachable`: the device didn't answer (asleep, off, its link down): its row's own state says what brings it back.
 * - `update`: the device's Mako takes no such move: its row's Update fixes it.
 * - `harness`: a Session's harness isn't installed there, isn't signed in there, or can't go on in another folder, with
 *   the one fix (`PlaceHarnessBlock`: install it there, sign in there, or go on on the nearest harness ready there).
 * - `checkout`: the device can't reach the Thread's remote with its own credentials, said with what gives it access.
 */
export type DeviceMoveCheck =
  | { kind: "ready" }
  | { kind: "kept"; reason: string }
  | { kind: "unreachable"; reason: string }
  | { kind: "update"; reason: string }
  | { kind: "harness"; reason: string; block: PlaceHarnessBlock }
  | { kind: "checkout"; reason: string }

/** `mako:place-reach`'s input: the remote another device's Thread works in, as its `origin` names it. */
export const PlaceReachInputSchema = z.lazy(() => z.object({ remote: z.string().min(1) }).strict())
export type PlaceReachInput = z.infer<typeof PlaceReachInputSchema>

/**
 * Whether this device could work in a remote's project, nothing cloned (`PlacedCheckouts.reach`): it has a checkout,
 * or its Git reaches the remote on its own credentials, or why not.
 */
export const PlaceReachSchema = z.lazy(() => z.union([z.object({ held: z.string() }), z.object({ reachable: z.literal(true) }), z.object({ refused: z.string() })]))
export type PlaceReach = z.infer<typeof PlaceReachSchema>
