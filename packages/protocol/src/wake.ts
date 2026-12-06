import { z } from "zod"
import { MacAddressSchema, WakeMediumSchema, type WakeFacts, type WakeLink } from "./wake-facts.js"

/**
 * Waking one of the account's devices from another (`docs/device-wake.md`).
 *
 * A sleeping computer answers nothing on the network: no gateway link, no direct route, no tailnet. What can still
 * reach it is a Wake-on-LAN magic packet, sent on its own local network by something awake there. So a device says,
 * while it's awake, how it could be woken (`WakeFacts`: its network links' hardware addresses, which network each is
 * on, and whether it's set to wake for one), and the account lists that with the device. A client that wants it awake
 * picks another of the account's devices that's awake on one of the same networks (`wakePlan`), and asks that one to
 * send the packet (`WAKE_SEND_CALL`); the device answers the account again once it's up.
 *
 * Nothing here is a platform's: a device that can say its facts can be woken, one that can't (a browser, a cloud
 * machine, an older build) has none and never offers Wake. Browser-safe: no Node imports.
 */

/** Where a magic packet goes: the discard port, and echo, which some network cards listen on instead. */
export const WAKE_PORTS = [9, 7] as const

/** How long a woken device has to answer the account before a client says why it probably didn't wake. */
export const WAKE_ANSWER_MS = 30_000

/** How long a device a client woke holds off idle sleep after it answers, so the person's next message finds it up. */
export const WAKE_HOLD_MS = 10 * 60_000

/** The host call a device answers by sending the packet itself, from its own network links (`WakeSendAnswer`). */
export const WAKE_SEND_CALL = "mako:wake-send"

/** The host call a woken device answers by staying up for `WAKE_HOLD_MS`, its display on (`mako:wake-hold`). */
export const WAKE_HOLD_CALL = "mako:wake-hold"

export { MacAddressSchema, WakeFactsSchema, WakeLinkSchema, WakeMediumSchema, type WakeFacts, type WakeLink } from "./wake-facts.js"

/** What a device that sent the packet answers: the links it sent it to, on the networks they share. */
export const WakeSendAnswerSchema = z.lazy(() => z.object({ sent: z.array(z.object({ mac: MacAddressSchema, medium: WakeMediumSchema })).min(1) }))
export type WakeSendAnswer = z.infer<typeof WakeSendAnswerSchema>

/**
 * What a wake that waited for its device says (`mako:wake-device`): it answered the account, or it didn't within
 * `WAKE_ANSWER_MS`, with why it probably didn't wake and the one fix (`wakeTrouble`). `by` names the device that sent it.
 */
export type WakeWaited = { answered: true; by: string } | { answered: false; by: string; why: string; fix: string }

/**
 * The magic packet: six bytes of 0xff, then the target's hardware address sixteen times, 102 bytes. A network card
 * set to wake looks for that pattern anywhere in a frame, whatever the protocol around it.
 */
export function magicPacket(mac: string): Uint8Array {
  const parsed = MacAddressSchema.safeParse(mac.toLowerCase())
  if (!parsed.success) throw new Error(`Not a hardware address: ${mac}`)
  const address = parsed.data.split(":").map((part) => Number.parseInt(part, 16))
  const packet = new Uint8Array(6 + 16 * 6).fill(0xff, 0, 6)
  for (let copy = 0; copy < 16; copy++) packet.set(address, 6 + copy * 6)
  return packet
}

/** The account's devices as a plan reads them: each one's facts where it said them, and whether it's there now. */
export interface WakeDevice {
  id: string
  name: string
  wake?: WakeFacts | null | undefined
  online: boolean
}

/**
 * Whether a device can be woken now, and by whom.
 *
 * - `ready`: `peer` is awake on one of its networks and will send the packet to `links`, its links there.
 * - `unable`: nothing here can wake it: `no-facts` (it never said how: a browser, a cloud machine, an older build),
 *   `off` (it's set not to wake for network access), `no-peer` (none of the account's other devices is awake on its
 *   network), `wifi` (it's only on Wi-Fi there, and its network had no Sleep Proxy when it looked).
 *
 * A peer on Ethernet links is preferred; then the device the person used most recently, as the list orders them.
 */
export type WakePlan = { kind: "ready"; peer: WakeDevice; links: WakeLink[] } | { kind: "unable"; why: "no-facts" | "off" | "no-peer" | "wifi" }

export function wakePlan(target: WakeDevice, devices: readonly WakeDevice[]): WakePlan {
  const facts = target.wake
  if (!facts || facts.links.length === 0) return { kind: "unable", why: "no-facts" }
  if (facts.wakes === "off") return { kind: "unable", why: "off" }
  const peers = devices.flatMap((device) => {
    if (device.id === target.id || !device.online || !device.wake) return []
    const lans = new Set(device.wake.links.map((link) => link.lan))
    const links = facts.links.filter((link) => lans.has(link.lan))
    return links.length > 0 ? [{ peer: device, links }] : []
  })
  if (peers.length === 0) return { kind: "unable", why: "no-peer" }
  const wakeable = peers.flatMap(({ peer, links }) => {
    const usable = links.filter((link) => link.medium !== "wifi" || link.proxy !== false)
    return usable.length > 0 ? [{ peer, links: usable }] : []
  })
  if (wakeable.length === 0) return { kind: "unable", why: "wifi" }
  const wired = wakeable.find(({ links }) => links.some((link) => link.medium === "ethernet"))
  const chosen = wired ?? wakeable[0]!
  return { kind: "ready", peer: chosen.peer, links: chosen.links }
}

/**
 * Why a wake that was sent probably didn't take, once `WAKE_ANSWER_MS` passed without the device, and the one thing
 * that fixes it, done on that device next time it's awake: its waking turned on, or something on its network that
 * answers for it while it sleeps.
 */
export interface WakeTrouble {
  why: string
  fix: string
  /** The fix is Mako's own setup on that device (Settings there turns waking on). */
  setup: boolean
}

export function wakeTrouble(name: string, facts: WakeFacts | null | undefined, links: readonly WakeLink[]): WakeTrouble {
  const setup = facts?.setup === true
  if (facts?.wakes !== "on") {
    return {
      why: `${name} didn't wake. It may not be set to wake for network access.`,
      fix: setup ? `Next time ${name} is awake, turn on Wake from your other devices in Mako's Settings there.` : `Turn on wake-on-LAN on ${name}.`,
      setup,
    }
  }
  if (links.every((link) => link.medium === "wifi")) {
    return {
      why: `${name} didn't wake. Asleep on Wi-Fi, a Mac wakes only when an Apple TV or HomePod on its network answers for it.`,
      fix: `Keep an Apple TV or HomePod on ${name}'s network, or connect it by Ethernet.`,
      setup: false,
    }
  }
  return { why: `${name} didn't wake. It may be shut down, or a laptop asleep on battery with its lid closed.`, fix: `Press a key on ${name} or open its lid; Mako reconnects by itself.`, setup: false }
}
