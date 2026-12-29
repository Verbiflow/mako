import { SessionSettingsSchema, type SessionSettings } from "@mako/sessions/settings"
import type { AgentsStartInput, AgentsStartResult } from "../contracts/agent-tools.js"
import { z } from "zod"
import type { FinRequirement } from "../contracts/fin-requirements.js"
import { GateSchema, type Gate } from "./fin-requirements.js"
import { ACCESS_TIER_NAMES, type AccessTier } from "../contracts/access.js"
import { type AgentsPlaceInput, type CarriedFile, PlacedRulesSchema, type PlacedRules, type PlaceTarget, PlaceTargetSchema, type QueueReason, FinReroutedSchema, type FinRerouted } from "../contracts/agents.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import { FinTuningSourceSchema, type FinTuningWords, type FinTuningSource } from "../contracts/fin-tuning.js"
import { PlaceProjectSchema, type PlaceProject } from "../contracts/place-checkout.js"
import type { QueuedSpawn } from "../threads/index.js"
import { CommittedFinSourceSchema, type CommittedFinSource } from "../contracts/fin-source.js"
import { CloudFinStartSchema, type CloudFinStart } from "@mako/protocol/cloud-fins"
import { ContinueRepositorySchema } from "@mako/protocol/continues"

/**
 * A cloud start's own record, kept on its row before anything leaves: the start, what its machine clones, its source.
 * `at`: a project folder's, the folder its first repository has here, which its machine clones it at, the others
 * beside it (`CloudFinPlace.folder`); `folder`, where the account said the machine made it.
 */
export type CloudAway = { start: CloudFinStart; repository: { url: string; branch?: string }; source: CommittedFinSource; at?: string; folder?: string }

/** A spawn's model, decided as it's admitted: what it starts with, where that came from, and any choice passed over. */
export interface Tuned {
  settings?: SessionSettings
  /** Its model in words, from the catalog of the folder it was decided in, which may list models no other folder does. */
  words?: FinTuningWords
  source: FinTuningSource
  note?: string
  rerouted?: FinRerouted
  rule?: { n?: number; when: string }
}

/** An Apex resolved in the store: its Session, its Thread, and its conversation here. */
export interface Apex {
  session: string
  thread: string
  conversation?: string
  source?: CommittedFinSource
  sourceRoot?: string
  /** The person's message the turn that starts a Fin answers, kept with a start that waits (`saidFor`). */
  said?: string
  /**
   * It runs on another device and calls for the Fins it placed here (`ApexCaller`): its device, its conversation there,
   * its access as this device bounds it, and the person's message its turn answers.
   */
  away?: { device: string; conversation?: string; access: AccessTier; forwards?: string; epoch?: number; records?: true; relayed?: true; rules?: PlacedRules; shared?: string; files?: CarriedFile[]; lead?: LeadTuning }
}

/** An Apex's harness and model where it runs, as its placed start says them (`AgentsPlaceInput.lead`). */
export type LeadTuning = NonNullable<AgentsPlaceInput["lead"]>

/** What a spawn waiting for room keeps, so the host that drains it starts what was asked. */
export interface QueuedStart {
  /** Its Apex, under the key queued spawns were stored with. */
  lead: Apex
  input: AgentsStartInput
  tier: AccessTier
  harness: string
  /** Absent from a build before models were decided at admission: decided at its start. */
  tuned?: Tuned
  /** Its place was full as it was asked for. Absent: it waits only on `after`, or on its device's answer. */
  why?: Extract<QueueReason, "place-full">
  /** The Apex's Fins it starts after, each once it has finished: a Fin by its Thread, or a spawn queued too by its op. */
  after?: AfterRef[]
  /** Why it couldn't start once released: it stays, saying so, until its Apex has heard (`tellHeld`). */
  refused?: string
  /** The request named to tell its Apex why it can't start, kept here since a notice has no report row (`heldIn`). */
  wake?: string
  /**
   * It starts in another place: where its start is sent, and the Git remote its checkout there is of. `sent` once its
   * start left for that place, written before the call: from then, whether a Fin runs there is that place's to say.
   * `stop` once its Apex stopped it with that unsaid, kept until that place answers (`cancelAway`). `owner`: the account
   * its start said it was placed for (`AgentsPlaceInput.owner`), which its edge keeps (`Placed.owner`).
   */
  away?: { target: PlaceTarget; remote?: string; project?: PlaceProject; sent?: number; stop?: { at: number; why: string }; cloud?: CloudAway; owner?: string }
}

export interface AfterRef {
  /** A gate has no plain child or op. Older hosts treat it as unavailable, never as ordinary after. */
  gate?: Gate
  name: string
  child?: string
  op?: string
}

/** Whose a queued start is: the Apex that asked, by Session, Thread and conversation. */
const QueuedByApexSchema = z.lazy(() => z.object({
  session: z.string(),
  thread: z.string(),
  conversation: z.string().optional(),
  source: CommittedFinSourceSchema.optional(),
  sourceRoot: z.string().optional(),
  said: z.string().optional(),
  away: z.object({ device: z.string(), conversation: z.string().optional(), access: z.enum(ACCESS_TIER_NAMES), forwards: z.string().optional(), records: z.literal(true).optional(), rules: PlacedRulesSchema.optional(), shared: z.string().optional(), files: z.array(z.object({ name: z.string(), mimeType: z.string(), size: z.number(), data: z.string() })).optional() }).optional(),
}))

const QueuedStartSchema = z.object({
  lead: QueuedByApexSchema,
  // Already admitted by its writer. Keep reading older records with fields this build no longer takes.
  input: hostCallSchema("mako:agents-start").def.items[1].strip(),
  tier: z.enum(ACCESS_TIER_NAMES),
  harness: z.string(),
  tuned: z.object({
    settings: SessionSettingsSchema.optional(),
    source: FinTuningSourceSchema,
    note: z.string().optional(),
    rerouted: FinReroutedSchema.optional(),
    rule: z.object({ n: z.number().optional(), when: z.string() }).optional(),
  }).optional(),
  // Hosts until 2026-12-21 also held a start for its tree's running count, which nothing counts any more: it waits for its place.
  why: z.enum(["tree-running", "place-full"]).transform(() => "place-full" as const).optional(),
  after: z.array(z.object({ name: z.string(), gate: GateSchema.optional(), child: z.string().optional(), op: z.string().optional() })).optional(),
  refused: z.string().optional(),
  wake: z.string().optional(),
  away: z.object({ target: PlaceTargetSchema, remote: z.string().optional(), project: PlaceProjectSchema.optional(), sent: z.number().optional(), owner: z.string().min(1).max(512).optional(), stop: z.object({ at: z.number(), why: z.string() }).optional(), cloud: z.object({ start: CloudFinStartSchema, repository: ContinueRepositorySchema, source: CommittedFinSourceSchema, at: z.string().optional(), folder: z.string().optional() }).optional() }).optional(),
}) satisfies z.ZodType<QueuedStart>

/** What a queued start's record still says when it no longer parses whole (an older Mako's): whose it is, and its name. */
const QueuedLeadSchema = z.lazy(() => z.object({
  lead: QueuedByApexSchema,
  input: z.object({ name: z.string().optional(), title: z.string().optional() }).optional().catch(undefined),
  harness: z.string().optional().catch(undefined),
  wake: z.string().optional().catch(undefined),
}))

/** Where a Fin runs, as its limit counts it: `here` (this device), `device:<name>` or `cloud`. */
export const HERE = "here"

export const placeOf = (place: string | undefined) => place ?? HERE

/**
 * A start under way (`Agents.starts`): one per Apex and client key, from its call's first step until it settles.
 * `name` is reserved once it launches, `launching` holds its place and its tree's, and `cancelled` is its stop.
 */
export interface StartRecord {
  op: string
  thread: string
  /** The name it was asked for, which a stop by name finds it by before it has one of its own. */
  asked?: string
  name?: string
  /** What it said it would edit, and the branch it asked for: another start's overlap reads them before its edge is written. */
  touches?: readonly string[]
  branch?: string
  launching?: { where: string; tree: string }
  requires?: FinRequirement[]
  /** Where else it could have gone, as the facts read when no place was named and here had none (`placeByFacts`). */
  facts?: string
  cancelled: boolean
  answer: Promise<AgentsStartResult>
}

export function startRecord(op: string, thread: string, name?: string): StartRecord {
  return { op, thread, ...(name && { asked: name }), cancelled: false, answer: Promise.resolve({ refused: "unavailable", why: "" }) }
}

// The scheduler, roster and pull watch inspect the same queue many times per commit. The store
// replaces its row objects on a write, so only decoding is shared. Evidence is always checked live.
const decodedStarts = new WeakMap<QueuedSpawn, QueuedStart>()

export function parseQueued(spawn: QueuedSpawn | undefined): QueuedStart | undefined {
  if (!spawn) return undefined
  const held = decodedStarts.get(spawn)
  if (held) return held
  try {
    const parsed = QueuedStartSchema.parse(JSON.parse(spawn.record))
    if (parsed.input.requires && !parsed.after?.some(ref => ref.gate)) return undefined
    decodedStarts.set(spawn, parsed)
    return parsed
  } catch {
    return undefined
  }
}

export function queuedLead(record: string): z.infer<typeof QueuedLeadSchema> | undefined {
  try {
    return QueuedLeadSchema.parse(JSON.parse(record))
  } catch {
    return undefined
  }
}
