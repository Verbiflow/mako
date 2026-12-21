import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { HostJobs } from "@mako/host/base/host-jobs"
import { unwatchedWork } from "@mako/host/base/event-loop"
import type { AccessTier } from "@mako/host/contracts/access"
import type { AgentCaller } from "@mako/host/contracts/agents"
import type { MoveTarget, ThreadHandOff } from "@mako/host/contracts/cloud-threads"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import { decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import type { AgentAsk } from "@mako/host/contracts/agent-asks"
import { THREAD_MOVE_TOOL, type ThreadsMoveResult } from "@mako/host/contracts/thread-tools"
import { AgentAskGate } from "@mako/host/conversations/agent-ask-gate"
import { declareThreadMoveMethods, registerThreadTools, ThreadMoveAnswerSchema, ThreadMoveTool, type HostMoves, type ThreadMoveToolDeps, type ThreadPlace } from "@mako/host/conversations/thread-move-tool"
import { HostMethods } from "@mako/host/transport/methods"
import { startWebHost } from "@mako/host/transport/server"
import { z } from "zod"

/**
 * `thread_move` and `mako thread move` (`npm run test:thread-move-tool`): an agent's move of its own Thread goes
 * through the host's own moves, as the app presses them. Full access moves now: a Thread in its own worktree hands
 * off (its running turn paused and continued in the cloud), one in the main checkout waits for its turn to end and
 * goes without a handoff, onto its own branch first. Below full access the person is asked, and only their Allow
 * moves it. The person's own call names a conversation and waits for the move's end, back from the cloud and Continue
 * in the cloud included. The in-Thread server, `mako mcp` and `mako thread move` answer alike.
 */

const tick = () => new Promise((resolve) => setTimeout(resolve, 10))
const agent = (session: string): AgentCaller => ({ kind: "agent", session })
const refusalOf = (result: ThreadsMoveResult) => ("refused" in result ? result.refused : undefined)

interface Conversation {
  session: string
  place: ThreadPlace
  tier?: AccessTier
  busy?: boolean
  worktree?: boolean
  /** The key of the public API run whose tree this Thread is in. */
  apiRun?: string
}

/** The person's devices as the account names them, whatever its case: this one is `studio`. */
function deviceNamed(name: string): { here: true } | { device: string; name: string } | { why: string } {
  const wanted = name.trim().toLowerCase()
  if (wanted === "studio") return { here: true }
  if (wanted === "build-box") return { device: "5c0ffee0-0000-4000-8000-00000000b0b0", name: "build-box" }
  return { why: `No device of this account is named ${name}. Its other devices: build-box.` }
}

function world(conversations: Record<string, Conversation>, options: { refusal?: string; tree?: Record<string, string>; machine?: boolean; signedOut?: boolean; kept?: Map<string, AgentAsk[]>; check?: DeviceMoveCheck; keyNamesCloud?: boolean; keeps?: string; fails?: string; asked?: string } = {}) {
  const told: Array<{ id: string; text: string }> = []
  const calls: Array<{ kind: "move"; id: string; move: string; handOff?: ThreadHandOff; to?: MoveTarget } | { kind: "back" | "continue"; id: string; move: string } | { kind: "take"; id: string; move: string; to: { device: string; name: string } }> = []
  // What `LiveAsks` keeps in each conversation's control: a new tool over the same map is a host after a restart.
  const kept = options.kept ?? new Map<string, AgentAsk[]>()
  const moves: HostMoves = {
    move: async (id, move, handOff, to) => {
      calls.push({ kind: "move", id, move, ...(handOff && { handOff }), ...(to && { to }) })
      if (options.fails) throw new Error(options.fails)
      if (options.keeps) return { kind: "kept-here", reason: options.keeps }
      return to ? { kind: "moved", cloudThread: "", device: { id: to.device, ...to.name && { name: to.name } } } : { kind: "moved", cloudThread: "t-cloud" }
    },
    refusal: async () => options.refusal,
    treeKeeps: async (id) => options.tree?.[id],
    check: async () => options.check ?? { kind: "ready" },
    bringBack: async (id, move) => {
      calls.push({ kind: "back", id, move })
      return { kind: "back" }
    },
    // That device's own return, relayed: it takes the Thread.
    bringTo: async (id, move, to) => {
      calls.push({ kind: "take", id, move, to })
      return { kind: "back" }
    },
    continue: async (id, op) => {
      calls.push({ kind: "continue", id, move: op })
      return { kind: "continued", cloudThread: "t-continued" }
    },
  }
  const gate = new AgentAskGate({
    open: (id) => kept.get(id) ?? [],
    raise: (id, ask) => void kept.set(id, [...(kept.get(id) ?? []), ask]),
    settle: (id, ask) => {
      const found = kept.get(id)?.find((each) => each.id === ask)
      if (found) kept.set(id, (kept.get(id) ?? []).filter((each) => each !== found))
      return found
    },
  })
  const deps: ThreadMoveToolDeps = {
    conversationOf: (session) => Object.entries(conversations).find(([, conversation]) => conversation.session === session)?.[0],
    place: (id) => conversations[id]?.place,
    tier: (id) => conversations[id]?.tier,
    busy: (id) => conversations[id]?.busy === true,
    ownWorktree: (id) => conversations[id]?.worktree === true,
    machine: options.machine === true,
    moves: () => (options.signedOut ? undefined : moves),
    device: async (name) => deviceNamed(name),
    gate,
    // The run's key names the cloud and build-box; build-box accepts API runs, this device (studio) doesn't.
    apiRunRefusal: async (id, to) => {
      const name = conversations[id]?.apiRun
      if (name === undefined) return undefined
      if (to === "cloud") return options.keyNamesCloud === false ? `This Thread is an API run (key "${name}"): it reaches only places its key names that accept API runs, and its key doesn't name the cloud.` : undefined
      if (to === "here") return `This Thread is an API run (key "${name}"): it reaches only places its key names that accept API runs, and studio doesn't accept API runs. The person turns on Accept API runs for it in Settings.`
      return undefined
    },
    handOffAfterMs: 0,
    tell: async (id, _key, text) => void told.push({ id, text }),
    ...options.asked && { asked: options.asked },
  }
  const tool = new ThreadMoveTool(deps)
  gate.runs = { move: (id, want) => tool.allowed(id, want) }
  return { tool, gate, calls, kept, conversations, told }
}

{
  // An API run's agent moves its own Thread as the person would, but only to places its key names that accept API runs:
  // to the cloud and build-box, which do; never back to studio, which doesn't accept API runs. Its binding goes with it.
  const { tool, calls } = world({ run: { session: "s-run", place: "here", tier: "full", worktree: true, apiRun: "CI" }, cloudRun: { session: "s-cloud-run", place: "cloud", tier: "full", apiRun: "CI" } })
  const toCloud = await tool.move(agent("s-run"), { to: "cloud", clientKey: "c" })
  assert.equal("outcome" in toCloud && toCloud.outcome, "handing-off", JSON.stringify(toCloud))
  const toBox = await tool.move(agent("s-cloud-run"), { to: "device", device: "build-box", clientKey: "t" })
  assert.equal("outcome" in toBox && toBox.outcome, "back", JSON.stringify(toBox))
  for (const input of [{ to: "back" as const, clientKey: "b" }, { to: "device" as const, device: "studio", clientKey: "s" }]) {
    const answer = await tool.move(agent("s-cloud-run"), input)
    assert.equal(refusalOf(answer), "place-unavailable", JSON.stringify(answer))
    assert.match("why" in answer ? answer.why : "", /API run \(key "CI"\).*studio doesn't accept API runs.*Accept API runs/)
  }
  await tick()
  assert.deepEqual(calls.map((call) => call.kind).sort(), ["move", "take"], "only the allowed moves went")
}

{
  // A key that doesn't name the cloud keeps its run's Thread off it; the person's own move of the same Thread goes.
  const { tool, calls } = world({ run: { session: "s-run", place: "here", tier: "full", worktree: true, apiRun: "CI" } }, { keyNamesCloud: false })
  const answer = await tool.move(agent("s-run"), { to: "cloud", clientKey: "c" })
  assert.equal(refusalOf(answer), "place-unavailable", JSON.stringify(answer))
  assert.match("why" in answer ? answer.why : "", /doesn't name the cloud/)
  await tick()
  assert.equal(calls.length, 0, "nothing moved for the run's agent")
  const theirs = await tool.move({ kind: "person" }, { to: "cloud", conversation: "run", clientKey: "p" })
  assert.equal("outcome" in theirs && theirs.outcome, "moved", "the person's own move isn't the key acting")
}

{
  // Full access, its own worktree: a handoff now, after the answer; a repeated key is the same move.
  const { tool, calls } = world({ a: { session: "s-a", place: "here", tier: "full", worktree: true, busy: true } })
  const first = await tool.move(agent("s-a"), { to: "cloud", clientKey: "k" })
  assert.equal("outcome" in first && first.outcome, "handing-off")
  assert.equal(calls.length, 0, "the handoff waits for the answer to reach the agent")
  await tick()
  assert.deepEqual(calls, [{ kind: "move", id: "a", move: "move" in first ? first.move : "", handOff: { why: "asked" } }], "it hands off through the host's move, its turn going along")
  const again = await tool.move(agent("s-a"), { to: "cloud", clientKey: "k" })
  assert.equal("move" in again && again.move, "move" in first && first.move, "the same key names the same move, which the host joins")
}

{
  // Full access in the main checkout: nothing while its turn runs, then a move without a handoff (onto its own branch first).
  const { tool, calls, conversations } = world({ b: { session: "s-b", place: "here", tier: "full", busy: true } })
  const answer = await tool.move(agent("s-b"), { to: "cloud", clientKey: "k" })
  assert.equal("outcome" in answer && answer.outcome, "after-turn")
  assert.equal(tool.pending("b"), true)
  tool.settled("b")
  await tick()
  assert.equal(calls.length, 0, "a running turn holds it")
  conversations.b!.busy = false
  tool.settled("b")
  await tick()
  assert.deepEqual(calls.map((call) => ({ kind: call.kind, id: call.id, handOff: "handOff" in call ? call.handOff : undefined })), [{ kind: "move", id: "b", handOff: undefined }])
  assert.equal(tool.pending("b"), false)
}

{
  // A turn that ended to move goes on from Mako's word when the Thread stays: nothing else would start its next one.
  const waiting = { session: "s-b", place: "here" as const, tier: "full" as const }
  for (const [options, why] of [[{ keeps: "The cloud is full." }, /The cloud is full\./], [{ fails: "The network went." }, /The network went\./], [{ keeps: "" }, undefined]] as const) {
    const { tool, told } = world({ b: { ...waiting } }, options)
    await tool.move(agent("s-b"), { to: "cloud", clientKey: "k" })
    await tick()
    assert.equal(told.length, why ? 1 : 0, JSON.stringify(told))
    if (why) assert.match(told[0]!.text, why)
  }
  // A handoff that's kept goes on in the turn it paused, so nothing is said.
  const kept = world({ b: { ...waiting, worktree: true } }, { keeps: "The cloud is full." })
  await kept.tool.move(agent("s-b"), { to: "cloud", clientKey: "k" })
  await tick()
  assert.deepEqual([kept.calls.length, kept.told.length], [1, 0])
}

{
  // A host that stops while the move waits for the turn's end: the next one says so, once.
  const home = mkdtempSync(join(tmpdir(), "mako-asked-move-"))
  try {
    const asked = join(home, "asked.json")
    const first = world({ b: { session: "s-b", place: "here", tier: "full", busy: true } }, { asked })
    await first.tool.move(agent("s-b"), { to: "cloud", clientKey: "k" })
    const next = world({ b: { session: "s-b", place: "here", tier: "full" } }, { asked })
    next.tool.resume()
    await tick()
    assert.equal(next.calls.length, 0, "the move isn't made unasked")
    assert.match(next.told[0]?.text ?? "", /Mako restarted before it could/)
    const third = world({ b: { session: "s-b", place: "here", tier: "full" } }, { asked })
    third.tool.resume()
    await tick()
    assert.equal(third.told.length, 0)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // Below full access: the person is asked, once; Keep here moves nothing, Move to the cloud moves it.
  const { tool, gate, calls, kept, conversations } = world({ c: { session: "s-c", place: "here", tier: "auto", worktree: true } })
  const askOf = (result: ThreadsMoveResult) => ("ask" in result ? result.ask : "")
  const asked = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k1" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  const repeat = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k2" })
  assert.equal(askOf(repeat), askOf(asked), "a second call finds the same ask")
  assert.equal(kept.get("c")?.length, 1)
  assert.equal(kept.get("c")?.[0]?.want.kind, "move")
  assert.equal(tool.pending("c"), true)
  await gate.answer("c", askOf(asked), false)
  await tick()
  assert.equal(calls.length, 0, "kept here")
  assert.equal(kept.get("c")?.length, 0)
  await gate.answer("c", askOf(asked), true)
  await tick()
  assert.equal(calls.length, 0, "a repeat of an answer finds nothing")
  const again = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k3" })
  await gate.answer("c", askOf(again), true)
  await tick()
  assert.deepEqual(calls.map((call) => call.kind), ["move"], "allowed, it moves")

  // The ask is the conversation's: an answer after a restart moves it, under the move it was asked for.
  const third = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k4" })
  const restarted = world(conversations, { kept })
  await restarted.gate.answer("c", askOf(third), true)
  await tick()
  assert.deepEqual(restarted.calls.map((call) => call.kind), ["move"], "a new host answers what the last one asked")

  // The person moving it by hand retires the ask; one that outlives the move moves nothing.
  const fourth = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k5" })
  gate.retire("c", "move")
  assert.equal(kept.get("c")?.length, 0)
  const fifth = await tool.move(agent("s-c"), { to: "cloud", clientKey: "k6" })
  assert.notEqual(askOf(fifth), askOf(fourth))
  conversations.c!.place = "cloud"
  const moves = calls.length
  await gate.answer("c", askOf(fifth), true)
  await tick()
  assert.equal(calls.length, moves, "an ask answered once the Thread left moves nothing")
}

{
  // What the move would refuse is said at once, and nobody is asked.
  const { tool, kept } = world({ d: { session: "s-d", place: "here", tier: "ask", worktree: true } }, { refusal: "Moving to the cloud needs this Mac signed in to Mako Cloud." })
  assert.deepEqual(await tool.move(agent("s-d"), { to: "cloud", clientKey: "k" }), { refused: "kept-here", why: "Moving to the cloud needs this Mac signed in to Mako Cloud." })
  assert.equal(kept.get("d"), undefined)
}

{
  // A Thread in a tree stays with it: a Fin's own move, on any access and from either checkout, and the person's move
  // of an Apex whose Fins haven't ended, are refused at once in the tree's words; nobody is asked, nothing waits for
  // a turn, and nothing moves. A Thread in no tree moves as before.
  const fin = 'This Thread is one of "Ship the importer"\'s Fins. It reports to the Thread that started it on this Mac, so it stays where that Thread is.'
  const apex = "This Thread leads 2 Fins that haven't ended, and their reports reach it only on this Mac. It can move once they finish or are stopped."
  const { tool, calls, kept } = world({
    fin: { session: "s-fin", place: "here", tier: "full", worktree: true, busy: true },
    asking: { session: "s-asking", place: "here", tier: "ask" },
    apex: { session: "s-apex", place: "here", tier: "full" },
    plain: { session: "s-plain", place: "here", tier: "full" },
  }, { tree: { fin, asking: fin, apex } })
  assert.deepEqual(await tool.move(agent("s-fin"), { to: "cloud", clientKey: "k" }), { refused: "kept-here", why: fin }, "a Fin on full access in its own worktree hands nothing off")
  assert.deepEqual(await tool.move(agent("s-asking"), { to: "cloud", clientKey: "k" }), { refused: "kept-here", why: fin }, "below full access the person isn't asked to allow what can't happen")
  assert.equal(kept.get("asking"), undefined)
  assert.equal(tool.pending("asking"), false, "and no move waits for its turn")
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "cloud", conversation: "fin", clientKey: "p" }), { refused: "kept-here", why: fin }, "nor does the person's shell move a Fin")
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "cloud", conversation: "apex", clientKey: "p" }), { refused: "kept-here", why: apex })
  assert.deepEqual(await tool.move(agent("s-apex"), { to: "cloud", clientKey: "k" }), { refused: "kept-here", why: apex })
  await tick()
  assert.equal(calls.length, 0, "nothing moved")
  const went = await tool.move(agent("s-plain"), { to: "cloud", clientKey: "k" })
  assert.equal("outcome" in went && went.outcome, "after-turn", "a Thread in no tree moves as before")
}

{
  // Refusals, each typed.
  const { tool, calls } = world({ e: { session: "s-e", place: "here", tier: "full" }, f: { session: "s-f", place: "cloud" } })
  assert.equal(refusalOf(await tool.move(agent("s-e"), { to: "back", clientKey: "k" })), "already-there")
  assert.equal(refusalOf(await tool.move(agent("s-e"), { to: "cloud", conversation: "f", clientKey: "k" })), "not-yours")
  assert.equal(refusalOf(await tool.move(agent("nobody"), { to: "cloud", clientKey: "k" })), "no-thread")
  assert.equal(refusalOf(await tool.move({ kind: "person" }, { to: "cloud", clientKey: "k" })), "no-thread", "the person names a conversation")
  assert.equal(refusalOf(await tool.move({ kind: "person" }, { to: "cloud", conversation: "f", clientKey: "k" })), "already-there")
  assert.equal(calls.length, 0)
  const signedOut = world({ g: { session: "s-g", place: "here", tier: "full" } }, { signedOut: true })
  assert.equal(refusalOf(await signedOut.tool.move(agent("s-g"), { to: "cloud", clientKey: "k" })), "unavailable")
  const machine = world({ h: { session: "s-h", place: "here", tier: "full" } }, { machine: true })
  const back = await machine.tool.move(agent("s-h"), { to: "back", clientKey: "k" })
  assert.equal("outcome" in back && back.outcome, "asked", "a cloud Thread's agent asks, on any access: its machine can't reach its Mac")
  assert.deepEqual(machine.kept.get("h")?.map((ask) => ask.want), [{ kind: "back" }])
  assert.deepEqual(machine.calls, [], "nothing moves on the agent's word alone")
  await machine.tool.move(agent("s-h"), { to: "back", clientKey: "k2" })
  assert.equal(machine.kept.get("h")?.length, 1, "asked once")
  assert.equal(refusalOf(await machine.tool.move(agent("nobody"), { to: "back", clientKey: "k" })), "from-the-mac")
  assert.equal(refusalOf(await machine.tool.move(agent("s-h"), { to: "cloud", clientKey: "k" })), "already-there")
  // To another device: a machine can't reach the person's devices, so it asks, naming the device, as `back` does.
  const elsewhere = world({ m: { session: "s-m", place: "here", tier: "full" } }, { machine: true })
  const toDevice = await elsewhere.tool.move(agent("s-m"), { to: "device", device: "build-box", clientKey: "k" })
  assert.equal("outcome" in toDevice && toDevice.outcome, "asked")
  assert.match("next" in toDevice ? toDevice.next : "", /goes to build-box/)
  assert.deepEqual(elsewhere.kept.get("m")?.map((ask) => ask.want), [{ kind: "back", to: { name: "build-box" } }], "the ask names the device")
  assert.deepEqual(elsewhere.calls, [])
  assert.equal(refusalOf(await elsewhere.tool.move(agent("s-m"), { to: "device", clientKey: "k2" })), "no-device")
}

{
  // The person's own call: each of the app's three moves, waited for.
  const { tool, calls } = world({ here: { session: "s-1", place: "here", busy: true }, away: { session: "s-2", place: "cloud" }, off: { session: "s-3", place: "device" } })
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "cloud", conversation: "here", clientKey: "p1" }), { outcome: "moved", cloudThread: "t-cloud" })
  assert.deepEqual(calls.at(-1), { kind: "move", id: "here", move: calls.at(-1)?.move, handOff: { why: "asked" } }, "a working Thread hands off, as Hand off does")
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "back", conversation: "away", clientKey: "p2" }), { outcome: "back" })
  assert.equal(calls.at(-1)?.kind, "back")
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "cloud", conversation: "off", clientKey: "p3" }), { outcome: "continued", cloudThread: "t-continued" })
  assert.equal(calls.at(-1)?.kind, "continue", "another device's Thread continues in the cloud")
}

{
  // To another of the person's devices, by its name: the same move, its target named; below full access the person is
  // asked with the device in the card, and their Allow moves it there. This device named is here, or Bring it back.
  const { tool, gate, calls, kept } = world({
    full: { session: "s-full", place: "here", tier: "full", worktree: true, busy: true },
    main: { session: "s-main", place: "here", tier: "full" },
    asking: { session: "s-asking", place: "here", tier: "auto", worktree: true },
    away: { session: "s-away", place: "cloud" },
    there: { session: "s-there", place: "device" },
  })
  const target = { device: "5c0ffee0-0000-4000-8000-00000000b0b0", name: "build-box" }
  const handing = await tool.move(agent("s-full"), { to: "device", device: "Build-Box", clientKey: "k" })
  assert.equal("outcome" in handing && handing.outcome, "handing-off", "named whatever its case")
  assert.match("next" in handing ? handing.next : "", /goes on on build-box/)
  await tick()
  assert.deepEqual(calls.at(-1), { kind: "move", id: "full", move: "move" in handing ? handing.move : "", handOff: { why: "asked" }, to: target })
  const after = await tool.move(agent("s-main"), { to: "device", device: "build-box", clientKey: "k" })
  assert.match("next" in after ? after.next : "", /then to build-box once this turn ends/)
  await tick()
  assert.deepEqual(calls.at(-1), { kind: "move", id: "main", move: "move" in after ? after.move : "", to: target }, "after its turn, to the device")
  const asked = await tool.move(agent("s-asking"), { to: "device", device: "build-box", clientKey: "k" })
  assert.equal("outcome" in asked && asked.outcome, "asked")
  assert.match("next" in asked ? asked.next : "", /moves to build-box/)
  const want = kept.get("asking")?.[0]?.want
  assert.deepEqual(want, { kind: "move", move: want?.kind === "move" ? want.move : "", handsOff: true, to: target }, "the ask names the device")
  await gate.answer("asking", "ask" in asked ? asked.ask : "", true)
  await tick()
  const allowed = calls.at(-1)
  assert.deepEqual(allowed?.kind === "move" ? allowed.to : undefined, target, "the person's Allow moves it to the device asked for")

  assert.deepEqual(await tool.move({ kind: "person" }, { to: "device", device: "build-box", conversation: "main", clientKey: "p" }), { outcome: "moved", cloudThread: "", device: "build-box" }, "the person's call waits and says where it went")
  assert.equal(refusalOf(await tool.move(agent("s-main"), { to: "device", clientKey: "k2" })), "no-device", "a device must be named")
  assert.deepEqual(await tool.move(agent("s-main"), { to: "device", device: "laptop", clientKey: "k3" }), { refused: "no-device", why: "No device of this account is named laptop. Its other devices: build-box." })
  assert.equal(refusalOf(await tool.move(agent("s-main"), { to: "device", device: "studio", clientKey: "k4" })), "already-there", "this device is where it runs")
  const before = calls.length
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "device", device: "studio", conversation: "away", clientKey: "p2" }), { outcome: "back" }, "a cloud Thread sent to this device comes back")
  assert.equal(calls.at(-1)?.kind, "back")
  assert.deepEqual(await tool.move({ kind: "person" }, { to: "device", device: "build-box", conversation: "away", clientKey: "p3" }), { outcome: "back" }, "a cloud Thread goes straight to another device, which takes it")
  const taken = calls.at(-1)
  assert.deepEqual(taken?.kind === "take" && [taken.id, taken.to], ["away", { device: "5c0ffee0-0000-4000-8000-00000000b0b0", name: "build-box" }], "relayed to that device's own return")
  assert.equal(refusalOf(await tool.move({ kind: "person" }, { to: "device", device: "build-box", conversation: "there", clientKey: "p4" })), "not-yours", "another device's Thread moves from there")
  assert.equal(calls.length, before + 2)
}

{
  // What the device would refuse is said before anyone is asked or a turn waits: its harness, its Mako, its remote.
  const why = "Codex isn't signed in on build-box. Its next message here can go on on Claude Code, which is ready on build-box; then it moves."
  const { tool, calls, kept } = world({
    asking: { session: "s-asking", place: "here", tier: "auto", worktree: true },
    full: { session: "s-full", place: "here", tier: "full", worktree: true, busy: true },
  }, { check: { kind: "harness", reason: why, block: { kind: "switch", harness: "codex", line: "Codex isn't signed in on build-box", instead: "claude" } } })
  assert.deepEqual(await tool.move(agent("s-asking"), { to: "device", device: "build-box", clientKey: "k" }), { refused: "kept-here", why })
  assert.equal(kept.get("asking"), undefined, "the person isn't asked to allow what can't happen")
  assert.deepEqual(await tool.move(agent("s-full"), { to: "device", device: "build-box", clientKey: "k" }), { refused: "kept-here", why }, "nor is a turn handed off for it")
  assert.equal(calls.length, 0)
  assert.equal(refusalOf(await tool.move(agent("s-full"), { to: "cloud", clientKey: "k2" })), undefined, "the cloud isn't weighed by a device's check")
}

// Every door: the in-Thread server, `mako mcp` and `mako thread move`, against one host's socket.
const repo = resolve(import.meta.dirname, "..")
const cli = join(repo, "packages/client/dist/cli.js")
const root = mkdtempSync(join(tmpdir(), "mako-thread-move-"))
const run = promisify(execFile)
const doors = world({ mine: { session: "s-mine", place: "here", tier: "full", worktree: true }, theirs: { session: "s-theirs", place: "cloud" } })
const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
declareThreadMoveMethods(methods, () => doors.tool)
const socket = join(root, "host.sock")
const jobs = new HostJobs()
const host = await startWebHost(socket, (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId), async () => new Response(null, { status: 404 }), undefined, undefined, undefined, undefined, undefined, jobs)
const clients: Client[] = []
const ToolResultSchema = z.object({ content: z.array(z.object({ type: z.literal("text"), text: z.string() })), isError: z.boolean().optional() })
const answerOf = async (client: Client, args: Record<string, string>) => {
  const result = ToolResultSchema.parse(await client.callTool({ name: "thread_move", arguments: args }))
  const text = result.content[0]!.text
  return { isError: result.isError === true, answer: ThreadMoveAnswerSchema.parse(JSON.parse(result.isError ? text.split("\n").slice(1).join("\n") : text)), first: text.split("\n")[0] }
}
try {
  assert.equal(hostCallReplay(THREAD_MOVE_TOOL.channel), THREAD_MOVE_TOOL.replay, "mako:threads-move replays as its definition says")
  const inThread = new McpServer({ name: "mako", version: "1.0.0" })
  registerThreadTools(inThread, { invoke: async (channel, args) => ThreadMoveAnswerSchema.parse(decodeRuntimeValue(await methods.invoke(channel, args))), caller: () => agent("s-mine") })
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair()
  await inThread.connect(serverSide)
  const thread = new Client({ name: "in-thread", version: "1.0.0" })
  await thread.connect(clientSide)
  clients.push(thread)
  const stdio = new Client({ name: "mako-mcp", version: "1.0.0" })
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp", "--socket", socket], env: { ...getDefaultEnvironment(), MAKO_SESSION_ID: "s-mine", MAKO_COMPUTER_WORDS: process.env.MAKO_COMPUTER_WORDS ?? "" }, stderr: "pipe" }))
  clients.push(stdio)

  const listed = (await thread.listTools()).tools.find((tool) => tool.name === "thread_move")
  assert.ok(listed, "the in-Thread server lists thread_move")
  assert.deepEqual(Object.keys(listed.inputSchema.properties ?? {}).sort(), ["clientKey", "device", "to"], "an agent names where, a device by its name, and its key; never another conversation")
  assert.deepEqual([...(listed.inputSchema.required ?? [])].sort(), ["clientKey", "to"])
  assert.ok(THREAD_MOVE_TOOL.mcp.description.length < 700, "its description stays short")
  const overStdio = (await stdio.listTools()).tools.find((tool) => tool.name === "thread_move")
  assert.deepEqual(JSON.parse(JSON.stringify(overStdio)), JSON.parse(JSON.stringify(listed)), "mako mcp lists the same tool, schema and words")

  const viaThread = await answerOf(thread, { to: "cloud", clientKey: "same" })
  const viaStdio = await answerOf(stdio, { to: "cloud", clientKey: "same" })
  assert.equal(viaThread.answer.outcome, "handing-off")
  assert.deepEqual(viaStdio, viaThread, "mako mcp answers the same key with the same move")
  const command = async (env: Record<string, string>, ...args: string[]) => {
    const { stdout } = await run(process.execPath, [cli, "thread", "move", ...args, "--socket", socket, "--json"], { env: { ...process.env, ...env } }).catch((error: { stdout?: string; code?: number }) => {
      if (error.code === 1 && error.stdout) return { stdout: error.stdout }
      throw error
    })
    return ThreadMoveAnswerSchema.parse(JSON.parse(stdout))
  }
  assert.deepEqual(await command({ MAKO_SESSION_ID: "s-mine" }, "cloud", "--key", "same"), viaThread.answer, "and so does mako thread move, from the Thread's shell")
  const refusal = await answerOf(thread, { to: "back", clientKey: "r" })
  assert.equal(refusal.isError, true)
  assert.equal(refusal.first, "refused: already-there", "a refusal is named first")
  assert.deepEqual(await command({ MAKO_SESSION_ID: "s-mine" }, "back"), refusal.answer, "mako thread move exits 1 with the same refusal")
  const { MAKO_SESSION_ID: _session, ...personal } = process.env
  const back = await run(process.execPath, [cli, "thread", "move", "back", "--conversation", "theirs", "--socket", socket, "--json"], { env: personal })
  assert.deepEqual(ThreadMoveAnswerSchema.parse(JSON.parse(back.stdout)), { outcome: "back" }, "from the person's own shell it brings a named cloud Thread back")
  await tick()
  console.log("thread move tool: ok")
} finally {
  for (const client of clients) await client.close().catch(() => undefined)
  await host.close()
  jobs.stop()
  rmSync(root, { recursive: true, force: true })
}
