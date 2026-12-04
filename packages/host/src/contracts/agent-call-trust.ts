import { callDigest, type DeviceCallAuth } from "@mako/protocol/device-trust"
import type { Json } from "@mako/protocol"
import { z } from "zod"

/*
 * An Apex on one of the person's devices placing and driving Fins on another (`agent-places.ts`) acts on that device as
 * any Thread elsewhere does, so it's held to the grant that device gave (`@mako/protocol/device-trust`): the calling
 * device signs each call (its runner, under the grant the target gave the Apex), and the target checks it before its
 * engine hears it, under its person's protection mode. A notice (a Fin reporting to its Apex) and a look at a place's
 * room act on nothing, and go as they did.
 */

/** The host calls between devices that act on the device they reach. */
export const GRANTED_AGENT_CHANNELS: ReadonlySet<string> = new Set([
  "mako:agents-place", "mako:agents-cancel", "mako:agents-list", "mako:agents-read", "mako:agents-send", "mako:agents-answer", "mako:agents-stop", "mako:agents-move",
])

/** What a grant is checked by in an agents call: its first argument carries `auth`; the Apex is the caller or the parent. */
export type AgentCallParts = { thread: string; auth?: DeviceCallAuth; head: { readonly [key: string]: Json }; bare: Json[] }

const AuthJson = z.json()
/** An Apex's call on its Fin: the caller names the Apex's Thread. */
const ApexThreadSchema = z.looseObject({ kind: z.literal("apex"), thread: z.string().min(1) })
/** A placement or its cancel: the parent names it. */
const ParentThreadSchema = z.looseObject({ parent: z.looseObject({ thread: z.string().min(1) }) })

/** The call's arguments again, its first carrying `auth`. */
export function withAuth(parts: AgentCallParts, auth: DeviceCallAuth): Json[] {
  return [{ ...parts.head, auth: AuthJson.parse(auth) }, ...parts.bare.slice(1)]
}

function objectOf(value: Json | undefined): { readonly [key: string]: Json } | undefined {
  return value !== null && value !== undefined && !Array.isArray(value) && value instanceof Object ? value : undefined
}

/** The Apex's Thread a call stands for, what it carries to be checked, and its arguments without that. */
export function agentCallParts(args: readonly Json[], auth?: (value: Json | undefined) => DeviceCallAuth | undefined): AgentCallParts | undefined {
  const first = objectOf(args[0])
  if (!first) return undefined
  const thread = ApexThreadSchema.safeParse(first).data?.thread ?? ParentThreadSchema.safeParse(first).data?.parent.thread
  if (thread === undefined) return undefined
  const { auth: carried, ...rest } = first
  const read = auth?.(carried)
  return { thread, ...(read && { auth: read }), head: rest, bare: [rest, ...args.slice(1)] }
}

/** A call's digest as both devices read it: its channel and its arguments without what's carried to check it. */
export function agentCallDigest(channel: string, bare: readonly Json[]): Promise<string> {
  return callDigest({ channel, args: [...bare] })
}
