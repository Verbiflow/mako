import { z } from "zod"
import { ApiRunBoundSchema } from "@mako/protocol/device-runs"
import { DEVICE_MCP_HEADER, DEVICE_OPERATIONS_HEADER, type DeviceReceipt } from "@mako/protocol/device-control"
import { heavy } from "../base/heavy-packages.js"
import { KeptSaveSchema, type MachineRestoreStep, type MachineSave } from "@mako/protocol/saves"
import { SessionSettingsSchema } from "@mako/sessions/settings"
import { isJsonObject } from "../base/json-values.js"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { childAccess, ThreadParentSchema } from "../contracts/agents.js"
import { HandoffSchema, MoveIdSchema, type Handoff } from "../contracts/thread-execution.js"
import type { Actor } from "../contracts/thread-identity.js"
import { namedUuid } from "./cloud-moves.js"
import { checkedFinSource } from "./fin-source.js"
import type { MachineSaveLink, SavedFin } from "./machine-saves.js"
import { applyArrivalCheckout, openArrivedSessions, type MoveArrivalDeps, type MoveArrivalInput } from "./move-arrival.js"

/**
 * A machine made for a Thread whose machine was lost, or replaced on purpose, picking the Thread up where its last
 * save left it, before its runtime speaks: the checkout onto its clone, each session's records into its harness's
 * store, the Thread into its store under the same IDs, each conversation opened as the same native session, and each
 * turn the save says was running continued with Mako's continuation, its reason `machine-lost`. Only then does its
 * runtime connect, so the first message waiting for it finds the conversation as it was.
 *
 * It restores a save of an earlier generation only, once: the restore is an arrival under an ID named by the machine
 * and both generations, whose mark in the clone's Git folder makes a repeat (this host restarting) change nothing.
 * A machine with nothing saved before it, a new Thread's first, finds nothing to do.
 */

export type MachineRestoreDeps = {
  arrival: MoveArrivalDeps
  restoreFin?(fin: SavedFin): void
  reconcile?(conversation: string, operations: DeviceReceipt[]): Promise<DeviceReceipt[]>
  continueTurn(conversationId: string, input: { requestId: string; reason: "machine-lost"; continues: string; operations?: DeviceReceipt[]; actor: Actor }): void
}

export type Restored = { from: number; ms: number; conversations: number; continued: number; checkout: "applied" | "staged" | "copy" | "arrived" | "none" }

/** The save the Thread's object keeps, and the generation that took it. */
async function readSave(link: MachineSaveLink): Promise<{ save: MachineSave; generation: number } | undefined> {
  const { fetch: fetchWith } = await heavy.undici.load("a Thread handoff or checkpoint")
  const response = await fetchWith(link.save.url, { headers: { authorization: link.save.authorization, [DEVICE_OPERATIONS_HEADER]: "1", [DEVICE_MCP_HEADER]: "1" }, signal: AbortSignal.timeout(30_000) })
  if (response.status === 404) return undefined
  if (!response.ok) throw new Error(`the Thread's save couldn't be read: the cloud answered ${response.status}`)
  const kept = KeptSaveSchema.parse(await response.json())
  return kept.save && kept.generation !== undefined ? { save: kept.save, generation: kept.generation } : undefined
}

const SavedFinSchema = z.lazy(() => z.object({ edge: ThreadParentSchema, bound: ApiRunBoundSchema.optional() }).strict())

/** The machine's own handoff names the child. The start operation names its original conversation. */
function savedFin(raw: MachineSave["handoff"], handoff: Handoff | undefined, machine: string): SavedFin | undefined {
  if (!isJsonObject(raw) || !("fin" in raw)) return undefined
  const fin = SavedFinSchema.safeParse(raw.fin).data
  const edge = fin?.edge
  if (!edge?.remote || edge.remote.source || edge.placed || edge.run || edge.origin !== "started" ||
      !handoff || handoff.target.kind !== "cloud" || edge.child !== handoff.thread.id || edge.parent === edge.child ||
      handoff.move !== namedUuid(`mako save\0${machine}\0${edge.child}`) ||
      edge.startedBy.kind !== "agent" || edge.startedBy.session !== edge.parentSession ||
      !childAccess(edge.remote.access, edge.asked.access) || !edge.op.startsWith(`start:${edge.parentSession}:`) ||
      !handoff.sessions.some((session) => session.journals.includes(namedUuid(edge.op))))
    throw new Error("The saved Fin does not match the Thread and start being restored.")
  if (edge.source) checkedFinSource(edge.source)
  return fin
}

/**
 * A step of the restore, its failure named by the step: a machine that gives up says this to its Thread's object, and
 * the words are all Mako's operators read of why (the machine's own log stays on it).
 */
async function during<Value>(step: MachineRestoreStep, work: () => Value | Promise<Value>): Promise<Value> {
  try {
    return await work()
  } catch (error) {
    throw new RestoreStepError(step, `${STEP_WORDS[step]}: ${errorMessage({ error })}`, { cause: error })
  }
}

const STEP_WORDS = {
  save: "reading the save",
  fin: "reading the saved Fin",
  checkout: "laying down its checkout",
  sessions: "opening its sessions",
  continue: "continuing its cut turn",
} as const satisfies Record<MachineRestoreStep, string>

/** A restore's failure with the step it failed in (`MachineRestoreFailure.step`), which the machine's runtime says. */
export class RestoreStepError extends Error {
  readonly step: MachineRestoreStep
  constructor(step: MachineRestoreStep, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "RestoreStepError"
    this.step = step
  }
}

/** Restores the Thread's save onto this machine, generation `generation` of `machine`, if an earlier one took it. */
export async function restoreSave(deps: MachineRestoreDeps, link: MachineSaveLink, machine: string, generation: number): Promise<Restored | undefined> {
  const began = performance.now()
  const kept = await during("save", () => readSave(link))
  if (!kept || kept.generation >= generation) return undefined
  const { save } = kept
  const move = MoveIdSchema.parse(namedUuid(`mako restore\0${machine}\0${kept.generation}\0${generation}`))
  const sessions: MoveArrivalInput["sessions"] = save.conversations.map((conversation) => {
    const tuning = conversation.tuning === undefined ? undefined : SessionSettingsSchema.safeParse(conversation.tuning)
    if (tuning && !tuning.success) hostWarn("machine", "a saved conversation's settings don't read here; it opens with its harness's own", { conversation: conversation.conversationId, harness: conversation.harness })
    const open: NonNullable<MoveArrivalInput["sessions"][number]["open"]> = { conversationId: conversation.conversationId }
    if (conversation.modeId) open.modeId = conversation.modeId
    if (tuning?.success) open.tuning = tuning.data
    return { harness: conversation.harness, nativeId: conversation.nativeId, open }
  })
  const handoff = save.handoff === undefined ? undefined : HandoffSchema.safeParse(save.handoff)
  const fin = await during("fin", () => savedFin(save.handoff, handoff?.data, machine))
  if (handoff && !handoff.success) hostWarn("machine", "a save's Thread doesn't read here; its conversations open under new IDs", { from: kept.generation })
  const records = deps.arrival.records()
  if (!records) throw new Error("This host isn't linked to its Thread's records, so it can't restore its save.")
  const workspace = deps.arrival.workspace()
  // A slot's save names the slot's own clone, which the slot after it makes in a folder of its own.
  const folder = deps.arrival.savedFolder?.(save.folder) ?? save.folder
  if (workspace !== folder) throw new Error(`This machine's folder is ${workspace ?? "not made"}, not the saved ${save.folder}.`)
  // The checkout first, then the sessions, as an arrival does; either may be absent (a Thread with no commits yet,
  // or none of its conversations started).
  // The checkout and, where the save took one, the rest as a move carries it (other repositories, outside files, file
  // history): the save's checkpoint governs the first repository, the carry the others.
  const checkpoint = save.checkpoint
  const applied = checkpoint
    ? await during("checkout", () => applyArrivalCheckout(deps.arrival, { move, folder, checkpoint, ...save.carry && { carry: save.carry }, ...handoff?.success && { handoff: handoff.data }, restoring: true }, records))
    : undefined
  const checkout: Restored["checkout"] = applied?.checkout ?? "none"
  const arriving: Pick<MoveArrivalInput, "folder" | "sessions" | "handoff"> = { folder, sessions }
  // Under the restore's move: a repeat takes the Thread once.
  if (handoff?.success) arriving.handoff = { ...handoff.data, move }
  // Take both directions of the tree in the claim transaction, before a Session can report or take a command.
  const arrival: MoveArrivalDeps = fin ? {
    ...deps.arrival,
    take: (claim, adopt) => deps.arrival.take(claim, () => {
      if (!deps.restoreFin) throw new Error("This machine cannot restore the Fin’s parent.")
      deps.restoreFin(fin)
      adopt?.()
    }),
  } : deps.arrival
  if (sessions.length) await during("sessions", () => openArrivedSessions(arrival, { ...arriving, tree: applied?.tree }, records))
  let continued = 0
  for (const conversation of save.conversations) {
    const turn = conversation.turn
    if (!turn) continue
    const saved = turn.operations
    const operations = saved && deps.reconcile ? await deps.reconcile(conversation.conversationId, saved).catch(() => saved) : saved
    await during("continue", () => deps.continueTurn(conversation.conversationId, {
      ...(operations?.length && { operations }),
      requestId: namedUuid(`mako restore\0${move}\0${conversation.conversationId}\0continue`),
      reason: "machine-lost",
      continues: turn.requestId,
      // The machine carrying the Thread across, as a handoff does: Mako's own continuation, never the person's.
      actor: { kind: "service", name: "handoff" },
    }))
    continued += 1
  }
  const restored: Restored = { from: kept.generation, ms: Math.round(performance.now() - began), conversations: sessions.length, continued, checkout }
  hostLog("machine", "restored a save", { ...restored, savedAt: new Date(save.at).toISOString(), checkpoint: save.checkpoint?.sha256.slice(0, 12) ?? "none", generation })
  return restored
}
