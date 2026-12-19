import { z } from "zod"
import type { DeviceCapability, KeyPosture, ProtectionMode } from "@mako/protocol/device-trust"

/**
 * Device grants as Settings › Devices reads and changes them (`control/device-trust.ts`): this device's key and
 * protection, the person's devices' grants with their expiry, what waits for the person here, and pairing.
 */

/** A grant as Settings lists it, under its device. */
export type DeviceGrantView = {
  id: string
  device: string
  scope: "thread" | "apex"
  label: string
  caps: DeviceCapability[]
  at: number
  expires: number
  /** Revoked, by a key on the list; the device it names refuses it once it hears. */
  revoked: boolean
  /** This device's own, so it alone renews it. */
  mine: boolean
}

/** A call from elsewhere waiting for the person here: the prompt Settings shows when no native one could. */
export type DeviceGrantAskView = {
  id: string
  label: string
  from: "cloud" | "device"
  place: string
  needs: string
  apex?: string
  verified: boolean
  at: number
  /**
   * One call of a Thread below full access, asked of the person as it is (`DeviceTrustHost.approve`): what it runs,
   * secrets masked, where, and the agent's reason. Absent for a Thread's first use under `enforce`, which asks for a grant.
   */
  call?: DeviceCallAskView
}

/** The call a per-call ask shows: its action, what it runs or touches (secrets masked), its folder and the agent's reason. */
export type DeviceCallAskView = { action: string; what: string; cwd?: string; reason: string }

/**
 * The person's answers: a grant for this Thread or its Apex, or no. A per-call ask also takes this one call (`once`) and
 * every call from Threads elsewhere from now on (`always`, the device's `actAlways`).
 */
export const DEVICE_ASK_ANSWERS = ["once", "thread", "apex", "always", "deny"] as const
export type DeviceAskAnswer = (typeof DEVICE_ASK_ANSWERS)[number]

/** A pairing as this device sees it. */
export type DevicePairingView =
  /** This device asked to join: waiting for a trusted device, or showing the code to type there. */
  | { id: string; role: "joining"; code?: string; by?: string; expires: number }
  /** Another device asked to join: answer it, then type the code it shows. */
  | { id: string; role: "trusted"; name: string; answered: boolean; ready: boolean; tries: number; expires: number }

export type DeviceTrustView = {
  /** Signed in to an account that keeps device trust; otherwise nothing below means anything. */
  available: boolean
  mode: ProtectionMode
  /**
   * This device's key: how it's held, and whether the person's list has it. `quantum` is how its ML-DSA-65 half is
   * held when it has one, which can differ: a Mac before macOS 26 keeps its P-256 half in the enclave and this in the
   * keychain.
   */
  key?: { id: string; posture: KeyPosture; quantum?: KeyPosture; listed: boolean }
  /** Why this device can't read the list it pinned, when it can't: kept to the side, never acted on. */
  listProblem?: string
  /**
   * `standing`, for another device on the list: since when its Threads get this device's usual capabilities without
   * asking for each Thread (`paired` at its pairing, `migrated` for a device already paired), or null when the person
   * made this device ask for each of its Threads again.
   */
  devices: Array<{ id: string; name: string; listed: boolean; posture?: KeyPosture; quantum?: KeyPosture; you: boolean; grants: DeviceGrantView[]; standing?: { since: number; how: "paired" | "migrated" } | null }>
  asks: DeviceGrantAskView[]
  /** Threads and Apexes refused here for now: said no to, or their grant revoked. Allowing one again lets it ask. */
  refused: Array<{ key: string; label: string; why: "denied" | "revoked"; until: number }>
  /** A Thread elsewhere below full access acts here without asking each call: the person's Always. */
  actAlways: boolean
  /** Threads and Apexes below full access whose calls act here without asking each, for now. Asking again ends one. */
  allowed: Array<{ key: string; label: string; until: number }>
  pairings: DevicePairingView[]
}

/** What Settings › Devices changes: each the person's own, from this device's windows alone. */
export const DeviceTrustActSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mode"), mode: z.enum(["off", "observe", "enforce"]) }).strict(),
  z.object({ kind: z.literal("answer"), ask: z.string().min(1).max(200), answer: z.enum(DEVICE_ASK_ANSWERS) }).strict(),
  z.object({ kind: z.literal("revoke"), grant: z.uuid() }).strict(),
  z.object({ kind: z.literal("renew"), grant: z.uuid() }).strict(),
  z.object({ kind: z.literal("pair-start") }).strict(),
  z.object({ kind: z.literal("pair-answer"), pairing: z.uuid() }).strict(),
  z.object({ kind: z.literal("pair-confirm"), pairing: z.uuid(), code: z.string().regex(/^\d{6}$/) }).strict(),
  z.object({ kind: z.literal("pair-cancel"), pairing: z.uuid() }).strict(),
  z.object({ kind: z.literal("remove-key"), device: z.string().min(1).max(200) }).strict(),
  z.object({ kind: z.literal("allow-again"), key: z.string().min(1).max(400) }).strict(),
  /** Calls from elsewhere below full access act without asking each (the card's Always), or ask again. */
  z.object({ kind: z.literal("act-always"), on: z.boolean() }).strict(),
  /** A Thread or Apex allowed below full access asks before each call again. */
  z.object({ kind: z.literal("ask-again"), key: z.string().min(1).max(400) }).strict(),
  /** A paired device's Threads get this device's usual capabilities without asking for each Thread, or ask again. */
  z.object({ kind: z.literal("paired"), device: z.string().min(1).max(200), on: z.boolean() }).strict(),
  z.object({ kind: z.literal("refresh") }).strict(),
]))
export type DeviceTrustAct = z.infer<typeof DeviceTrustActSchema>

/** An act's answer: the view after it, and what didn't go, in a sentence. */
export type DeviceTrustActed = { view: DeviceTrustView; error?: string }
