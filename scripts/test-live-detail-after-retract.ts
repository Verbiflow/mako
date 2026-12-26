/**
 * A call's whole output, read after a retract moved the calls up. The window holds three long calls as previews, each
 * addressed by its place in the view it was read under. The host withdraws the text before them, so each call now sits
 * one place earlier in the window than in that view. Loading the middle call's output must fill the middle call: the
 * view's place names it, not the window's block that now sits there. Where two calls share an id, the place alone says
 * which one was read: the other keeps its head.
 */
import assert from "node:assert/strict"
import { mock } from "node:test"
import { LiveHistoryReader } from "@mako/host/conversations/live-history-reader"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { reduceLiveUpdates, type LiveUpdate } from "@mako/sessions/live-content"
import type { Entry } from "@mako/sessions/entries"
import { auditId } from "./performance-audit-fixtures"

Object.defineProperty(globalThis, "window", { value: {}, configurable: true })
const { installMockBridge } = await import("../src/dev/mock-bridge")
const { getMako } = await import("../src/lib/bridge")
const { acpStore } = await import("../src/state/acp-state")
const { failAroundTheDoor } = await import("./live-door-watch")
const { receivingLive, readingLive } = await import("../src/state/live-door")
failAroundTheDoor(acpStore, receivingLive, readingLive)
const { applyLiveBatch, hydrateLive } = await import("../src/state/live-recovery")
const { loadLiveHistoryDetail } = await import("../src/state/live-history")
installMockBridge()

const output = (name: string) => `${name} output line\n`.repeat(400)
const call = (name: string, says = name): Entry => ({ type: "tool", id: name, title: "Read", toolKind: "read", status: "completed", input: "{}", output: output(says) })
const sources = new Map<string, LiveSnapshot>()
const reader = new LiveHistoryReader()
const liveRead: MakoBridge["liveRead"] = (asked, input) => reader.read(asked, input, async () => sources.get(asked)!)
mock.method(getMako(), "liveRead", liveRead)

/**
 * A conversation holding a prompt, the text `t1` and `calls`, read whole, then `t1` withdrawn: the window merges the
 * retract under the view it read, so each call sits one place earlier there than in the view.
 */
async function retracted(id: string, calls: Entry[]) {
  sources.set(id, {
    session: { id, harness: "codex", nativeId: "native-1", cwd: "/fixture", title: "Fixture", status: "running", connection: "connected", modes: [], currentMode: null, configOptions: [] },
    revision: 1, epoch: "g1.detailroot.a", createdAt: 1, base: null, permissions: [],
    requests: [{ id: "q1", text: "Read the logs", attachments: [], status: "dispatching" }],
    blocks: [{ type: "user", requestId: "q1", text: "Read the logs" }, { type: "text", id: "t1", text: "Reading." }, ...calls],
  })
  assert.equal(await hydrateLive(id), true)
  acpStore.set({ activeKey: id })
  const held = () => {
    const conversation = acpStore.get().conversations[id]
    assert.ok(conversation?.kind === "live" && conversation.history)
    return conversation
  }
  const previews = held().blocks.filter((block) => block.type === "tool" && block.historyRest)
  assert.equal(previews.length, calls.length, "the read carries each long call as its head")
  const token = held().history!.token

  // The host withdraws the text before the calls; the window merges it in place and keeps the view it read.
  const updates: LiveUpdate[] = [{ kind: "retract", ids: ["t1"] }]
  // A new snapshot, as the host makes one: the view the window read keeps the one it was read from.
  const read = sources.get(id)!
  const source = { ...read, revision: 2, blocks: reduceLiveUpdates(read.blocks, updates) }
  sources.set(id, source)
  applyLiveBatch({ id, epoch: source.epoch, revision: 2, updates, changedFrom: 1, blockCount: source.blocks.length })
  assert.equal(held().revision, 2)
  assert.equal(held().history!.token, token, "the retract merges under the view it read")
  assert.deepEqual(held().blocks.map((block) => block.id ?? block.type), ["user", ...calls.map((block) => block.id)])
  return { held, token }
}

// Three calls: the middle call's row names its place in that view.
{
  const { held, token } = await retracted(auditId(70_001), [call("c1"), call("c2"), call("c3")])
  const middle = held().blocks[2]
  assert.ok(middle?.type === "tool" && middle.id === "c2" && middle.historyRest)
  await loadLiveHistoryDetail(auditId(70_001), token, { kind: "live", index: middle.historyRest.index })

  const after = held().blocks
  assert.deepEqual(after.map((block) => block.id ?? block.type), ["user", "c1", "c2", "c3"], "each call keeps its place")
  const [, first, second, third] = after
  assert.ok(second?.type === "tool" && !second.historyRest && second.output === output("c2"), "the middle call reads whole")
  assert.ok(third?.type === "tool" && third.historyRest && third.output?.startsWith("c3 output"), "the call after it is still its own head")
  assert.ok(first?.type === "tool" && first.historyRest && first.output?.startsWith("c1 output"), "the call before it is still its own head")
}

// Two calls with one id, another between them: loading the first fills the first, and the second keeps its own head.
{
  const { held, token } = await retracted(auditId(70_002), [call("x"), call("y"), call("x", "x2")])
  const target = held().blocks[1]
  assert.ok(target?.type === "tool" && target.id === "x" && target.historyRest)
  await loadLiveHistoryDetail(auditId(70_002), token, { kind: "live", index: target.historyRest.index })

  const [, first, , last] = held().blocks
  assert.ok(first?.type === "tool" && !first.historyRest && first.output === output("x"), "the first x reads whole")
  assert.ok(last?.type === "tool" && last.historyRest && last.output?.startsWith("x2 output"), "the second x keeps its own head")
}
console.log("PASS: a call's output read after a retract fills that call, the one its place names where two share an id")
