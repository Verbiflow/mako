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
import { LiveUpdateSchema, reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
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

console.log(`reducer track, ${SEEDS.length} seeds; steps by family:`)
for (const [family, count] of hits) console.log(`  ${family.padEnd(16)} ${count}`)
const missing = [...hits].filter(([, count]) => count === 0).map(([family]) => family)
assert.deepEqual(missing, [], `No seed sent these families: ${missing.join(", ")}`)
assert.deepEqual(misses, [], `These didn't hold:\n${misses.join("\n")}`)
console.log("projection gate: every step of every seed projects as a fresh projection of its truth does")
