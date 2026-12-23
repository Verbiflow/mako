import { z } from "zod"
import { CarriedAuthSchema } from "@mako/protocol/device-trust"
import { ControlVideoBoxSchema } from "./control-video.js"

/**
 * A live view of another of the person's devices: its screen, or one window, as video the device encodes where its
 * pixels are, with the viewer's pointer and keys sent back as that device's own input. The video is a device's own
 * media stream (`RuntimeMediaWatchRequest`) on its direct listener; the input is ordinary calls
 * (`mako:screen-input`) naming the watch they belong to. `docs/screen-view.md` says why it's built this way.
 */

/** What is shown: a display (the primary one without an index), or one window by its id there. */
export const ScreenViewSourceSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("display"), index: z.number().int().min(0).max(15).optional() }).strict(),
  z.object({ kind: z.literal("window"), windowId: z.number().int().positive() }).strict(),
]))
export type ScreenViewSource = z.infer<typeof ScreenViewSourceSchema>

/** A public key of mako-screen's (X25519, hex) and where its end may be reached ("host:port", IPv6 in brackets). */
const NativeEndSchema = {
  key: z.string().regex(/^[0-9a-f]{64}$/),
  candidates: z.array(z.string().min(3).max(64)).min(1).max(8),
}

/**
 * A viewer that can take the screen straight over UDP (`docs/screen-native.md`): its key and addresses. The device
 * answers with its own (`ScreenViewNativeAnswer`) and sends nothing else on the stream, which then only says how long
 * the view lasts. A device without mako-screen ignores it and streams as before.
 */
export const ScreenViewNativeOfferSchema = z.lazy(() => z.object(NativeEndSchema).strict())
export type ScreenViewNativeOffer = z.infer<typeof ScreenViewNativeOfferSchema>

/** The device's answer to a native offer: the stream's first and only packet, JSON. */
export const ScreenViewNativeAnswerSchema = z.lazy(() => z.object({ kind: z.literal("screen-native"), ...NativeEndSchema }).strict())
export type ScreenViewNativeAnswer = z.infer<typeof ScreenViewNativeAnswerSchema>

/**
 * A viewer's watch. `session` names it for its input calls, a random id the viewer makes; `proof` is the viewing
 * desktop's signed request (`CarriedAuth`), checked as a change to the device's settings is: only one of the person's
 * paired desktops may see the screen and drive it. Sent again on the same stream, only `box` changes, without a proof.
 */
export const ScreenViewWatchSchema = z.lazy(() => z.object({
  kind: z.literal("screen-view"),
  session: z.string().uuid(),
  source: ScreenViewSourceSchema,
  box: ControlVideoBoxSchema.optional(),
  native: ScreenViewNativeOfferSchema.optional(),
  proof: CarriedAuthSchema.nullable(),
}).strict())
export type ScreenViewWatch = z.infer<typeof ScreenViewWatchSchema>

/** The action a screen view's proof is signed for, and the pseudo-Thread it names, as device settings name theirs. */
export const SCREEN_VIEW_ACTION = "mako:screen-view"
export const SCREEN_VIEW_THREAD = "screen-view"

/**
 * The proof's digest covers the session and what it shows, so a proof for one watch opens no other, and a native
 * offer's key and addresses, so no one between the two can put their own in.
 */
export function screenViewDigestParts(watch: Pick<ScreenViewWatch, "session" | "source" | "native">): string[] {
  return [watch.session, JSON.stringify(watch.source), ...(watch.native ? [watch.native.key, JSON.stringify(watch.native.candidates)] : [])]
}

/** A wheel's or a relative move's amount, in the event's own units. */
const Delta = z.number().int().min(-32768).max(32767)
/** A pointer position across the picture, 0 to 1 from its left or top edge. */
const Fraction = z.number().min(0).max(1)

/**
 * One input event, as the viewer saw it: positions across the picture it draws, buttons as the browser numbers them
 * (0 left, 1 middle, 2 right, 3 back, 4 forward), keys by their physical position (`KeyboardEvent.code`), and text
 * typed that no key position gives (an input method's).
 */
export const ScreenInputEventSchema = z.lazy(() => z.discriminatedUnion("t", [
  z.object({ t: z.literal("move"), x: Fraction, y: Fraction }).strict(),
  z.object({ t: z.literal("nudge"), dx: Delta, dy: Delta }).strict(),
  z.object({ t: z.literal("down"), b: z.number().int().min(0).max(4) }).strict(),
  z.object({ t: z.literal("up"), b: z.number().int().min(0).max(4) }).strict(),
  z.object({ t: z.literal("wheel"), dx: Delta, dy: Delta }).strict(),
  z.object({ t: z.literal("key"), code: z.string().min(1).max(40), down: z.boolean() }).strict(),
  z.object({ t: z.literal("text"), text: z.string().min(1).max(256) }).strict(),
]))
export type ScreenInputEvent = z.infer<typeof ScreenInputEventSchema>

/** The most events one input call carries: a frame's worth of moves, keys and wheel at any sane rate. */
export const SCREEN_INPUT_BATCH = 256
export const ScreenInputBatchSchema = z.lazy(() => z.array(ScreenInputEventSchema).min(1).max(SCREEN_INPUT_BATCH))
