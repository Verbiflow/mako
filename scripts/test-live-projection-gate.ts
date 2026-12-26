/**
 * The projection gate. Over seeded raw streams, a live projection made a step at a time draws what one made fresh of
 * the same input draws.
 *
 * Truth: each seed is a stream of raw steps, each update a JSON round trip of what the host sends and then parsed as
 * the wire parses it (`LiveUpdateSchema`). The truth at step k is its blocks reduced in one go from the first k steps'
 * updates, with the session, requests and outbox the steps set.
 *
 * Reducer track: the blocks reduced a step at a time equal the truth's, and the projection made from the one before
 * equals a fresh projection of the truth, on all four fields, by deep-strict equality and by JSON bytes. Its exchanges
 * are what grouping its messages again makes; every live call is named by its block's place, and each result by its
 * call. Every stream ends with a text delta after its last turn, so the last cursor is weighed too.
 *
 * A failing seed is named with its step and what differed, and every failure is collected before the run stops.
 */
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { mock } from "node:test"
import { setImmediate as tick } from "node:timers/promises"
import { changedEntryStart, isTurnStart, LiveUpdateSchema, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { applyBasePatch, basePatchedLiveBatch, compactLiveBatch, splicePage, type BasePatch, type LiveBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { ThreadPage } from "@mako/sessions"
import type { LiveHistoryPage, LiveHistoryRead } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { auditId } from "./performance-audit-fixtures"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { toExchanges } from "../src/lib/exchanges"
import { historyTurns, releasedExchanges, releaseEntries, type ReleasedTurn } from "../src/state/transcript-residency"
import { promptAuthors } from "../src/state/person-prompts"
import type { PendingPrompt } from "../src/state/prompt-delivery"

type LiveRequest = LiveSnapshot["requests"][number]
type Status = LiveSnapshot["session"]["status"]
type ProjectionInput = Parameters<typeof projectLive>[0]

/** The families a stream is made of, each counted where a step sends it. */
const FAMILIES = [
  "prompt", "unnamed prompt", "steer", "continuation", "provider", "provider turn", "opener", "setup note",
  "direct", "text", "phase", "replace", "thinking", "plan", "proposed plan", "event amended", "tool", "long output",
  "edit", "retract", "limit", "move", "status", "harness", "request status", "pending prompt", "receipt",
] as const
type Family = (typeof FAMILIES)[number]

/** What one raw step sends: its updates, and what it sets of the session, the requests and the outbox. */
interface Step {
  updates: LiveUpdate[]
  status?: Status
  harness?: string
  requests?: LiveRequest[]
  pending?: PendingPrompt[]
  /** The saved history's page, and how many of the live blocks it covers, as a turn's end writes them. */
  base?: ThreadPage | null
  covered?: number
  families: Family[]
}

/** A small seeded generator (mulberry32), so a seed is the same stream on every run and machine. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** A raw stream: turns opened by a prompt, a continuation or a provider turn, each with a body, then a last delta. */
function rawStream(seed: number): Step[] {
  const next = random(seed)
  const pick = <Value>(values: readonly Value[]): Value => values[Math.floor(next() * values.length)]!
  const chance = (odds: number) => next() < odds
  const steps: Step[] = []
  let requests: LiveRequest[] = []
  let count = 0
  const fresh = (prefix: string) => `${prefix}${seed}-${count++}`
  const send = (updates: LiveUpdate[], families: Family[], more: Omit<Step, "updates" | "families"> = {}) =>
    steps.push({ updates, families, ...more })
  const setRequest = (id: string, status: LiveRequest["status"]) => {
    requests = requests.map((request) => (request.id === id ? { ...request, status } : request))
    return requests
  }
  const turns = 3 + Math.floor(next() * 4)
  let limited = false
  // Earlier turns' text, thinking and calls: a retract of one is no withdrawal, the reducer withdraws only the newest turn's.
  const earlier: string[] = []
  for (let turn = 0; turn < turns; turn++) {
    // The turn's own text, thinking and calls, which a retract may withdraw; and the prompt a steer goes to.
    const withdrawable: string[] = []
    let owner: string | undefined
    if (limited) {
      send([{ kind: "event", label: "Moved to Claude Code" }], ["move"])
      limited = false
    }
    if (chance(0.2)) send([{ kind: "event", label: `MCP server ${fresh("s")} failed to start`, setup: true }], ["setup note"])
    const opening = turn === 0 ? pick(["prompt", "prompt", "unnamed"] as const) : pick(["prompt", "prompt", "prompt", "unnamed", "continuation", "provider turn"] as const)
    if (opening === "prompt" || opening === "continuation") {
      const id = fresh("r")
      const text = opening === "continuation" ? continueTurnPrompt("host-quit", "mako") : `Prompt ${count}`
      const families: Family[] = opening === "continuation" ? ["continuation"] : ["prompt"]
      if (chance(0.5)) send([], ["pending prompt"], { pending: [{ id, text, attachments: [] }] })
      requests = [...requests, { id, text, attachments: [], status: "dispatching" }]
      const provider = chance(0.2) ? pick(["codex", "claude"]) : undefined
      if (provider) families.push("provider")
      send([{ kind: "user", requestId: id, text, ...provider && { provider } }], families, { requests, pending: [], status: "running" })
      owner = id
    } else if (opening === "unnamed") {
      send([{ kind: "user", text: `Prompt ${count++}` }], ["unnamed prompt"], { status: "running" })
    } else {
      send([{ kind: "provider-turn", reason: "Background command finished" }], ["provider turn"], { status: "running" })
    }
    const items = 2 + Math.floor(next() * 6)
    for (let item = 0; item < items; item++) {
      const kind = pick(["opener", "text", "text", "thinking", "plan", "proposed", "event", "tool", "tool", "edit", "steer", "retract", "direct", "harness"] as const)
      if (kind === "opener") {
        const id = fresh("t")
        withdrawable.push(id)
        send([{ kind: "text", id, text: "On it." }], ["opener"])
      } else if (kind === "text") {
        const id = fresh("t")
        withdrawable.push(id)
        const phased = chance(0.4)
        send([{ kind: "text", id, text: "Reading the ", ...phased && { phase: "commentary" as const } }], phased ? ["text", "phase"] : ["text"])
        send([{ kind: "text", id, text: "release notes." }], ["text"])
        if (chance(0.4)) send([{ kind: "text", id, text: "The release notes are read.", replace: true, ...phased && { phase: "final_answer" as const } }], ["replace"])
      } else if (kind === "thinking") {
        const id = fresh("k")
        withdrawable.push(id)
        send([{ kind: "thinking", id, text: "The date " }], ["thinking"])
        send([{ kind: "thinking", id, text: "looks wrong." }], ["thinking"])
      } else if (kind === "plan") {
        send([{ kind: "plan", entries: [{ content: "Read the notes", status: "completed" }, { content: `Fix ${count++}`, status: "in_progress" }] }], ["plan"])
      } else if (kind === "proposed") {
        const id = fresh("p")
        send([{ kind: "proposed-plan", id, text: "1. Read", status: "drafting" }], ["proposed plan"])
        send([{ kind: "proposed-plan", id, text: "1. Read\n2. Fix", status: "proposed", replace: true }], ["proposed plan"])
      } else if (kind === "event") {
        const id = fresh("e")
        send([{ kind: "event", id, label: "Compacted the conversation" }], ["event amended"])
        send([{ kind: "event", id, label: "Compacted the conversation", body: "Kept the last 20 turns." }], ["event amended"])
      } else if (kind === "tool" || kind === "edit") {
        const id = fresh("c")
        withdrawable.push(id)
        const edit = kind === "edit"
        const long = chance(0.3)
        send([{ kind: "tool", id, title: edit ? "Edit" : "Read", ...edit ? { name: "Edit" } : { toolKind: "read" }, status: "running",
          input: JSON.stringify(edit ? { file_path: `src/${id}.ts` } : { path: `src/${id}.ts` }) }], edit ? ["tool", "edit"] : ["tool"])
        send([{ kind: "tool-update", id, status: "completed", output: long ? "line\n".repeat(2_000) : "ok" }], long ? ["tool", "long output"] : ["tool"])
      } else if (kind === "steer" && owner) {
        const id = fresh("r")
        requests = [...requests, { id, text: "Also check the date", attachments: [], status: "completed" }]
        send([{ kind: "user", requestId: id, steeringFor: owner, text: "Also check the date" }], ["steer"], { requests })
      } else if (kind === "retract") {
        // What the turn sent, or what an earlier one did, or a prompt: only the first is withdrawn.
        const roll = next()
        const target = withdrawable.length && roll < 0.45 ? pick(withdrawable) : earlier.length && roll < 0.75 ? pick(earlier) : owner && roll < 0.9 ? owner : `gone${count++}`
        send([{ kind: "retract", ids: [target] }], ["retract"])
      } else if (kind === "direct") {
        send([{ kind: "event", label: "Sent to the person", direct: { to: "person", fin: "00000000-0000-4000-8000-000000000001", request: fresh("d"), received: "Check the date", delivery: "turn", at: 1_800_000_000_000 } }], ["direct"])
      } else if (kind === "harness") {
        send([], ["harness"], { harness: pick(["codex", "claude", "cursor"]) })
      }
    }
    if (chance(0.15)) {
      send([{ kind: "event", label: "Turn failed", detail: "You've hit your usage limit", tone: "error" }], ["limit"])
      limited = true
    }
    if (owner) send([], ["request status"], { requests: setRequest(owner, "completed") })
    send([], ["status"], { status: "ready" })
    earlier.push(...withdrawable)
  }
  send([{ kind: "text", id: fresh("t"), text: "One more thing." }], ["text"])
  // What the wire carries: its JSON, parsed as the host's updates are.
  return steps.map((step) => ({ ...step, updates: step.updates.map((update) => LiveUpdateSchema.parse(JSON.parse(JSON.stringify(update)))) }))
}

/** The truth after `steps`: its blocks reduced in one go, and what the steps last set. */
function truthAfter(steps: Step[]) {
  const blocks = reduceLiveUpdates([], steps.flatMap((step) => step.updates))
  let status: Status = "ready"
  let harness = "codex"
  let requests: LiveRequest[] = []
  let pending: PendingPrompt[] | undefined
  let base: ThreadPage | null = null
  let covered: number | undefined
  for (const step of steps) {
    status = step.status ?? status
    harness = step.harness ?? harness
    requests = step.requests ?? requests
    pending = step.pending ?? pending
    base = step.base === undefined ? base : step.base
    covered = step.covered ?? covered
  }
  return { input: viewOf(blocks, status, harness, requests, base, covered), pending }
}

function viewOf(blocks: Entry[], status: Status, harness: string, requests: LiveRequest[], base: ThreadPage | null = null, covered?: number): ProjectionInput {
  return {
    blocks,
    base,
    ...covered !== undefined && { baseCoveredBlocks: covered },
    history: { token: "view", blockStart: 0, blockEnd: blocks.length, turnStart: 0, earlierRequests: [], before: null },
    session: { status, harness },
    requests,
  }
}

const misses: string[] = []
const hits = new Map<Family, number>(FAMILIES.map((family) => [family, 0]))

function differ(name: string, left: LiveProjection[keyof LiveProjection] | Entry[], right: typeof left): string[] {
  const found: string[] = []
  if (!isDeepStrictEqual(left, right)) found.push(name)
  if (JSON.stringify(left) !== JSON.stringify(right)) found.push(`${name}'s JSON`)
  return found
}

/** Each live call is named by its block's place and its id; each result by its call. */
/**
 * Each saved call is named by its message and its id, then each live call by its block's place and its id: the saved
 * page's calls first, then the live blocks' from the first the page doesn't cover. Each result is named by its call.
 */
function misnamedCalls(projection: LiveProjection, view: Pick<ProjectionInput, "blocks" | "base" | "baseCoveredBlocks" | "history">): string[] {
  const blockStart = view.history?.blockStart ?? 0
  const drawnFrom = Math.max(0, (view.baseCoveredBlocks ?? 0) - blockStart)
  const savedCalls = (view.base?.entries ?? []).flatMap((entry) => (entry.type === "tool" && entry.id !== undefined ? [entry.id] : []))
  const liveCalls = view.blocks.flatMap((block, at) => (at >= drawnFrom && block.type === "tool" && block.id !== undefined ? [`${at + blockStart}:${block.id}`] : []))
  const all = projection.messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolCall" && block.id !== undefined ? [block.id] : [])))
  const saved = all.filter((id) => !/^\d+:/.test(id))
  if (!isDeepStrictEqual(saved.map((id) => id.slice(id.lastIndexOf("-tool-") + 6)), savedCalls) || !saved.every((id) => id.includes("-tool-")))
    return [`saved call ids ${JSON.stringify(saved)}, the page's ${JSON.stringify(savedCalls)}`]
  const calls = all.filter((id) => /^\d+:/.test(id))
  const results = projection.messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolResult" && block.id !== undefined ? [block.id] : [])))
  const found: string[] = []
  if (!isDeepStrictEqual(calls, liveCalls)) found.push(`call ids ${JSON.stringify(calls)}, the blocks' ${JSON.stringify(liveCalls)}`)
  const named = new Set(all)
  const unpaired = results.filter((id) => !named.has(id) && !id.startsWith("plan-"))
  if (unpaired.length) found.push(`results with no call: ${unpaired.join(", ")}`)
  return found
}

/*
 * Required cells. Each counts the shape a track holds after a step, not the one its stream aimed at; the gate prints
 * every count and fails on any zero.
 */
const CELLS = [
  "fold up × before the answer", "fold up × between the openers", "fold pu × before the answer", "fold pu × between the openers",
  ...(["prompt", "opener", "lead"] as const).flatMap((owner) => [0, 1, 2].map((directs) => `owner ${owner} × ${directs} trailing directs`)),
  "retract removed text", "retract removed thinking", "retract removed tool",
  "retract attempted text before the turn", "retract attempted thinking before the turn", "retract attempted tool before the turn", "retract attempted prompt",
  "batch whole", "batch compact", "batch base-patched", "base patch after a loaded prefix",
  "coverage moving × the whole base", "coverage moving × a loaded base suffix", "coverage still × the whole base", "coverage still × a loaded base suffix",
  ...(["opening from the predecessor", "folded from the predecessor"] as const).flatMap((moved) =>
    (["all live", "predecessor saved and owner live", "both saved with a live answer"] as const).map((seam) => `${moved} × ${seam}`)),
  "no move × all live", "no move × owner saved with a live answer", "released predecessor",
  "after release × a live preview", "after release × a saved call's head", "after release × a placeholder", "after release × a turn read back",
] as const
type Cell = (typeof CELLS)[number]
const cells = new Map<Cell, { reducer: number; desk: number }>(CELLS.map((cell) => [cell, { reducer: 0, desk: 0 }]))
const count = (cell: Cell, track: "reducer" | "desk") => cells.get(cell)![track]++

/** What a lone retract does to `before`, by the reducer's rule: only the newest turn's text, thinking and calls go. */
function retractCell(before: Entry[], updates: LiveUpdate[]): Cell | undefined {
  const [update] = updates
  if (updates.length !== 1 || update?.kind !== "retract") return undefined
  const turnStart = before.findLastIndex(isTurnStart)
  const target = update.ids[0]
  const at = before.findIndex((block) => (block.type === "text" || block.type === "thinking" || block.type === "tool") && block.id === target)
  const block = before[at]
  if (block && (block.type === "text" || block.type === "thinking" || block.type === "tool"))
    return at > turnStart ? `retract removed ${block.type}` : `retract attempted ${block.type} before the turn`
  if (before.some((each) => each.type === "user" && each.requestId === target)) return "retract attempted prompt"
  return undefined
}

/** A retract's cell held: what it removed is gone, and one that removes nothing leaves the blocks and what's drawn. */
function retractHolds(cell: Cell, target: string | undefined, before: { blocks: Entry[]; projection: LiveProjection | undefined }, after: { blocks: Entry[]; projection: LiveProjection | undefined }): string[] {
  if (cell.startsWith("retract removed")) return after.blocks.some((block) => "id" in block && block.id === target) ? [`${cell}: ${target} is still there`] : []
  const found: string[] = []
  if (after.blocks !== before.blocks && !isDeepStrictEqual(after.blocks, before.blocks)) found.push(`${cell}: the blocks moved`)
  if (!isDeepStrictEqual(after.projection, before.projection)) found.push(`${cell}: what's drawn moved`)
  return found
}

/** The reducer track over one seed. */
function reducerTrack(seed: number): void {
  reducerOver(`seed ${seed}`, rawStream(seed))
}

/** The reducer track over `steps`; the projection it ends with. */
function reducerOver(name: string, steps: Step[], viewless = false): LiveProjection | undefined {
  let blocks: Entry[] = []
  let status: Status = "ready"
  let harness = "codex"
  let requests: LiveRequest[] = []
  let pending: PendingPrompt[] | undefined
  let base: ThreadPage | null = null
  let covered: number | undefined
  let projection: LiveProjection | undefined
  for (const [at, step] of steps.entries()) {
    for (const family of step.families) hits.set(family, (hits.get(family) ?? 0) + 1)
    const before = { blocks, projection }
    const retract = retractCell(blocks, step.updates)
    blocks = step.updates.length ? reduceLiveUpdates(blocks, step.updates) : blocks
    status = step.status ?? status
    harness = step.harness ?? harness
    requests = step.requests ?? requests
    pending = step.pending ?? pending
    const truth = truthAfter(steps.slice(0, at + 1))
    // With no view, what's trimmed of a saved call is named by its entry, not read under a view.
    if (viewless) truth.input.history = undefined
    const found = differ("blocks", blocks, truth.input.blocks)
    base = step.base === undefined ? base : step.base
    covered = step.covered ?? covered
    const view = viewOf(blocks, status, harness, requests, base, covered)
    if (viewless) view.history = undefined
    projection = projectLive(view, projection, pending)
    const fresh = projectLive(structuredClone(truth.input), undefined, structuredClone(truth.pending))
    for (const field of ["messages", "exchanges", "plan", "files"] as const) found.push(...differ(field, projection[field], fresh[field]))
    if (!isDeepStrictEqual(projection.exchanges, releasedExchanges(toExchanges(projection.messages), undefined)))
      found.push("exchanges as grouping its messages again makes them")
    found.push(...misnamedCalls(projection, view))
    found.push(...misplacedRests(projection, truth.input))
    if (retract) {
      const held = retractHolds(retract, step.updates[0]?.kind === "retract" ? step.updates[0].ids[0] : undefined, before, { blocks, projection })
      found.push(...held)
      if (!held.length) count(retract, "reducer")
    }
    if (found.length) {
      misses.push(`${name}, step ${at + 1} of ${steps.length} (${step.families.join(", ")}): ${found.join("; ")}`)
      return undefined
    }
  }
  return projection
}

const SEEDS = Array.from({ length: 40 }, (_, index) => 1_000 + index)
for (const seed of SEEDS) reducerTrack(seed)

/*
 * Desk track. The desk opens each seed's conversation with `hydrateLive`, through a bridge whose reads the host's own
 * `LiveHistoryReader` answers over the host's state, and hears its batches as the host's flush writes them, whole or
 * compact, after a JSON round trip, through `applyLiveBatch`. The stream is cut into batches five ways.
 *
 * The expected view E is made from the reader's answers as the test kept them, the batches it sent, and the contract
 * functions, and never from what the desk holds: an accepted read is E, a batch merged in place is reduced onto E, and
 * a batch the desk can't merge (a call's update to a preview it holds, a change before its window) is read again,
 * which the test says beforehand and checks the bridge saw. Each step is compared only once it's committed: every read
 * answered, nothing left queued, the desk at the revision the host last sent.
 */
Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
// A desk that stops waiting says so in a toast, which draws on the next frame.
Object.assign(globalThis, { requestAnimationFrame: (run: () => void) => setTimeout(run, 16), cancelAnimationFrame: clearTimeout })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive, readingLive } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingLive, readingLive)
const { applyLiveBatch, hydrateLive, liveFailure, refreshReconnectedOwner } = await import("../src/state/live-recovery")
const { stagePrompt } = await import("../src/state/acp-pending")
const { loadReleasedLiveTurn } = await import("../src/state/live-history")
const { watchLiveResidency } = await import("../src/state/live-residency")
const { liveReadingSource, transcriptReaders } = await import("../src/state/transcript-reading")
installMockBridge()
mock.timers.enable({ apis: ["setTimeout"] })

const PARTITIONS = ["each", "seeded", "all in one", "at prompts", "before answers"] as const
type Partition = (typeof PARTITIONS)[number]
const FORMS = ["whole", "compact"] as const
/** How a batch is heard: whole, compact, or compact with its page as what changed of the one held (`basePatch`). */
type Form = (typeof FORMS)[number] | "patched"

const OPENS: Family[] = ["prompt", "unnamed prompt", "continuation", "provider turn", "steer"]

/** The steps each batch carries, in order. */
function batchesOf(steps: Step[], partition: Partition, seed: number): number[][] {
  const next = random(seed * 7 + 1)
  const cuts = new Set<number>()
  let answered = true
  steps.forEach((step, at) => {
    if (partition === "each") cuts.add(at)
    if (partition === "seeded" && next() < 0.35) cuts.add(at)
    if (partition === "at prompts" && step.families.some((family) => OPENS.includes(family))) cuts.add(at)
    if (step.families.some((family) => OPENS.includes(family))) answered = false
    else if (!answered && step.updates.some((update) => update.kind === "text")) {
      if (partition === "before answers") cuts.add(at)
      answered = true
    }
  })
  // All in one, but for the last delta: the cursor that whole batch leaves is weighed by one more.
  if (partition === "all in one") cuts.add(steps.length - 1)
  cuts.add(0)
  const starts = [...cuts].sort((left, right) => left - right)
  return starts.map((start, index) => Array.from({ length: (starts[index + 1] ?? steps.length) - start }, (_, offset) => start + offset))
}

interface Host {
  snapshot: LiveSnapshot
}

/** The host after `batch`'s steps, and the batch its flush writes for them. */
function advance(host: Host, steps: Step[], indexes: number[]): LiveBatch {
  const before = host.snapshot
  const updates = indexes.flatMap((at) => steps[at]!.updates)
  let { status, harness } = before.session
  let requests = before.requests
  let base = before.base
  let covered = before.baseCoveredBlocks
  for (const at of indexes) {
    status = steps[at]!.status ?? status
    harness = steps[at]!.harness ?? harness
    requests = steps[at]!.requests ?? requests
    base = steps[at]!.base === undefined ? base : steps[at]!.base!
    covered = steps[at]!.covered ?? covered
  }
  const blocks = updates.length ? reduceLiveUpdates(before.blocks, updates) : before.blocks
  const revision = before.revision + 1
  host.snapshot = { ...before, revision, blocks, requests, base, ...covered !== undefined && { baseCoveredBlocks: covered }, session: { ...before.session, status, harness } }
  const sessionChanges = {
    ...status !== before.session.status && { status },
    ...harness !== before.session.harness && { harness },
  }
  return {
    id: before.session.id,
    revision,
    epoch: before.epoch,
    updates,
    ...blocks !== before.blocks && { changedFrom: changedEntryStart(before.blocks, blocks), blockCount: blocks.length },
    ...Object.keys(sessionChanges).length && { sessionChanges },
    ...requests !== before.requests && { requests },
    ...base !== before.base && { base },
    ...covered !== before.baseCoveredBlocks && { baseCoveredBlocks: covered ?? 0 },
  }
}

/** What the desk is expected to hold: the transport fields, as a read or the host's batches make them. */
type Expected = Pick<LiveSnapshot, "blocks" | "base" | "baseCoveredBlocks" | "history" | "requests" | "session"> & { releasedTurns?: ReleasedTurn[] }

/** E after a batch merged in place: its updates reduced onto E, its block count the history's end (live-recovery). */
function merged(expected: Expected, batch: LiveBatch, patch?: BasePatch): Expected {
  const blocks = batch.updates.length ? reduceLiveUpdates(expected.blocks, batch.updates) : expected.blocks
  return {
    ...expected,
    blocks,
    history: expected.history && { ...expected.history, blockEnd: batch.blockCount ?? expected.history.blockStart + blocks.length },
    requests: batch.requests ?? expected.requests,
    session: { ...expected.session, ...batch.sessionChanges },
    // A page the window holds part of goes on from where it holds it (`splicePage`); `readAgain` says it can.
    base: patch ? splicePage(expected.base!, applyBasePatch(expected.base, patch)!)!.page
      : batch.base === undefined ? expected.base : batch.base && expected.base ? splicePage(expected.base, batch.base)!.page : batch.base,
    baseCoveredBlocks: batch.baseCoveredBlocks ?? expected.baseCoveredBlocks,
  }
}

/** Whether the desk must read `batch`'s conversation again rather than merge it, by the rules it reads them by. */
function readAgain(expected: Expected, batch: LiveBatch, patch?: BasePatch): string | undefined {
  // A page heard as what changed is read against the page held; one it can't be read against is read whole.
  if (patch) {
    const page = applyBasePatch(expected.base, patch)
    if (!page) return "a page patch the held page can't take"
    return readAgain(expected, { ...batch, base: page })
  }
  if (batch.changedFrom !== undefined && expected.history && batch.changedFrom < expected.history.blockStart) return "a change before the window"
  if (expected.releasedTurns?.length && batch.updates.length &&
      (batch.changedFrom === undefined || expected.releasedTurns.some((turn) => batch.changedFrom! < turn.blocks.end))) return "a change to a released turn"
  const previewed = new Set(expected.blocks.flatMap((block) => (block.type === "tool" && block.historyRest ? [block.id] : [])))
  if (batch.updates.some((update) => update.kind === "tool-update" && previewed.has(update.id))) return "an update to a call held as a preview"
  if ((batch.base !== undefined || batch.baseCoveredBlocks !== undefined) && expected.history) {
    const covered = expected.baseCoveredBlocks ?? 0
    if (expected.history.blockStart > Math.min(covered, batch.baseCoveredBlocks ?? covered)) return "coverage before the window"
    if (batch.base !== undefined && !(expected.base && batch.base && splicePage(expected.base, batch.base))) return "a page the window can't splice"
  }
  return undefined
}

/** The kinds of rest address the gate resolved: a live preview's, and a saved call's under a view or by its entry. */
const restKinds = new Set<string>()

/** Where each rest address the projection holds leads: to E's entry at that place, with that rest, under E's view. */
function misplacedRests(projection: LiveProjection, expected: Pick<Expected, "blocks" | "base" | "history">): string[] {
  const found: string[] = []
  for (const message of projection.messages)
    for (const block of message.blocks) {
      if (block.type !== "toolResult" || !block.rest) continue
      const { rest } = block
      if (!("live" in rest)) {
        // A saved call's rest with no view to read it under: named by its entry in the page.
        const entry = expected.base?.entries.find((each) => each.id === rest.entry)
        if (entry?.type !== "tool") found.push(`a rest names no saved call ${rest.entry}`)
        else restKinds.add("saved, no token")
        continue
      }
      if (rest.live.token !== expected.history?.token) found.push(`a rest under view ${rest.live.token}, E's ${expected.history?.token}`)
      const at = rest.live.at
      if (at.kind === "base") {
        const entry = expected.base?.entries.find((each) => each.id === at.id)
        if (entry?.type !== "tool" || !(entry.contentOmitted || (entry.outputLength ?? 0) > (entry.output?.length ?? 0)))
          found.push(`a rest names no trimmed saved call ${at.id}`)
        else restKinds.add("saved, under the view")
        continue
      }
      const entry = expected.blocks[at.index - (expected.history?.blockStart ?? 0)]
      const named = block.id?.slice(block.id.indexOf(":") + 1)
      if (entry?.type !== "tool" || entry.id !== named || !entry.historyRest || entry.historyRest.length !== rest.length)
        found.push(`a rest at ${JSON.stringify(at)} names no previewed call ${named} there`)
      else restKinds.add("live")
    }
  return found
}

const desk = { conversations: 0, reads: 0, previews: 0, compared: 0 }
const deskHits = new Map<Family, number>(FAMILIES.map((family) => [family, 0]))
let conversation = 0
/** Two starts of one host, in the order `olderLiveVersion` reads them. */
const FIRST_START = "g1.fixtureroot.a"
const NEXT_START = "g2.fixtureroot.b"

/**
 * One conversation the desk holds, the host that writes it, and the bridge between them. Reads stay out until `answer`
 * lets them go, as of the host when they were asked or when they're answered.
 */
function deskRun(name: string, from: Partial<LiveSnapshot> = {}) {
  const id = auditId(20_000 + conversation++)
  const session = { id, harness: "codex", nativeId: "native-1", cwd: "/fixture", title: "Fixture", status: "ready" as const, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] }
  const host: Host = { snapshot: { session, revision: 1, epoch: FIRST_START, createdAt: 1, base: null, blocks: [], requests: [], permissions: [], ...from } }
  const reader = new LiveHistoryReader()
  const out: { input: LiveHistoryRead; asked: LiveSnapshot; answer: (as: LiveSnapshot) => Promise<void> }[] = []
  const answers: LiveSnapshot[] = []
  const ranges: LiveHistoryPage[] = []
  let unchanged = 0
  const failures: string[] = []
  let calls = 0
  const liveRead: MakoBridge["liveRead"] = (_id, input) => {
    calls++
    return new Promise((resolve) => out.push({ input, asked: host.snapshot, answer: async (as) => {
      const chunk = await reader.read(id, input, async () => as)
      if (input.kind === "snapshot") {
        if (chunk.next !== null) failures.push("a read that doesn't fit one part")
        const value: LiveSnapshot | { kind: "unchanged" } = JSON.parse(chunk.data)
        // A conditional read the view still answers says only that: the desk keeps what it holds.
        if ("kind" in value) unchanged++
        else answers.push(value)
      }
      if (input.kind === "range") ranges.push(JSON.parse(chunk.data))
      resolve(chunk)
    } }))
  }
  mock.method(getMako(), "liveRead", liveRead)

  /** Runs what the desk queued: a turn, the next retry, a turn. */
  async function turn(): Promise<void> {
    await tick()
    mock.timers.tick(8_000)
    await tick()
  }

  /**
   * Lets every read out go, each answered as of `when`; a read the desk asks for meanwhile is answered too. A whole read
   * out is first asked for again, which must share it, unless `shared` says the reads out aren't the conversation's
   * own (a turn read back recaptures apart from them).
   */
  async function answer(when: "asked" | "now" | LiveSnapshot = "now", shared = true): Promise<void> {
    for (let pass = 0; ; pass++) {
      if (pass === 12) {
        failures.push("reads still going after 12 passes")
        return
      }
      const seen = calls
      while (out.length) {
        const read = out.shift()!
        if (read.input.kind === "snapshot" && shared) {
          const before = calls
          void hydrateLive(id, true)
          if (calls !== before) failures.push("asking again while a read is out read again")
        }
        await read.answer(when === "asked" ? read.asked : when === "now" ? host.snapshot : when)
      }
      await turn()
      if (calls === seen && !out.length) return
    }
  }

  /** What the desk holds after `heard`, the batch delivered as `form` hears it. */
  function deliver(batch: LiveBatch, form: Form, before: Pick<LiveSnapshot, "blocks" | "requests" | "base">) {
    const compact = compactLiveBatch(batch, before)
    const heard = form === "whole" ? batch : form === "patched" && batch.base ? (basePatchedLiveBatch(compact, before.base) ?? compact) : compact
    applyLiveBatch(JSON.parse(JSON.stringify(heard)))
    return heard
  }

  /** The desk against E, once committed at `committed`: the transport, what's captured, the projection and its rests and calls. */
  function compare(step: string, expected: Expected | undefined, captured: Map<Entry, string>, committed: { epoch: string; revision: number }, pending: PendingPrompt[] = []): boolean {
    const found = failures.splice(0)
    const held = acpStore.get().conversations[id]
    if (!expected) found.push("never read")
    else if (held?.kind !== "live" || !held.hydrated) found.push("not hydrated")
    else {
      if (held.revision !== committed.revision || held.epoch !== committed.epoch) found.push(`not committed: at ${held.epoch} ${held.revision}, expected ${committed.epoch} ${committed.revision}`)
      if (out.length) found.push("a read still out")
      const transport = (value: { blocks: Entry[]; base?: Expected["base"]; baseCoveredBlocks?: number; history?: Expected["history"]; requests?: readonly LiveRequest[]; releasedTurns?: ReleasedTurn[] }) =>
        JSON.parse(JSON.stringify({ blocks: value.blocks, base: value.base ?? null, baseCoveredBlocks: value.baseCoveredBlocks, history: value.history, requests: value.requests,
          releasedTurns: value.releasedTurns?.length ? value.releasedTurns : undefined }))
      if (!isDeepStrictEqual(transport(held), transport(expected))) found.push("transport")
      if (JSON.stringify(held.pendingPrompts ?? []) !== JSON.stringify(pending)) found.push("the outbox")
      for (const block of [...expected.blocks, ...expected.base?.entries ?? []]) {
        const was = captured.get(block)
        if (was !== undefined && was !== JSON.stringify(block)) found.push(`a captured entry changed in place: ${was.slice(0, 80)}`)
      }
      const input = { blocks: expected.blocks, base: expected.base ?? null, baseCoveredBlocks: expected.baseCoveredBlocks, history: expected.history,
        session: { status: expected.session.status, harness: expected.session.harness }, requests: expected.requests, releasedTurns: expected.releasedTurns }
      const fresh = projectLive(structuredClone(input), undefined, pending.length ? structuredClone(pending) : undefined)
      if (!held.projection) found.push("nothing drawn")
      else {
        for (const field of ["messages", "exchanges", "plan", "files"] as const) found.push(...differ(field, held.projection[field], fresh[field]))
        found.push(...misplacedRests(held.projection, expected))
        found.push(...misnamedCalls(held.projection, expected))
      }
    }
    desk.compared++
    if (found.length) misses.push(`desk, ${name}, ${step}: ${[...new Set(found)].join("; ")}`)
    return found.length === 0
  }

  return { id, host, answers, ranges, deliver, answer, turn, compare, reads: () => calls, out: () => out.length, unchanged: () => unchanged,
    open: () => {
      acpStore.set({ activeKey: id })
      void hydrateLive(id)
    } }
}

/** E as a read leaves it, and what it captured, by identity: an entry no batch since touched is the same object. */
function captureOf(answer: LiveSnapshot) {
  const expected: Expected = structuredClone(answer)
  desk.reads++
  desk.previews += expected.blocks.filter((block) => block.type === "tool" && block.historyRest).length
  return { expected, captured: new Map([...expected.blocks, ...expected.base?.entries ?? []].map((block) => [block, JSON.stringify(block)])) }
}

/** One seed's conversation, cut one way, heard in one form. */
async function deskTrack(seed: number, partition: Partition, form: (typeof FORMS)[number]): Promise<void> {
  const steps = rawStream(seed)
  const batches = batchesOf(steps, partition, seed)
  // Opened before its first batch, or halfway, once the host holds calls the reader gives as previews.
  const opensAt = random(seed * 13 + 5)() < 0.5 ? 0 : Math.floor(batches.length / 2)
  if (await deskOver(`seed ${seed}, ${partition}, ${form}`, steps, batches, opensAt, form)) desk.conversations++
}

/**
 * Lets the desk's residency release what the pane doesn't read, as the window does when idle: the pane reads `keep`,
 * and the sweep runs at a budget every conversation is over. The turns it released, in the order it did.
 */
function releaseCold(id: string, keep: string[]): ReleasedTurn[] {
  const idle: (() => void)[] = []
  const earlier = acpStore.get().conversations[id]
  const before = earlier?.kind === "live" ? earlier.releasedTurns ?? [] : []
  Object.defineProperty(globalThis, "requestIdleCallback", { configurable: true, value: (run: IdleRequestCallback) => {
    idle.push(() => run({ didTimeout: false, timeRemaining: () => 50 }))
    return idle.length
  } })
  const source = liveReadingSource(id)
  const pane = transcriptReaders.attach(source, `gate-${id}`)
  const blockStart = earlier?.kind === "live" ? earlier.history?.blockStart ?? 0 : 0
  pane.report({ visible: keep, nearby: [], following: false, moving: false, interacting: false, anchor: { turn: keep[0]!, offset: 0 }, window: { blocks: blockStart, base: 0 } })
  const stop = watchLiveResidency({ bytes: 1e9, recent: 2 }, 0)
  try {
    for (let turn = 0; idle.length && turn < 100; turn++) idle.shift()!()
  } finally {
    stop()
    pane.release()
    Reflect.deleteProperty(globalThis, "requestIdleCallback")
  }
  const held = acpStore.get().conversations[id]
  return held?.kind === "live" ? (held.releasedTurns ?? []).filter((turn) => !before.includes(turn)) : []
}

/** E with `turns` released, as residency releases them: each turn's entries made placeholders on both sides. */
function released(expected: Expected, turns: readonly ReleasedTurn[]): Expected {
  return {
    ...expected,
    blocks: releaseEntries(expected.blocks, expected.history?.blockStart ?? 0, turns, "blocks"),
    base: expected.base && { ...expected.base, entries: releaseEntries(expected.base.entries, expected.base.start, turns, "base") },
    releasedTurns: [...expected.releasedTurns ?? [], ...turns],
  }
}

/** E with `turn` read back: the range's entries in its places, and the turn no longer released. */
function readBack(expected: Expected, turn: ReleasedTurn, page: LiveHistoryPage): Expected {
  const blocks = expected.blocks.slice()
  blocks.splice(turn.blocks.start - (expected.history?.blockStart ?? 0), page.blocks.length, ...page.blocks)
  const base = expected.base && { ...expected.base, entries: expected.base.entries.slice() }
  if (base && page.base) base.entries.splice(turn.base.start - base.start, page.base.entries.length, ...page.base.entries)
  return { ...expected, blocks, base, releasedTurns: expected.releasedTurns?.filter((each) => each.id !== turn.id) }
}

/**
 * A release in a desk run: after which batch, which exchanges the pane reads then, and how a released turn is read
 * back at the end: by the recapture it begins with, or, with the last batch landing while that's out, by its range
 * under the view the recapture couldn't replace.
 */
interface Release {
  after: number
  keep: (projection: LiveProjection) => string[]
  readBack?: "whole" | "by range"
  /** What the desk holds once the release is compared, and what it released. */
  held?: (projection: LiveProjection, expected: Expected, turns: readonly ReleasedTurn[]) => void
}

/** What the desk held as it took its last batch: its blocks before, and what it drew after. */
interface Held {
  before: Entry[]
  projection: LiveProjection
}

/** The desk track over `steps` cut into `batches`, opened after the first `opensAt`; what it last held, if all held. */
async function deskOver(name: string, steps: Step[], batches: number[][], opensAt: number, form: Form, release?: Release): Promise<Held | undefined> {
  const run = deskRun(name)
  for (const indexes of batches.slice(0, opensAt)) advance(run.host, steps, indexes)
  run.open()
  await run.answer()
  let { expected, captured } = captureOf(run.answers.at(-1)!)
  let read = run.answers.length
  /** The revision of the last read E took: a batch merged after it is one `takeView` counts. */
  let since = run.answers.at(-1)!.revision
  const committed = () => ({ epoch: FIRST_START, revision: run.host.snapshot.revision })
  if (!run.compare("opened", expected, captured, committed())) return undefined
  const holding = () => {
    const held = acpStore.get().conversations[run.id]
    return held?.kind === "live" ? { blocks: held.blocks, projection: held.projection } : { blocks: [], projection: undefined }
  }
  let last: Held | undefined
  // The outbox: what the person sent that no request holds yet, as the desk's composer stages it.
  let pending: PendingPrompt[] = []
  const unheld = () => {
    pending = pending.filter((prompt) => !expected.requests.some((request) => request.id === prompt.id))
  }
  const until = release?.readBack === "by range" ? batches.length - 1 : batches.length
  for (const [index, indexes] of batches.slice(opensAt, until).entries()) {
    const previous = run.host.snapshot
    for (const at of indexes)
      for (const prompt of steps[at]!.pending ?? []) {
        stagePrompt(run.id, prompt)
        pending = [...pending, prompt]
      }
    const before = holding()
    const batch = advance(run.host, steps, indexes)
    // A retract alone: a batch that also moves the status or the requests changes what's drawn by those.
    const alone = !batch.sessionChanges && !batch.requests && indexes.every((at) => !steps[at]!.pending?.length)
    const retract = alone ? retractCell(before.blocks, batch.updates) : undefined
    const heldStart = expected.base?.start ?? 0
    const heard = run.deliver(batch, form, previous)
    const patch = "basePatch" in heard ? heard.basePatch : undefined
    const why = readAgain(expected, batch, patch)
    await run.answer()
    if (why && run.answers.length === read) misses.push(`desk, ${name}: no read for ${why}`)
    if (!why && run.answers.length !== read) misses.push(`desk, ${name}: read again where it could merge`)
    if (run.answers.length !== read) {
      ({ expected, captured } = captureOf(run.answers.at(-1)!))
      since = run.answers.at(-1)!.revision
    } else {
      expected = merged(expected, batch, patch)
      if (batch.updates.length) count(form === "whole" ? "batch whole" : "batch compact", "desk")
      if (patch) {
        count("batch base-patched", "desk")
        if (patch.from > heldStart) count("base patch after a loaded prefix", "desk")
      }
      if (batch.base !== undefined || batch.baseCoveredBlocks !== undefined)
        count(`coverage ${batch.baseCoveredBlocks === undefined ? "still" : "moving"} × ${(expected.base?.start ?? 0) > 0 ? "a loaded base suffix" : "the whole base"}`, "desk")
    }
    if (batch.requests || run.answers.length !== read) unheld()
    read = run.answers.length
    if (!run.compare(`batch ${index + 1} (steps ${indexes[0]! + 1}–${indexes.at(-1)! + 1})`, expected, captured, committed(), pending)) return undefined
    for (const at of indexes) for (const family of steps[at]!.families) deskHits.set(family, (deskHits.get(family) ?? 0) + 1)
    const after = holding()
    if (retract) {
      const target = batch.updates[0]?.kind === "retract" ? batch.updates[0].ids[0] : undefined
      const found = retractHolds(retract, target, before, after)
      if (found.length) {
        misses.push(`desk, ${name}, batch ${index + 1}: ${found.join("; ")}`)
        return undefined
      }
      count(retract, "desk")
    }
    if (after.projection) last = { before: before.blocks, projection: after.projection }
    if (release?.after === index && after.projection) {
      const turns = releaseCold(run.id, release.keep(after.projection))
      // The turns residency may let go of, by E: the finished ones of what a fresh projection of E groups.
      const fresh = projectLive(structuredClone({ blocks: expected.blocks, base: expected.base ?? null, baseCoveredBlocks: expected.baseCoveredBlocks, history: expected.history,
        session: expected.session, requests: expected.requests, releasedTurns: expected.releasedTurns }))
      const candidates = historyTurns(fresh.exchanges, expected.blocks, expected.history?.blockStart ?? 0, expected.base?.entries ?? [], expected.base?.start ?? 0, promptAuthors(expected.requests))
      if (!turns.length) misses.push(`desk, ${name}: nothing released`)
      for (const turn of turns)
        if (!candidates.some((each) => isDeepStrictEqual(each, turn))) misses.push(`desk, ${name}: released ${turn.id}, which isn't a finished turn of E`)
      expected = released(expected, turns)
      // A released entry's baseline is its placeholder.
      for (const entry of [...expected.blocks, ...expected.base?.entries ?? []]) if (!captured.has(entry)) captured.set(entry, JSON.stringify(entry))
      if (!turns.length || !run.compare(`released after batch ${index + 1}`, expected, captured, committed(), pending)) return undefined
      const now = holding().projection!
      if (now.exchanges.some((exchange) => exchange.unloaded !== undefined)) count("after release × a placeholder", "desk")
      release.held?.(now, expected, turns)
      last = { before: before.blocks, projection: now }
    }
  }
  if (release?.readBack) {
    const turn = expected.releasedTurns?.[0]
    if (!turn) return undefined
    const reads = run.answers.length
    const ranges = run.ranges.length
    const loading = loadReleasedLiveTurn(run.id, turn.id)
    if (release.readBack === "by range") {
      // The recapture goes out, the host's next batch lands and merges, and the recapture answers as of before it.
      for (let turns = 0; !run.out() && turns < 8; turns++) await run.turn()
      if (!run.out()) misses.push(`desk, ${name}: no recapture went out`)
      const previous = run.host.snapshot
      const batch = advance(run.host, steps, batches.at(-1)!)
      const heard = run.deliver(batch, form, previous)
      const patch = "basePatch" in heard ? heard.basePatch : undefined
      const why = readAgain(expected, batch, patch)
      if (why) misses.push(`desk, ${name}: the batch during the recapture can't merge: ${why}`)
      expected = merged(expected, batch, patch)
    }
    await run.answer(release.readBack === "by range" ? "asked" : "now", false)
    await loading
    // A read whole is E as it answers, unless it's older than what E holds; a range read back goes in E's places for the turn.
    const answered = run.answers.at(-1)
    if (run.answers.length !== reads && answered && answered.revision >= run.host.snapshot.revision) ({ expected, captured } = captureOf(answered))
    // Refused as older, it lends its view where every batch since the last read merged and its page starts no later.
    else if (answered && run.answers.length !== reads && expected.history && answered.history && since <= answered.revision &&
        answered.history.token !== expected.history.token && !(expected.base && (!answered.base || answered.base.start > expected.base.start)))
      expected = { ...expected, history: { ...expected.history, token: answered.history.token } }
    const page = run.ranges.at(-1)
    if (run.ranges.length !== ranges && page) {
      if (!expected.releasedTurns?.some((each) => each.id === turn.id)) misses.push(`desk, ${name}: read ${turn.id} back where E holds it whole`)
      else expected = readBack(expected, turn, page)
      for (const entry of [...expected.blocks, ...expected.base?.entries ?? []]) if (!captured.has(entry)) captured.set(entry, JSON.stringify(entry))
    }
    if (!run.compare(`${turn.id} read back`, expected, captured, committed(), pending)) return undefined
    const held = acpStore.get().conversations[run.id]
    const drawn = holding().projection?.exchanges.find((exchange) => exchange.id === turn.id)
    if (held?.kind === "live" && !held.releasedTurns?.some((each) => each.id === turn.id) && drawn && drawn.unloaded === undefined && run.ranges.length !== ranges)
      count("after release × a turn read back", "desk")
  }
  return last
}

for (const seed of SEEDS) for (const partition of PARTITIONS) for (const form of FORMS) await deskTrack(seed, partition, form)
console.log(`desk track: ${desk.conversations} of ${SEEDS.length * PARTITIONS.length * FORMS.length} conversations whole, ${desk.compared} committed steps compared, ${desk.reads} reads, ${desk.previews} previewed calls`)

/*
 * Scripted cells. A turn answered, then the shapes the random streams reach only by chance: a prompt and a provider's
 * turn opening together in either order, cut before the answer or between them; and the newest exchange's owner (a
 * prompt, a provider's opener, or the lead before any prompt) with none, one or two direct notes after it.
 */
function scripted(updates: (LiveUpdate | Omit<Step, "families"> & { families?: Family[] })[]): Step[] {
  return updates.map((each) => ("kind" in each
    ? { updates: [LiveUpdateSchema.parse(JSON.parse(JSON.stringify(each)))], families: [] }
    : { families: [], ...each, updates: each.updates.map((update) => LiveUpdateSchema.parse(JSON.parse(JSON.stringify(update)))) }))
}
const asked = (id: string, text: string, requests: LiveRequest[]): Omit<Step, "families"> =>
  ({ updates: [{ kind: "user", requestId: id, text }], requests: [...requests, { id, text, attachments: [], status: "dispatching" }], status: "running" })
const first: LiveRequest = { id: "q0", text: "Read the notes", attachments: [], status: "completed" }
const answeredTurn = [asked("q0", "Read the notes", []), { kind: "text", id: "a0", text: "Read." } as const, { updates: [], requests: [first], status: "ready" as const }]
const providerTurn = { kind: "provider-turn", reason: "Background command finished" } as const
const directNote = (n: number) => ({ kind: "event", label: "Sent to the person", direct: { to: "person", fin: "00000000-0000-4000-8000-000000000001", request: `direct-${n}`, received: "Check the date", delivery: "turn", at: 1_800_000_000_000 + n } }) as const

/** Both tracks over `steps`; the desk's batches each one step, but for `together`, the indexes it carries as one. */
async function bothTracks(name: string, steps: Step[], together: number[][] = []): Promise<Held[]> {
  reducerOver(name, steps)
  const joined = new Set(together.flat())
  const batches = [...steps.keys()].filter((at) => !joined.has(at)).map((at) => [at])
  for (const group of together) batches.push(group)
  batches.sort((left, right) => left[0]! - right[0]!)
  const held: Held[] = []
  for (const form of FORMS) {
    const last = await deskOver(`${name}, ${form}`, steps, batches, 0, form)
    if (last) held.push(last)
  }
  return held
}

for (const order of ["up", "pu"] as const)
  for (const split of ["before the answer", "between the openers"] as const) {
    const openers = order === "up" ? [asked("fu", "Fix the date", [first]), providerTurn] : [providerTurn, asked("fu", "Fix the date", [first])]
    const steps = scripted([...answeredTurn, ...openers, { kind: "text", id: "ft", text: "Fixed." }])
    const at = answeredTurn.length
    const together = split === "before the answer" ? [[at, at + 1]] : [[at + 1, at + 2]]
    for (const held of await bothTracks(`fold ${order}, ${split}`, steps, together)) {
      // What the desk held as the last batch came: both openers, or the first; and which came first.
      const opened = held.before.filter(isTurnStart).slice(1)
      const heldSplit = opened.length === 2 ? "before the answer" : opened.length === 1 ? "between the openers" : undefined
      const heldOrder = opened[0]?.type === "user" ? "up" : opened[0]?.type === "provider-turn" ? "pu" : undefined
      if (heldSplit && heldOrder) count(`fold ${heldOrder} × ${heldSplit}`, "desk")
    }
  }

for (const owner of ["prompt", "opener", "lead"] as const)
  for (const directs of [0, 1, 2] as const) {
    const opening = owner === "prompt" ? [...answeredTurn, asked("q2", "Check the date", [first])] : owner === "opener" ? [...answeredTurn, providerTurn] : []
    const steps = scripted([...opening, { kind: "text", id: "o1", text: "Checked." }, ...Array.from({ length: directs }, (_, n) => directNote(n))])
    for (const held of await bothTracks(`owner ${owner}, ${directs} directs`, steps)) {
      const { exchanges } = held.projection
      const trailing = exchanges.length - 1 - exchanges.findLastIndex((exchange) => !exchange.direct)
      const newest = exchanges.findLast((exchange) => !exchange.direct)
      const heldOwner = newest?.prompt ? "prompt" : newest?.opener ? "opener" : newest ? "lead" : undefined
      const heldDirects = ([0, 1, 2] as const).find((each) => each === trailing)
      if (heldOwner && heldDirects !== undefined) count(`owner ${heldOwner} × ${heldDirects} trailing directs`, "desk")
    }
  }

/*
 * Saved history. A conversation whose record holds earlier turns: a few, which the window's page holds whole, or 180,
 * whose newest the window's page holds. Each live turn ends with its record read back: the page with the turn's
 * entries, the live blocks it covers, and its prompt's receipt naming the saved prompt. Then the record rewrites an
 * entry it holds, which moves no coverage. Heard whole, compact, and with its page as what changed.
 */
const savedRef = { harness: "codex", nativeId: "native-1", path: "/records/rollout.jsonl", bytes: 1, updatedAt: "2026-12-23T00:00:00Z" }
function pageOf(entries: Entry[], bytes: number): ThreadPage {
  const kept = entries.slice(-510).map((entry) => structuredClone(entry))
  return { ref: { ...savedRef, bytes }, entries: kept, start: entries.length - kept.length, total: entries.length, hasEarlier: entries.length > 510 }
}
const savedTurn = (n: number): Entry[] => [
  { type: "user", id: `u${n}`, text: `Look at part ${n}` },
  // A long call, its output as its record kept it: the first lines, and how long it was.
  ...n % 4 === 1 ? [{ type: "tool" as const, id: `sc${n}`, title: "Read", toolKind: "read", status: "completed", input: "{}", output: "line\n".repeat(40), outputLength: 15_000 }] : [],
  { type: "text", id: `a${n}`, text: `Part ${n} is done.` },
]
const receipt = (request: LiveRequest, messageId: string): LiveRequest => ({ ...request, status: "completed",
  nativePrompt: { provider: "codex", nativeId: "native-1", path: savedRef.path, messageId, attemptId: `${request.id}-attempt`, bindingId: "binding" },
  nativeDelivery: { attemptId: `${request.id}-attempt`, bindingId: "binding", ownerEpoch: FIRST_START, evidence: { kind: "accepted", source: "native-echo", referenceId: messageId } } })

function savedConversation(turns: number) {
  const saved = Array.from({ length: turns }, (_, n) => savedTurn(n)).flat()
  const base = pageOf(saved, 1)
  const steps: Step[] = []
  let requests: LiveRequest[] = []
  let entries = saved
  for (let n = 0; n < 3; n++) {
    const id = `lr${n}`
    const text = `Look at live part ${n}`
    requests = [...requests, { id, text, attachments: [], status: "dispatching" }]
    steps.push(...scripted([{ updates: [{ kind: "user", requestId: id, text }], requests, status: "running", families: ["prompt"] }, { kind: "text", id: `la${n}`, text: "Looking." }]))
    steps.push(...scripted([{ kind: "text", id: `la${n}`, text: " Done." }]))
    entries = [...entries, { type: "user", id: `lu${n}`, text }, { type: "text", id: `la${n}`, text: "Looking. Done." }]
    requests = requests.map((request) => (request.id === id ? receipt(request, `lu${n}`) : request))
    const covered = steps.flatMap((step) => step.updates).length
    steps.push({ updates: [], requests, status: "ready", base: pageOf(entries, 100 + n), covered: reduceLiveUpdates([], steps.flatMap((step) => step.updates)).length || covered, families: ["receipt", "status"] })
  }
  // The record rewrites an entry it holds, a call's result read back: the page moves, its coverage doesn't.
  const rewritten = entries.map((entry, at) => (at === entries.length - 2 ? { ...entry, text: "Looked again." } : entry))
  steps.push({ updates: [], base: pageOf(rewritten, 200), families: [] })
  steps.push(...scripted([{ kind: "text", id: "after", text: "One more thing." }]))
  return { steps, base }
}

for (const turns of [3, 180]) {
  const { steps, base } = savedConversation(turns)
  reducerOver(`saved ${turns}`, [{ updates: [], base, covered: 0, families: [] }, ...steps])
  reducerOver(`saved ${turns}, no view`, [{ updates: [], base, covered: 0, families: [] }, ...steps], true)
  for (const form of [...FORMS, "patched"] as const)
    await deskOver(`saved ${turns}, ${form}`, [{ updates: [], base, covered: 0, families: [] }, ...steps], [...steps.keys(), steps.length].map((at) => [at]), 1, form)
}

/*
 * Seams. What a prompt takes from the exchange before it (the setup notes it ends with, or a provider's turn nothing
 * answered, which it folds), where the saved history ends: before both, between them, or after the prompt with its
 * answer live.
 */
const setupNote = { kind: "event", label: "MCP server one failed to start", setup: true } as const
const savedOf = (kind: "setup" | "fold" | "none", withPrompt: boolean): Entry[] => [
  { type: "user", id: "u1", text: "Read the notes" }, { type: "text", id: "a1", text: "Read." },
  ...kind === "setup" ? [{ type: "event" as const, id: "s1", label: setupNote.label, setup: true }] : kind === "fold" ? [{ type: "provider-turn" as const, id: "p1", reason: providerTurn.reason }] : [],
  ...withPrompt ? [{ type: "user" as const, id: "u2", text: "Fix the date" }] : [],
]
for (const kind of ["setup", "fold", "none"] as const)
  for (const seam of ["all live", "owner live", "answer live"] as const) {
    if (kind === "none" && seam === "owner live") continue
    const asks1 = asked("q1", "Read the notes", [])
    const done1: LiveRequest = { id: "q1", text: "Read the notes", attachments: [], status: "completed" }
    const before = scripted([asks1, { kind: "text", id: "a1", text: "Read." }, { updates: [], requests: [done1], status: "ready" }, ...kind === "setup" ? [setupNote] : kind === "fold" ? [providerTurn] : []])
    const prompt = scripted([asked("q2", "Fix the date", [done1])])
    const answer = scripted([{ kind: "text", id: "a2", text: "Fixed." }])
    const coveredSteps = seam === "all live" ? [] : seam === "owner live" ? before : [...before, ...prompt]
    const covered = reduceLiveUpdates([], coveredSteps.flatMap((step) => step.updates)).length
    const page: Step[] = seam === "all live" ? [] : [{ updates: [], base: pageOf(savedOf(kind, seam === "answer live"), 1), covered, families: [] }]
    const steps = seam === "answer live" ? [...before, ...prompt, ...page, ...answer] : seam === "owner live" ? [...before, ...page, ...prompt, ...answer] : [...before, ...prompt, ...answer]
    const opensAt = seam === "all live" ? 0 : steps.indexOf(page[0]!) + 1
    reducerOver(`seam ${kind}, ${seam}`, steps)
    for (const form of FORMS) {
      const held = await deskOver(`seam ${kind}, ${seam}, ${form}`, steps, steps.map((_, at) => [at]), opensAt, form)
      if (!held) continue
      const owner = held.projection.exchanges.findLast((exchange) => !exchange.direct)
      if (!owner?.prompt) continue
      const note = owner.system.find(({ message }) => message.note?.setup || message.opensTurn)
      const moved = !note ? "no move" : note.message.note?.setup ? "opening from the predecessor" : "folded from the predecessor"
      const live = (id: string | undefined) => id?.startsWith("acp-") === true
      const heldSeam = live(owner.prompt.id)
        ? note && !live(note.message.id) ? "predecessor saved and owner live" : "all live"
        : owner.response.some((message) => live(message.id)) ? moved === "no move" ? "owner saved with a live answer" : "both saved with a live answer" : undefined
      if (heldSeam) {
        const cell = CELLS.find((each) => each === `${moved} × ${heldSeam}`)
        if (cell) count(cell, "desk")
      }
    }
  }

/*
 * Releases. The window lets go of finished turns the pane doesn't read (live-residency); what it keeps draws as it did,
 * what it let go of draws as a placeholder, and a turn read back draws whole again. A predecessor let go of before its
 * successor's answer gives that successor no setup to take: its trailing note is empty text now.
 */
{
  const done1: LiveRequest = { id: "q1", text: "Read the notes", attachments: [], status: "completed" }
  const steps = scripted([asked("q1", "Read the notes", []), { kind: "text", id: "a1", text: "Read." }, { updates: [], requests: [done1], status: "ready" }, setupNote,
    asked("q2", "Fix the date", [done1]), { kind: "text", id: "a2", text: "Fixed." }])
  for (const form of FORMS) {
    const held = await deskOver(`released predecessor, ${form}`, steps, steps.map((_, at) => [at]), 0, form,
      { after: 4, keep: (projection) => [projection.exchanges.at(-1)!.id] })
    const exchanges = held?.projection.exchanges.filter((exchange) => !exchange.direct) ?? []
    const owner = exchanges.at(-1)
    if (exchanges.at(-2)?.unloaded !== undefined && owner?.prompt && !owner.system.some(({ message }) => message.note?.setup)) count("released predecessor", "desk")
  }
}
{
  // A long call kept in the record, and one the host streamed: a page carries each as its head.
  const long = "line of output\n".repeat(400)
  const saved: Entry[] = [
    ...savedTurn(0),
    { type: "user", id: "u-long", text: "Read the log" },
    { type: "tool", id: "sc-long", title: "Read", toolKind: "read", status: "completed", input: "{}", output: long },
    { type: "text", id: "a-long", text: "Read it." },
    ...savedTurn(2),
  ]
  const steps: Step[] = [{ updates: [], base: pageOf(saved, 1), covered: 0, families: [] }]
  let requests: LiveRequest[] = []
  for (const [n, call] of [false, true, false, false].entries()) {
    const id = `lr${n}`
    requests = [...requests, { id, text: `Look at live part ${n}`, attachments: [], status: "dispatching" }]
    steps.push(...scripted([asked(id, `Look at live part ${n}`, requests.slice(0, -1)),
      ...call ? [{ kind: "tool", id: `lt${n}`, title: "Read", toolKind: "read", status: "completed", input: "{}", output: long } as const] : [],
      { kind: "text", id: `la${n}`, text: "Looked." }]))
    requests = requests.map((request) => (request.id === id ? { ...request, status: "completed" } : request))
    steps.push({ updates: [], requests, status: "ready", families: [] })
  }
  steps.push(...scripted([asked("lr4", "Look once more", requests), { kind: "text", id: "la4", text: "Looking." }, { kind: "text", id: "la4", text: " Done." }]))
  // The exchanges whose calls a page carries as their heads, and the newest.
  const keep = (projection: LiveProjection) => [projection.exchanges.at(-1)!.id, ...projection.exchanges.filter((exchange) =>
    [...exchange.response, ...exchange.system.map(({ message }) => message)].some((message) => message.blocks.some((block) => block.type === "toolResult" && block.rest))).map((exchange) => exchange.id)]
  const kept = (projection: LiveProjection, expected: Expected) => {
    for (const exchange of projection.exchanges) {
      if (exchange.unloaded !== undefined) continue
      for (const message of [...exchange.response, ...exchange.system.map(({ message: each }) => each)])
        for (const block of message.blocks) {
          if (block.type !== "toolResult" || !block.rest || !("live" in block.rest)) continue
          const at = block.rest.live.at
          const entry = at.kind === "base" ? expected.base?.entries.find((each) => each.id === at.id) : expected.blocks[at.index - (expected.history?.blockStart ?? 0)]
          if (entry?.type !== "tool" || !entry.historyVersion) continue
          if (at.kind === "base" && entry.contentOmitted) count("after release × a saved call's head", "desk")
          if (at.kind !== "base" && entry.historyRest) count("after release × a live preview", "desk")
        }
    }
  }
  // Opened once the host holds the calls, so its read carries both as heads; let go of after the newest turn's first text.
  for (const form of FORMS)
    for (const readBack of ["whole", "by range"] as const)
      await deskOver(`released turns, ${form}, read back ${readBack}`, steps, steps.map((_, at) => [at]), steps.length - 2, form, { after: 0, keep, readBack, held: kept })
}

const RESTS = ["live", "saved, under the view", "saved, no token"]
if (misses.length) console.error(`These didn't hold:\n${misses.join("\n")}`)
console.log("required cells, by track:")
for (const [cell, { reducer, desk: held }] of cells) console.log(`  ${cell.padEnd(44)} reducer ${String(reducer).padStart(4)}  desk ${String(held).padStart(4)}`)
const unhit = [...cells].filter(([, { desk: held }]) => held === 0).map(([cell]) => cell)
assert.deepEqual(unhit, [], `No conversation held these cells: ${unhit.join(", ")}`)
const unresolved = RESTS.filter((kind) => !restKinds.has(kind))
assert.deepEqual(unresolved, [], `No rest address of these kinds was resolved: ${unresolved.join(", ")}`)
const deskMissing = [...deskHits].filter(([, count]) => count === 0).map(([family]) => family)
assert.deepEqual(deskMissing, [], `The desk track sent none of these families: ${deskMissing.join(", ")}`)

/*
 * Recovery schedules. Each opens a seed's conversation halfway and then delivers its next batches out of the order the
 * host wrote them: one dropped, late, behind a read that's out, or of another start. E follows the desk's rules for
 * them, written here from live-recovery's: a batch at or before the revision held is past; the next one merges; one
 * past it, or one that can't merge, waits and the conversation is read again; an accepted read is E, and what waited
 * is then delivered again in the order it came; a read older than what's held is refused, and leaves E as it was but
 * for the view, which it takes when every batch since the last read merged in order (`takeView`).
 */
const RECOVERIES = [
  "dropped patch then read", "read ahead of the trigger", "late batch after recovery", "buffered replay in arrival order",
  "a hole inside the buffer", "a rejected stale read then a fresh one", "history change", "carriesBase change", "another epoch",
  "retries capped per waiting batch", "a superseded read and the read it chains",
] as const
type Recovery = (typeof RECOVERIES)[number]
const recovered = new Map<Recovery, number>(RECOVERIES.map((recovery) => [recovery, 0]))

/** The expected desk under a schedule: E, what it captured, the revision it holds, and what waits behind a read. */
function expectedDesk(answer: LiveSnapshot) {
  let { expected, captured } = captureOf(answer)
  let committed = { epoch: answer.epoch ?? FIRST_START, revision: answer.revision }
  let since = answer.revision
  const waiting: LiveBatch[] = []
  let reading = false
  /** A batch delivered, by the rules; whether it asks for a read. */
  const take = (batch: LiveBatch): void => {
    const epoch = batch.epoch ?? committed.epoch
    if (epoch === committed.epoch && batch.revision <= committed.revision) return
    const mergeable = epoch === committed.epoch && batch.revision === committed.revision + 1 && !batch.historyChanged && batch.base === undefined && !readAgain(expected, batch)
    if (mergeable) {
      expected = merged(expected, batch)
      committed = { epoch, revision: batch.revision }
      return
    }
    waiting.push(batch)
    reading = true
  }
  /** A read answered with `answer`. */
  const read = (answer: LiveSnapshot): void => {
    reading = false
    const epoch = answer.epoch ?? committed.epoch
    if (epoch === committed.epoch && answer.revision < committed.revision) {
      // Refused; it lends its view where every batch since the last accepted read merged.
      if (expected.history && answer.history && since <= answer.revision && answer.history.token !== expected.history.token)
        expected = { ...expected, history: { ...expected.history, token: answer.history.token } }
      return
    }
    ;({ expected, captured } = captureOf(answer))
    committed = { epoch, revision: answer.revision }
    since = answer.revision
    const again = waiting.splice(0).filter((batch) => (batch.epoch ?? epoch) === epoch || olderThan(epoch, batch.epoch))
    for (const batch of again) take(batch)
  }
  return { take, read, now: () => ({ expected, captured, committed, reading }) }
}

/** Whether a batch of start `batch` goes on after a read of start `held`: a newer start of the same host. */
function olderThan(held: string, batch: string | undefined): boolean {
  return held === FIRST_START && batch === NEXT_START
}

/** One schedule over one seed. */
async function recovery(seed: number, schedule: Recovery, form: (typeof FORMS)[number]): Promise<void> {
  const steps = rawStream(seed)
  const batches = batchesOf(steps, "each", seed)
  const run = deskRun(`seed ${seed}, ${schedule}, ${form}`)
  const half = Math.floor(batches.length / 2)
  for (const indexes of batches.slice(0, half)) advance(run.host, steps, indexes)
  run.open()
  await run.answer()
  const model = expectedDesk(run.answers.at(-1)!)
  let answered = run.answers.length
  let made = half
  let settled = 0
  const check = (step: string) => {
    const now = model.now()
    return run.compare(step, now.expected, now.captured, now.committed)
  }
  if (!check("opened")) return
  /** The host's next batch, with what the schedule changes of it; delivered or not. */
  const write = (change: Partial<LiveBatch> = {}) => {
    const before = run.host.snapshot
    const indexes = batches[made++]
    const batch = { ...(indexes ? advance(run.host, steps, indexes) : advance(run.host, steps, [])), ...change }
    if (change.base !== undefined) run.host.snapshot = { ...run.host.snapshot, base: change.base }
    return { batch, before }
  }
  const send = ({ batch, before }: ReturnType<typeof write>) => {
    run.deliver(batch, form, before)
    model.take(batch)
  }
  /** Every read out answered as of `when`, each one E reads, and what that left committed. */
  const settle = async (when: "asked" | "now" | LiveSnapshot = "now") => {
    const before = run.answers.length + run.unchanged()
    await run.answer(when)
    for (const answer of run.answers.slice(answered)) model.read(answer)
    answered = run.answers.length
    settled++
    if (!model.now().reading) check(`settled ${settled}`)
    return run.answers.length + run.unchanged() - before
  }
  /** Delivered without letting its read go: the read stays out until `settle`. */
  const hold = async () => {
    await run.turn()
  }
  let hit = false
  if (schedule === "dropped patch then read") {
    write()
    send(write())
    hit = (await settle()) === 1
  } else if (schedule === "read ahead of the trigger") {
    write()
    send(write())
    await hold()
    const late = [write(), write()]
    hit = (await settle("now")) === 1
    for (const each of late) send(each)
    await settle()
  } else if (schedule === "late batch after recovery") {
    const dropped = write()
    send(write())
    await settle()
    send(dropped)
    hit = (await settle()) === 0
  } else if (schedule === "buffered replay in arrival order") {
    write()
    send(write())
    await hold()
    send(write())
    send(write())
    hit = (await settle("asked")) === 1 && run.host.snapshot.revision === model.now().committed.revision
  } else if (schedule === "a hole inside the buffer") {
    write()
    send(write())
    await hold()
    write()
    send(write())
    hit = (await settle("asked")) === 2
  } else if (schedule === "a rejected stale read then a fresh one") {
    const old = run.host.snapshot
    send(write())
    send(write())
    await settle()
    void hydrateLive(run.id)
    const refused = await settle(old)
    void hydrateLive(run.id)
    hit = refused === 1 && (await settle()) === 1
  } else if (schedule === "history change") {
    send(write({ historyChanged: true }))
    hit = (await settle()) === 1
  } else if (schedule === "carriesBase change") {
    const base = { ref: { harness: "codex", nativeId: "native-1", path: "/records/rollout.jsonl", bytes: 10, updatedAt: "2026-12-23T00:00:10Z" },
      entries: [{ type: "user" as const, id: "saved-1", text: "Earlier" }], start: 0, total: 1, hasEarlier: false }
    send(write({ base }))
    hit = (await settle()) === 1
  } else if (schedule === "retries capped per waiting batch") {
    // A host that answers behind the batch the desk waits on, again and again: the desk asks once and five times more,
    // then says it's waiting and stops. A batch it hears after asks again, as many times at most.
    const old = run.host.snapshot
    write()
    send(write())
    const first = await settle(old)
    const waiting = liveFailure(run.id) !== undefined
    send(write())
    const second = await settle(old)
    hit = first === 6 && waiting && second >= 1 && second <= 6
  } else if (schedule === "a superseded read and the read it chains") {
    // The owner reconnects while a read is out: that read's answer can't say what the new connection holds, so it reads
    // again once that one settles, and both are let go.
    write()
    send(write())
    await hold()
    const reconnected = refreshReconnectedOwner(run.id)
    hit = (await settle()) === 2 && (await reconnected)
  } else {
    // The host starts again: its numbering starts over under a newer start.
    run.host.snapshot = { ...run.host.snapshot, epoch: NEXT_START, revision: 0 }
    send(write({ epoch: NEXT_START }))
    hit = (await settle()) === 1
    send(write({ epoch: NEXT_START }))
    await settle()
  }
  // Then the rest of its batches, in order.
  while (made < batches.length) {
    send(write(run.host.snapshot.epoch === NEXT_START ? { epoch: NEXT_START } : {}))
    await settle()
  }
  if (model.now().reading) misses.push(`desk, seed ${seed}, ${schedule}, ${form}: E still waits on a read`)
  if (check("after the schedule") && hit) recovered.set(schedule, (recovered.get(schedule) ?? 0) + 1)
}

const RECOVERY_SEEDS = SEEDS.slice(0, 8)
for (const seed of RECOVERY_SEEDS) for (const schedule of RECOVERIES) for (const form of FORMS) await recovery(seed, schedule, form)
mock.timers.reset()
console.log("recovery schedules, conversations each went as its schedule says:")
for (const [schedule, count] of recovered) console.log(`  ${schedule.padEnd(40)} ${count} of ${RECOVERY_SEEDS.length * FORMS.length}`)
const unrecovered = [...recovered].filter(([, count]) => count === 0).map(([schedule]) => schedule)
assert.deepEqual(unrecovered, [], `No conversation went as these schedules say: ${unrecovered.join(", ")}`)

console.log(`reducer track, ${SEEDS.length} seeds; steps by family:`)
for (const [family, count] of hits) console.log(`  ${family.padEnd(16)} ${count}`)
const missing = [...hits].filter(([, count]) => count === 0).map(([family]) => family)
assert.deepEqual(missing, [], `No seed sent these families: ${missing.join(", ")}`)
assert.deepEqual(misses, [], `These didn't hold:\n${misses.join("\n")}`)
console.log("projection gate: every step of every seed projects as a fresh projection of its truth does")
