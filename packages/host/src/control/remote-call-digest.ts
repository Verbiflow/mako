import { callDigest } from "@mako/protocol/device-trust"
import type { AccessTier } from "../contracts/access.js"
import type { JsonObject } from "../contracts/json.js"

/**
 * What a call's digest covers: who calls (without what it carries to be checked) and the command, as both ends read
 * them. Apart from `remote-control.ts`, which a host loads with browser and computer use, so a start that signs or
 * checks no call from another device reads none of that.
 */
export function remoteCallDigest(caller: { thread: string; label: string; tier: AccessTier }, command: JsonObject): Promise<string> {
  return callDigest({ caller: { thread: caller.thread, label: caller.label, tier: caller.tier }, command })
}
