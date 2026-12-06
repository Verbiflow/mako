import { z } from "zod"

/**
 * How a device says it can be woken (`docs/device-wake.md`), as the account lists it with the device: the schemas
 * alone, which every client's list parses, apart from what plans and sends a wake (`./wake.ts`).
 */

/** A hardware address, lowercase, colon-separated. */
export const MacAddressSchema = z.string().regex(/^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/)

/** What a link is: a Mac asleep on Wi-Fi wakes only with a Sleep Proxy on its network; on Ethernet it wakes directly. */
export const WakeMediumSchema = z.enum(["ethernet", "wifi", "other"]).catch("other")

/** One network link of a device, as it says it while awake. */
export const WakeLinkSchema = z.lazy(() => z.object({
  mac: MacAddressSchema,
  medium: WakeMediumSchema,
  /**
   * Which network it's on, as an opaque name: a digest of its subnet and its router's hardware address, so two homes
   * that both use 192.168.1.0/24 are told apart, and the account keeps no address of either.
   */
  lan: z.string().regex(/^[0-9a-f]{16}$/),
  /** Whether a Bonjour Sleep Proxy (an Apple TV, a HomePod) answered on that network when it looked; absent where it didn't look. */
  proxy: z.boolean().optional(),
}))
export type WakeLink = z.infer<typeof WakeLinkSchema>

/**
 * How a device can be woken, as it last said while awake. `wakes`: whether it's set to wake for a magic packet now
 * (a Mac's "Wake for network access", on the power it was on), `unknown` where it can't read that. `setup`: it can
 * turn waking on itself, from its own Settings, once the person allows it there.
 */
export const WakeFactsSchema = z.lazy(() => z.object({
  links: z.array(WakeLinkSchema).max(8),
  wakes: z.enum(["on", "off", "unknown"]).catch("unknown"),
  setup: z.boolean().optional(),
  at: z.number().int().nonnegative(),
}))
export type WakeFacts = z.infer<typeof WakeFactsSchema>
