import { z } from "zod"

/**
 * Signing a harness in on another of the person's devices from the one they're at (docs/device-network.md, section
 * 4): the device runs the harness's own sign-in (`AccountLogins`, as Settings › Agents does there), and its page, and
 * any code or address the page hands back, travel between that device and this client. No credential leaves the
 * device it's made on: the page signs the harness in there, as it would if the person sat at it.
 *
 * `mako:place-sign-in` on the device starts one, takes what was pasted, or cancels it; `mako:place-sign-in-wait`
 * waits a while for how it ended, and is asked again until it has: a call through the account is answered within a
 * minute, and a sign-in may take the person several. A desk relays both (`mako:device-sign-in`,
 * `mako:device-sign-in-wait`); the web app and the phone call the device itself.
 */

/** The longest one wait is held open on the device, well within a call through the account. */
export const PLACE_SIGN_IN_WAIT_MS = 20_000

export const PlaceSignInInputSchema = z.lazy(() => z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), harness: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal("code"), id: z.string().min(1).max(100), code: z.string().min(1).max(4_096) }).strict(),
  z.object({ action: z.literal("cancel"), id: z.string().min(1).max(100) }).strict(),
  /** Use one of the device's accounts of `harness` for its new Threads, from another device's Settings › Accounts: a switch is the person's press, there as here. */
  z.object({ action: z.literal("use"), harness: z.string().min(1).max(64), name: z.string().min(1).max(256) }).strict(),
]))
export type PlaceSignInInput = z.infer<typeof PlaceSignInInputSchema>

export const PlaceSignInWaitSchema = z.lazy(() => z.object({ id: z.string().min(1).max(100), waitMs: z.number().int().min(0).max(PLACE_SIGN_IN_WAIT_MS).optional() }).strict())
export type PlaceSignInWait = z.infer<typeof PlaceSignInWaitSchema>

/** A sign-in begun there: what the client shows of it. Never a token. */
export const PlaceSignInLoginSchema = z.lazy(() => z.object({
  id: z.string(),
  harness: z.string(),
  /** The harness's sign-in page, opened on the client that asked. */
  url: z.string().optional(),
  /** What the person can paste back: the code the page shows, or the address the browser ended on. */
  paste: z.enum(["code", "address"]).optional(),
  /** The page hands back only through what is pasted. */
  pasteOnly: z.literal(true).optional(),
}))
export type PlaceSignInLogin = z.infer<typeof PlaceSignInLoginSchema>

/** How a sign-in there ended: signed in (the harness runs on it there from now), cancelled, or failed with why. */
export const PlaceSignInEndSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("signed-in"), email: z.string().optional() }),
  z.object({ kind: z.literal("cancelled") }),
  z.object({ kind: z.literal("failed"), why: z.string() }),
]))
export type PlaceSignInEnd = z.infer<typeof PlaceSignInEndSchema>

/** A wait's answer: the end, or still waiting on the person. */
export const PlaceSignInWaitedSchema = z.lazy(() => z.union([PlaceSignInEndSchema, z.object({ kind: z.literal("waiting") })]))
export type PlaceSignInWaited = z.infer<typeof PlaceSignInWaitedSchema>

/** `start`'s answer: the sign-in under way; `code` and `cancel` answer null. */
export const PlaceSignInStartedSchema = z.lazy(() => z.object({ login: PlaceSignInLoginSchema }))
export type PlaceSignInStarted = z.infer<typeof PlaceSignInStartedSchema>

/**
 * Waits for a sign-in there to end, asking again after each answer that it hasn't and after a call that didn't come
 * back (a dropped link says nothing of the sign-in, which goes on there), until it ends or `stopped` says the client
 * let go of it. Three calls failing in a row end it as failed, with the last one's words.
 */
export async function followPlaceSignIn(wait: () => Promise<PlaceSignInWaited>, stopped: () => boolean, pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<PlaceSignInEnd | undefined> {
  let failures = 0
  while (!stopped()) {
    try {
      const waited = await wait()
      failures = 0
      if (waited.kind !== "waiting") return waited
    } catch (error) {
      failures += 1
      if (failures >= 3) return { kind: "failed", why: error instanceof Error ? error.message : String(error) }
      await pause(1_000 * failures)
    }
  }
  return undefined
}
