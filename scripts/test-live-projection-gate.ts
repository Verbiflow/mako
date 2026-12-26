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
import { changedEntryStart, LiveUpdateSchema, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { compactLiveBatch, type LiveBatch, type LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { auditId } from "./performance-audit-fixtures"
import { continueTurnPrompt } from "@mako/host/contracts/turn-continuation"
import { projectLive, type LiveProjection } from "../src/state/live-projection"
import { toExchanges } from "../src/lib/exchanges"
import { releasedExchanges } from "../src/state/transcript-residency"
import type { PendingPrompt } from "../src/state/prompt-delivery"

type LiveRequest = LiveSnapshot["requests"][number]
type Status = LiveSnapshot["session"]["status"]
type ProjectionInput = Parameters<typeof projectLive>[0]

/** The families a stream is made of, each counted where a step sends it. */
const FAMILIES = [
  "prompt", "unnamed prompt", "steer", "continuation", "provider", "provider turn", "opener", "setup note",
  "direct", "text", "phase", "replace", "thinking", "plan", "proposed plan", "event amended", "tool", "long output",
  "edit", "retract", "limit", "move", "status", "harness", "request status", "pending prompt",
] as const
type Family = (typeof FAMILIES)[number]

/** What one raw step sends: its updates, and what it sets of the session, the requests and the outbox. */
interface Step {
  updates: LiveUpdate[]
  status?: Status
  harness?: string
  requests?: LiveRequest[]
  pending?: PendingPrompt[]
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
        const target = withdrawable.length && chance(0.6) ? pick(withdrawable) : owner && chance(0.5) ? owner : `gone${count++}`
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
  for (const step of steps) {
    status = step.status ?? status
    harness = step.harness ?? harness
    requests = step.requests ?? requests
    pending = step.pending ?? pending
  }
  return { input: viewOf(blocks, status, harness, requests), pending }
}

function viewOf(blocks: Entry[], status: Status, harness: string, requests: LiveRequest[]): ProjectionInput {
  return {
    blocks,
    base: null,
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
function misnamedCalls(projection: LiveProjection, blocks: Entry[], blockStart: number): string[] {
  const expected = blocks.flatMap((block, at) => (block.type === "tool" && block.id !== undefined ? [`${at + blockStart}:${block.id}`] : []))
  const calls = projection.messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])))
  const results = projection.messages.flatMap((message) => message.blocks.flatMap((block) => (block.type === "toolResult" && block.id !== undefined ? [block.id] : [])))
  const found: string[] = []
  if (!isDeepStrictEqual(calls, expected)) found.push(`call ids ${JSON.stringify(calls)}, the blocks' ${JSON.stringify(expected)}`)
  const named = new Set(calls)
  const unpaired = results.filter((id) => !named.has(id) && !id.startsWith("plan-"))
  if (unpaired.length) found.push(`results with no call: ${unpaired.join(", ")}`)
  return found
}

/** The reducer track over one seed. */
function reducerTrack(seed: number): void {
  const steps = rawStream(seed)
  let blocks: Entry[] = []
  let status: Status = "ready"
  let harness = "codex"
  let requests: LiveRequest[] = []
  let pending: PendingPrompt[] | undefined
  let projection: LiveProjection | undefined
  for (const [at, step] of steps.entries()) {
    for (const family of step.families) hits.set(family, (hits.get(family) ?? 0) + 1)
    blocks = step.updates.length ? reduceLiveUpdates(blocks, step.updates) : blocks
    status = step.status ?? status
    harness = step.harness ?? harness
    requests = step.requests ?? requests
    pending = step.pending ?? pending
    const truth = truthAfter(steps.slice(0, at + 1))
    const found = differ("blocks", blocks, truth.input.blocks)
    projection = projectLive(viewOf(blocks, status, harness, requests), projection, pending)
    const fresh = projectLive(structuredClone(truth.input), undefined, structuredClone(truth.pending))
    for (const field of ["messages", "exchanges", "plan", "files"] as const) found.push(...differ(field, projection[field], fresh[field]))
    if (!isDeepStrictEqual(projection.exchanges, releasedExchanges(toExchanges(projection.messages), undefined)))
      found.push("exchanges as grouping its messages again makes them")
    found.push(...misnamedCalls(projection, blocks, 0))
    if (found.length) {
      misses.push(`seed ${seed}, step ${at + 1} of ${steps.length} (${step.families.join(", ")}): ${found.join("; ")}`)
      return
    }
  }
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
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive, readingLive } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingLive, readingLive)
const { applyLiveBatch, hydrateLive } = await import("../src/state/live-recovery")
installMockBridge()
mock.timers.enable({ apis: ["setTimeout"] })

const PARTITIONS = ["each", "seeded", "all in one", "at prompts", "before answers"] as const
type Partition = (typeof PARTITIONS)[number]
const FORMS = ["whole", "compact"] as const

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
  for (const at of indexes) {
    status = steps[at]!.status ?? status
    harness = steps[at]!.harness ?? harness
    requests = steps[at]!.requests ?? requests
  }
  const blocks = updates.length ? reduceLiveUpdates(before.blocks, updates) : before.blocks
  const revision = before.revision + 1
  host.snapshot = { ...before, revision, blocks, requests, session: { ...before.session, status, harness } }
  const sessionChanges = {
    ...status !== before.session.status && { status },
    ...harness !== before.session.harness && { harness },
  }
  return {
    id: before.session.id,
    revision,
    epoch: "e1",
    updates,
    ...blocks !== before.blocks && { changedFrom: changedEntryStart(before.blocks, blocks), blockCount: blocks.length },
    ...Object.keys(sessionChanges).length && { sessionChanges },
    ...requests !== before.requests && { requests },
  }
}

/** What the desk is expected to hold: the transport fields, as a read or the host's batches make them. */
type Expected = Pick<LiveSnapshot, "blocks" | "base" | "baseCoveredBlocks" | "history" | "requests" | "session">

/** E after a batch merged in place: its updates reduced onto E, its block count the history's end (live-recovery). */
function merged(expected: Expected, batch: LiveBatch): Expected {
  const blocks = batch.updates.length ? reduceLiveUpdates(expected.blocks, batch.updates) : expected.blocks
  return {
    ...expected,
    blocks,
    history: expected.history && { ...expected.history, blockEnd: batch.blockCount ?? expected.history.blockStart + blocks.length },
    requests: batch.requests ?? expected.requests,
    session: { ...expected.session, ...batch.sessionChanges },
  }
}

/** Whether the desk must read `batch`'s conversation again rather than merge it, by the rules it reads them by. */
function readAgain(expected: Expected, batch: LiveBatch): string | undefined {
  if (batch.changedFrom !== undefined && expected.history && batch.changedFrom < expected.history.blockStart) return "a change before the window"
  const previewed = new Set(expected.blocks.flatMap((block) => (block.type === "tool" && block.historyRest ? [block.id] : [])))
  if (batch.updates.some((update) => update.kind === "tool-update" && previewed.has(update.id))) return "an update to a call held as a preview"
  return undefined
}

/** Where each rest address the projection holds leads: to E's entry at that place, with that rest, under E's view. */
function misplacedRests(projection: LiveProjection, expected: Expected): string[] {
  const found: string[] = []
  for (const message of projection.messages)
    for (const block of message.blocks) {
      if (block.type !== "toolResult" || !block.rest) continue
      const { rest } = block
      if (!("live" in rest)) {
        found.push(`a rest with no view: ${JSON.stringify(rest)}`)
        continue
      }
      if (rest.live.token !== expected.history?.token) found.push(`a rest under view ${rest.live.token}, E's ${expected.history?.token}`)
      const at = rest.live.at
      const entry = at.kind === "live" ? expected.blocks[at.index - (expected.history?.blockStart ?? 0)] : undefined
      const named = block.id?.slice(block.id.indexOf(":") + 1)
      if (entry?.type !== "tool" || entry.id !== named || !entry.historyRest || entry.historyRest.length !== rest.length)
        found.push(`a rest at ${JSON.stringify(at)} names no previewed call ${named} there`)
    }
  return found
}

const desk = { conversations: 0, reads: 0, previews: 0, compared: 0 }
let conversation = 0

/** One seed's conversation, cut one way, heard in one form. */
async function deskTrack(seed: number, partition: Partition, form: (typeof FORMS)[number]): Promise<void> {
  const steps = rawStream(seed)
  const batches = batchesOf(steps, partition, seed)
  const id = auditId(20_000 + conversation++)
  const name = `seed ${seed}, ${partition}, ${form}`
  const session = { id, harness: "codex", nativeId: "native-1", cwd: "/fixture", title: "Fixture", status: "ready" as const, connection: "connected" as const, modes: [], currentMode: null, configOptions: [] }
  const host: Host = { snapshot: { session, revision: 1, epoch: "e1", createdAt: 1, base: null, blocks: [], requests: [], permissions: [] } }
  // Opened before its first batch, or halfway, once the host holds calls the reader gives as previews.
  const opensAt = random(seed * 13 + 5)() < 0.5 ? 0 : Math.floor(batches.length / 2)
  for (const indexes of batches.slice(0, opensAt)) advance(host, steps, indexes)

  const reader = new LiveHistoryReader()
  const open: { input: LiveHistoryRead; release: () => Promise<void> }[] = []
  const answers: LiveSnapshot[] = []
  let calls = 0
  const liveRead: MakoBridge["liveRead"] = (_id, input) => {
    calls++
    return new Promise((resolve) => open.push({ input, release: async () => {
      const chunk = await reader.read(id, input, async () => host.snapshot)
      if (input.kind === "snapshot") {
        assert.equal(chunk.next, null, `${name}: a read that fits one part`)
        answers.push(JSON.parse(chunk.data))
      }
      resolve(chunk)
    } }))
  }
  mock.method(getMako(), "liveRead", liveRead)

  /** Until a pass makes no new call and leaves nothing open: every read answered, its queued work run, a retry fired. */
  async function settle(): Promise<string[]> {
    const found: string[] = []
    for (let pass = 0; ; pass++) {
      if (pass === 12) return [...found, "reads still going after 12 passes"]
      const seen = calls
      while (open.length) {
        const read = open.shift()!
        if (read.input.kind === "snapshot") {
          const before = calls
          void hydrateLive(id, true)
          if (calls !== before) found.push("asking again while a read is out read again")
        }
        await read.release()
      }
      await tick()
      mock.timers.tick(8_000)
      await tick()
      if (calls === seen && !open.length) return found
    }
  }

  acpStore.set({ activeKey: id })
  void hydrateLive(id)
  const failures = await settle()
  let expected: Expected | undefined = answers.at(-1)
  let captured = new Map<Entry, string>()
  let read = answers.length
  const capture = () => {
    expected = structuredClone(answers.at(-1)!)
    captured = new Map(expected.blocks.map((block) => [block, JSON.stringify(block)]))
    read = answers.length
    desk.reads++
    desk.previews += expected.blocks.filter((block) => block.type === "tool" && block.historyRest).length
  }
  if (expected) capture()

  const compare = (step: string): boolean => {
    const found = failures.splice(0)
    const held = acpStore.get().conversations[id]
    if (!expected) found.push("never read")
    else if (held?.kind !== "live" || !held.hydrated) found.push("not hydrated")
    else {
      if (held.revision !== host.snapshot.revision || held.epoch !== "e1") found.push(`not committed: at ${held.epoch} ${held.revision}, the host at e1 ${host.snapshot.revision}`)
      const transport = (value: { blocks: Entry[]; base?: Expected["base"]; baseCoveredBlocks?: number; history?: Expected["history"]; requests?: readonly LiveRequest[] }) => JSON.parse(JSON.stringify({ blocks: value.blocks, base: value.base ?? null, baseCoveredBlocks: value.baseCoveredBlocks, history: value.history, requests: value.requests }))
      if (!isDeepStrictEqual(transport(held), transport(expected))) found.push("transport")
      for (const block of expected.blocks) {
        const was = captured.get(block)
        if (was !== undefined && was !== JSON.stringify(block)) found.push(`a captured entry changed in place: ${was.slice(0, 80)}`)
      }
      const input = { blocks: expected.blocks, base: expected.base ?? null, baseCoveredBlocks: expected.baseCoveredBlocks, history: expected.history,
        session: { status: expected.session.status, harness: expected.session.harness }, requests: expected.requests }
      const fresh = projectLive(structuredClone(input), undefined, held.pendingPrompts)
      if (!held.projection) found.push("nothing drawn")
      else {
        for (const field of ["messages", "exchanges", "plan", "files"] as const) found.push(...differ(field, held.projection[field], fresh[field]))
        found.push(...misplacedRests(held.projection, expected))
        found.push(...misnamedCalls(held.projection, expected.blocks, expected.history?.blockStart ?? 0))
      }
    }
    desk.compared++
    if (found.length) misses.push(`desk, ${name}, ${step}: ${[...new Set(found)].join("; ")}`)
    return found.length === 0
  }
  if (!compare("opened")) return

  for (const [index, indexes] of batches.slice(opensAt).entries()) {
    const previous = host.snapshot
    const batch = advance(host, steps, indexes)
    const why = expected && readAgain(expected, batch)
    const heard = form === "whole" ? batch : compactLiveBatch(batch, { blocks: previous.blocks, requests: previous.requests })
    applyLiveBatch(JSON.parse(JSON.stringify(heard)))
    failures.push(...await settle())
    if (why) {
      if (answers.length === read) failures.push(`no read for ${why}`)
      else capture()
    } else {
      if (answers.length !== read) failures.push("read again where it could merge")
      if (expected) expected = merged(expected, batch)
      if (answers.length !== read) capture()
    }
    if (!compare(`batch ${index + 1} (steps ${indexes[0]! + 1}–${indexes.at(-1)! + 1})`)) return
  }
  desk.conversations++
}

for (const seed of SEEDS) for (const partition of PARTITIONS) for (const form of FORMS) await deskTrack(seed, partition, form)
mock.timers.reset()
console.log(`desk track: ${desk.conversations} of ${SEEDS.length * PARTITIONS.length * FORMS.length} conversations whole, ${desk.compared} committed steps compared, ${desk.reads} reads, ${desk.previews} previewed calls`)

console.log(`reducer track, ${SEEDS.length} seeds; steps by family:`)
for (const [family, count] of hits) console.log(`  ${family.padEnd(16)} ${count}`)
const missing = [...hits].filter(([, count]) => count === 0).map(([family]) => family)
assert.deepEqual(missing, [], `No seed sent these families: ${missing.join(", ")}`)
assert.deepEqual(misses, [], `These didn't hold:\n${misses.join("\n")}`)
console.log("projection gate: every step of every seed projects as a fresh projection of its truth does")
