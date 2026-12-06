import { callDigest, type CarriedAuth, type DeviceCallAuth } from "@mako/protocol/device-trust"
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

/**
 * What a grant is checked by in an agents call: its first argument carries `auth` (P-256), `hybrid` (with ML-DSA-65) or
 * both (`CarriedAuth`), the one checked chosen by what the device pins (`carriedAuth`); the Apex is the caller or the
 * parent.
 */
export type AgentCallParts = { thread: string; carried: CarriedAuth; head: { readonly [key: string]: Json }; bare: Json[] }

const AuthJson = z.json()
/** An Apex's call on its Fin: the caller names the Apex's Thread. */
const ApexThreadSchema = z.lazy(() => z.looseObject({ kind: z.literal("apex"), thread: z.string().min(1) }))
/** A placement or its cancel: the parent names it. */
const ParentThreadSchema = z.lazy(() => z.looseObject({ parent: z.looseObject({ thread: z.string().min(1) }) }))

/** The call's arguments again, its first carrying `auth`, `hybrid` or both. */
export function withAuth(parts: AgentCallParts, carried: CarriedAuth): Json[] {
  return [{ ...parts.head, ...(carried.auth && { auth: AuthJson.parse(carried.auth) }), ...(carried.hybrid && { hybrid: AuthJson.parse(carried.hybrid) }) }, ...parts.bare.slice(1)]
}

function objectOf(value: Json | undefined): { readonly [key: string]: Json } | undefined {
  return value !== null && value !== undefined && !Array.isArray(value) && value instanceof Object ? value : undefined
}

/** The Apex's Thread a call stands for, what it carries to be checked (each auth `auth` reads), and its arguments without either. */
export function agentCallParts(args: readonly Json[], auth?: (value: Json | undefined) => DeviceCallAuth | undefined): AgentCallParts | undefined {
  const first = objectOf(args[0])
  if (!first) return undefined
  const thread = ApexThreadSchema.safeParse(first).data?.thread ?? ParentThreadSchema.safeParse(first).data?.parent.thread
  if (thread === undefined) return undefined
  const { auth: legacy, hybrid, ...rest } = first
  const carried = carriedOf({ auth: legacy === undefined ? undefined : auth?.(legacy), hybrid: hybrid === undefined ? undefined : auth?.(hybrid) }, hybrid !== undefined)
  return { thread, carried, head: rest, bare: [rest, ...args.slice(1)] }
}

/**
 * Each auth a call carries, as read. A hybrid one sent that doesn't read leaves nothing to check, never the P-256 one
 * beside it: the call is refused as one carrying no auth.
 */
export function carriedOf(read: { auth?: DeviceCallAuth | undefined; hybrid?: DeviceCallAuth | undefined }, hybridSent: boolean): CarriedAuth {
  if (hybridSent && !read.hybrid) return {}
  return { ...(read.auth && { auth: read.auth }), ...(read.hybrid && { hybrid: read.hybrid }) }
}

/** A call's digest as both devices read it: its channel and its arguments without what's carried to check it. */
export function agentCallDigest(channel: string, bare: readonly Json[]): Promise<string> {
  return callDigest({ channel, args: [...bare] })
}
