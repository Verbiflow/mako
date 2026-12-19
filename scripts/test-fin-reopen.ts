import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ProviderBinding, ResumeVerdict } from "@mako/host/contracts/conversation-control"
import { ThreadIdSchema } from "@mako/host/contracts/thread-identity"
import { carriedTuning } from "@mako/host/harnesses/harness-models"
import { AgentsWorld, type Script, type WorldOptions } from "./lib/agents-world.ts"
import { recordedCatalog } from "./model-catalogs.ts"

/**
 * A message to a Fin whose session can't be reopened, and a Fin's model on its own harness and across harnesses
 * (`npm run test:fin-reopen`), on a scratch host with scripted harnesses:
 * - a Fin whose harness never located its session's records takes a message in a new session of that harness with
 *   the whole conversation, and `agents_send` says so only once it did; a reopening that fails refuses the message;
 * - `agents_move` to the harness a Fin is on, naming a model, runs it on that model from its next turn, warm or after
 *   a restart;
 * - a move onto another harness never carries a model that harness doesn't list, nor another harness's encoding of one.
 */
const root = mkdtempSync(join(tmpdir(), "mako-fin-reopen-"))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let worlds = 0

async function until(what: string, done: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await pause(5)
  }
}

/** What `assessProviderResume` says of a binding: one whose records were never located can't be resumed, ever. */
const assessed = async (binding: ProviderBinding): Promise<ResumeVerdict> => binding.nativeId && binding.path
  ? { kind: "resumable", record: "same" }
  : { kind: "unavailable", reason: "The native session identity or source has not been located.", lost: true }

const catalogs = { claude: recordedCatalog("claude")!.models, cursor: recordedCatalog("cursor")!.models, codex: recordedCatalog("codex")!.models }

async function world(harness: string, options: Partial<WorldOptions> & { model?: string } = {}) {
  const script: Script = (turn) => turn.text.includes("You're fin:") ? "Labels finished." : "ok"
  const w = new AgentsWorld({ root: join(root, `w${(worlds += 1)}`), script, resumeVerdict: assessed, catalogs, ...options })
  const apex = await w.apex("claude", "full")
  const started = await w.agents.start(apex.caller, { brief: { objective: "Label everything" }, name: "labels", harness, cwd: w.root, clientKey: "labels", ...(options.model && { model: options.model }) })
  assert.ok(!("refused" in started), JSON.stringify(started))
  const child = started.child!
  await until("its first turn", () => w.prompts.some((prompt) => prompt.text.includes("You're fin:")))
  await w.settle(40, 20_000)
  const conversation = () => w.store.thread(ThreadIdSchema.parse(child))!.sessions.flatMap((session) => w.store.conversationsOf(session))[0]!
  const prompts = () => w.prompts.filter((prompt) => prompt.conversation === conversation())
  const send = (text: string) => w.agents.send(apex.caller, { to: "labels", text, clientKey: randomUUID() })
  const move = (to: string, extra: { model?: string; reasoning?: string; fast?: boolean } = {}) => w.agents.move(apex.caller, { child: "labels", harness: to, clientKey: randomUUID(), ...extra })
  return { w, apex, child, conversation, prompts, send, move }
}

/**
 * The Fins moved off Codex earlier: their Claude session was never located, and every message to them was lost, said
 * as "takes it now". `restart`: the host before closed its conversations on its way out; otherwise it ended without.
 */
async function lostSession(restart: "closed" | "crashed"): Promise<void> {
  const f = await world("claude", { unlocated: ["claude"] })
  const binding = () => f.w.live.snapshot(f.conversation())!.control!.bindings.find((each) => each.id === f.w.live.snapshot(f.conversation())!.control!.activeBindingId)!
  assert.ok(binding().nativeId && !binding().path, "the repro: a Claude binding with a native ID and no located records")
  // A new host: nothing holds the Fin's session open, so the message has to reopen it.
  await (restart === "closed" ? f.w.restart() : f.w.crashed())
  const before = f.prompts().length
  const said = await f.send("What did you label first?")
  assert.ok(!("refused" in said), `the message was refused: ${"refused" in said ? said.why : ""}`)
  assert.equal(said.delivery, "turn", said.hears)
  assert.equal(said.continuity, "fresh")
  assert.match(said.hears, /fresh session received the transcript and message for labels/)
  await until("the message to reach its harness", () => f.prompts().length === before + 1)
  const prompt = f.prompts().at(-1)!
  assert.equal(prompt.harness, "claude", "on its own harness")
  assert.ok(prompt.text.includes("What did you label first?"))
  const carried = f.w.live.snapshot(f.conversation())!.requests.filter((request) => request.context?.some((manifest) => manifest.includesBase))
  assert.equal(carried.length, 1, "the new session is handed the whole conversation, once")
  assert.ok(!f.w.live.snapshot(f.conversation())!.control!.transfers.some((transfer) => transfer.state.kind === "failed"), "nothing failed")
  await f.w.settle(40, 20_000)
  console.log(`lost session (${restart}): "${said.hears}"`)
  await f.w.close()
}

/** The Fin's conversations, as its Thread's Sessions list them. */
const conversationsOf = (f: Awaited<ReturnType<typeof world>>) => f.w.store.thread(ThreadIdSchema.parse(f.child))!.sessions.flatMap((session) => f.w.store.conversationsOf(session))

/** The Fin's conversation, still there under its own ID: a session started under its binding never renames it. */
function kept(f: Awaited<ReturnType<typeof world>>) {
  const snapshot = f.w.live.snapshot(f.conversation())
  assert.ok(snapshot, "the Fin's conversation is there under its own ID")
  assert.equal(snapshot.session.id, f.conversation(), "and its session says so")
  return snapshot
}

/**
 * 2026-11-11: Fins an agent moved from Codex to Claude took no turn there before the host restarted. Their Claude
 * binding, a session Mako started and Claude never wrote (it writes a session's file with its first turn), was started
 * again for the next message under the conversation's ID rather than its own, so every message after failed "The agent
 * execution owner is unavailable. Reconnect before sending." for hours. Here each harness runs through execution
 * admission, as the host's do.
 */
async function movedThenRestarted(restart: "closed" | "crashed", via: "apex" | "person"): Promise<void> {
  const f = await world("codex", { unlocated: ["claude"], accounts: { codex: [{ name: "default" }], claude: [{ name: "default" }] } })
  const own = f.conversation()
  const moved = await f.move("claude")
  assert.ok(!("refused" in moved) && moved.moved[0]!.state === "moved", JSON.stringify(moved))
  const snapshot = () => kept(f)
  const binding = () => snapshot().control!.bindings.find((each) => each.id === snapshot().control!.activeBindingId)!
  assert.equal(binding().provider, "claude")
  assert.notEqual(binding().id, f.conversation(), "the move's binding is its own, not the conversation's")
  assert.ok(!binding().path, "the repro: Claude never wrote the session, so nothing locates it")
  const movedBinding = binding().id
  await (restart === "closed" ? f.w.restart() : f.w.crashed())
  const before = f.prompts().length
  // From its Apex (`agents_send`, which reopens it first), or straight into its conversation: the person writing in the
  // Fin's Thread, or what its queue held when the host went, let go on the next.
  if (via === "apex") {
    const said = await f.send("Which labels are left?")
    assert.ok(!("refused" in said), `the message was refused: ${"refused" in said ? said.why : ""}`)
    assert.equal(said.continuity, "fresh", "the move had not established a native session")
  } else f.w.live.submit(f.conversation(), randomUUID(), "Which labels are left?", [])
  await until("the message to reach Claude", () => f.prompts().length === before + 1 || snapshot().requests.some((request) => request.status === "failed"))
  assert.deepEqual(snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error), [], "the message failed")
  const prompt = f.prompts().at(-1)!
  assert.equal(prompt.harness, "claude", "on the harness it was moved to")
  assert.ok(prompt.text.includes("Which labels are left?"))
  await f.w.settle(40, 20_000)
  const failed = snapshot().requests.filter((request) => request.status === "failed")
  assert.deepEqual(failed.map((request) => request.error), [], "no message failed")
  assert.equal(binding().id, movedBinding, "it goes on in the binding the move made")
  assert.equal(f.w.launches.at(-1)?.harness, "claude")
  // A second message goes to the same session, warm.
  if (via === "apex") await f.send("And after those?")
  else f.w.live.submit(f.conversation(), randomUUID(), "And after those?", [])
  await until("the second message", () => f.prompts().length === before + 2)
  await f.w.settle(40, 20_000)
  assert.deepEqual(snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error), [], "nor the next")
  console.log(`moved to Claude, then a ${restart} host, messages from the ${via}: ${f.prompts().length - before} reached it`)
  assert.deepEqual(conversationsOf(f), [own], "the Fin's Session holds its one conversation, under its own ID")
  await f.w.close()
}

/**
 * The same Fins, as the person's host met them: a message to one was under way on Claude when the host went, and the
 * next host goes on with the turn it cut (`LeftTurn.always`) by starting the session again, which never ran a turn.
 */
async function movedThenCut(): Promise<void> {
  let hang = true
  const script: Script = (turn) => turn.harness === "claude" && hang && turn.text.includes("Which labels are left?") ? new Promise<string>(() => {}) : turn.text.includes("You're fin:") ? "Labels finished." : "ok"
  const f = await world("codex", { unlocated: ["claude"], accounts: { codex: [{ name: "default" }], claude: [{ name: "default" }] }, script })
  const own = f.conversation()
  const moved = await f.move("claude")
  assert.ok(!("refused" in moved) && moved.moved[0]!.state === "moved", JSON.stringify(moved))
  const snapshot = () => kept(f)
  const binding = () => snapshot().control!.bindings.find((each) => each.id === snapshot().control!.activeBindingId)!
  const movedBinding = binding().id
  const before = f.prompts().length
  f.w.live.submit(f.conversation(), randomUUID(), "Which labels are left?", [])
  await until("the message under way on Claude", () => f.prompts().length === before + 1)
  // The host goes mid-turn, and Claude, as for the person's Fins, never wrote the session.
  hang = false
  await f.w.crashed()
  await until("the cut turn to go on, or fail", () => f.prompts().length > before + 1 || snapshot().requests.some((request) => request.status === "failed"), 20_000)
  assert.deepEqual(snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error), [], "the turn the exit cut failed")
  assert.equal(f.prompts().at(-1)!.harness, "claude", "it goes on on Claude")
  // A turn ran on that binding, so it isn't one that never started: Claude would have its file, and resume it. Its
  // records here are never located, so it goes on as a session its harness can't find, with the whole conversation.
  assert.notEqual(binding().id, movedBinding, "a session that ran a turn and can't be found isn't taken for one that never started")
  await f.w.settle(40, 20_000)
  f.w.live.submit(f.conversation(), randomUUID(), "And after those?", [])
  await until("the next message", () => f.prompts().some((prompt) => prompt.text.includes("And after those?")) || snapshot().requests.some((request) => request.status === "failed"))
  await f.w.settle(40, 20_000)
  assert.deepEqual(snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error), [], "the next message failed")
  console.log(`moved to Claude, cut mid-turn by a crash: the turn went on and the next message reached it`)
  assert.deepEqual(conversationsOf(f), [own], "the Fin's Session holds its one conversation, under its own ID")
  await f.w.close()
}

/**
 * The same Fins as the person's host met them under load: the moved session's start failed once (Claude's SDK
 * initialisation went silent), and the next message started it again (`relaunch`).
 */
async function movedStartFailed(): Promise<void> {
  let failNext = false
  const f = await world("codex", { unlocated: ["claude"], accounts: { codex: [{ name: "default" }], claude: [{ name: "default" }] }, starting: async (_id, harness) => {
    if (harness === "claude" && failNext) {
      failNext = false
      throw new Error("SDK initialization silent 25719ms")
    }
  } })
  const own = f.conversation()
  const moved = await f.move("claude")
  assert.ok(!("refused" in moved) && moved.moved[0]!.state === "moved", JSON.stringify(moved))
  const snapshot = () => kept(f)
  const binding = () => snapshot().control!.bindings.find((each) => each.id === snapshot().control!.activeBindingId)!
  const movedBinding = binding().id
  await f.w.crashed()
  failNext = true
  const before = f.prompts().length
  f.w.live.submit(f.conversation(), randomUUID(), "Which labels are left?", [])
  await until("its start to fail", () => !failNext)
  await f.w.settle(40, 20_000)
  f.w.live.submit(f.conversation(), randomUUID(), "And after those?", [])
  await until("a message to reach Claude, or fail", () => f.prompts().length > before || snapshot().requests.filter((request) => request.status === "failed").length > 1, 20_000)
  await f.w.settle(40, 20_000)
  const failed = snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error)
  assert.ok(!failed.some((error) => /owner is unavailable/.test(error ?? "")), `a message was sent to an owner nobody started: ${failed.join(" | ")}`)
  assert.ok(f.prompts().slice(before).some((prompt) => prompt.harness === "claude" && prompt.text.includes("And after those?")), `the message after the failed start reached Claude (failed: ${failed.join(" | ")})`)
  assert.equal(binding().id, movedBinding, "in the binding the move made")
  console.log(`moved to Claude, its start failed once: the next message reached it`)
  assert.deepEqual(conversationsOf(f), [own], "the Fin's Session holds its one conversation, under its own ID")
  await f.w.close()
}

/**
 * The same Fins as the person's host met them: a message waited in the Fin's queue (held for its time, as a paused or
 * deferred one does) when the host went, and the next host, finding no session to wake, started the conversation again
 * (`relaunch`) for it: under the conversation's ID, so the message went to an owner nobody had started.
 */
async function movedThenHeld(): Promise<void> {
  const f = await world("codex", { unlocated: ["claude"], accounts: { codex: [{ name: "default" }], claude: [{ name: "default" }] } })
  const own = f.conversation()
  const moved = await f.move("claude")
  assert.ok(!("refused" in moved) && moved.moved[0]!.state === "moved", JSON.stringify(moved))
  const snapshot = () => kept(f)
  const binding = () => snapshot().control!.bindings.find((each) => each.id === snapshot().control!.activeBindingId)!
  const movedBinding = binding().id
  const before = f.prompts().length
  // As Claude takes each message, the conversation is still its own: the session a relaunch started reports under
  // its binding, and once renamed the conversation (and a second one in its Session) was what CI read.
  const seenAs: (string | undefined)[] = []
  f.w.options.heard = (event) => {
    if (event.kind === "prompt" && event.harness === "claude") seenAs.push(f.w.live.snapshot(own)?.session.id)
  }
  f.w.live.submit(f.conversation(), randomUUID(), "Which labels are left?", [], undefined, undefined, undefined, undefined, { wake: { at: Date.now() + 1_500, after: "the host is back" } })
  await f.w.restart()
  await until("the held message to reach Claude, or fail", () => f.prompts().length > before || snapshot().requests.some((request) => request.status === "failed"), 20_000)
  await f.w.settle(40, 20_000)
  const failed = snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error)
  assert.deepEqual(failed, [], "the held message failed")
  assert.ok(f.prompts().slice(before).some((prompt) => prompt.harness === "claude" && prompt.text.includes("Which labels are left?")), "the held message reached Claude")
  assert.equal(binding().id, movedBinding, "in the binding the move made")
  f.w.live.submit(f.conversation(), randomUUID(), "And after those?", [])
  await until("the next message", () => f.prompts().some((prompt) => prompt.text.includes("And after those?")) || snapshot().requests.some((request) => request.status === "failed"))
  await f.w.settle(40, 20_000)
  assert.deepEqual(snapshot().requests.filter((request) => request.status === "failed").map((request) => request.error), [], "the next message failed")
  assert.ok(seenAs.length >= 2 && seenAs.every((id) => id === own), `the conversation took each message as itself: ${JSON.stringify(seenAs)}`)
  console.log(`moved to Claude, a held message's time came on the next host: it and the next reached it`)
  assert.deepEqual(conversationsOf(f), [own], "the Fin's Session holds its one conversation, under its own ID")
  await f.w.close()
}

/** A located native session can take the next message without reconstructing the conversation. */
async function reopenKnown(): Promise<void> {
  const f = await world("claude")
  await f.w.restart()
  const message = { to: f.child, clientKey: "reconnect", text: "Continue labeling" }
  const sent = await f.w.agents.send(f.apex.caller, message)
  assert.ok(!("refused" in sent), JSON.stringify(sent))
  assert.equal(sent.continuity, "reopen")
  await f.w.settle(40)
  await f.w.restart()
  const repeated = await f.w.agents.send(f.apex.caller, message)
  assert.ok(!("refused" in repeated) && repeated.deduped && repeated.request === sent.request)
  assert.equal(f.prompts().filter(turn => turn.text.includes(message.text)).length, 1)
  await f.w.close()
}

/** A reopening that fails is said as failed, never as taken. */
async function reopenFails(): Promise<void> {
  const f = await world("claude")
  // Its records are there but can't be read: the next host can't reopen it, and nothing goes on in its place.
  f.w.options.resumeVerdict = async () => ({ kind: "unavailable", retry: true, reason: "Native session recovery evidence could not be read. Retry after its source is available." })
  await f.w.restart()
  const said = await f.send("Still there?")
  // That cause clears by itself, so the message waits to go again: said so, never as taken.
  assert.ok(!("refused" in said), JSON.stringify(said))
  assert.equal(said.delivery, "queued")
  assert.match(said.hears, /couldn't open labels's session yet \(The session's native verification is temporarily unavailable\. Mako will check it again before sending\.\)\. This is saved and goes again by itself/)
  const held = f.w.live.snapshot(f.conversation())!.requests.find(request => request.text.includes("Still there?"))!
  assert.equal(held.status, "held")
  assert.equal(held.retry?.cause, "launch-stalled", "native read failure keeps the short verification backoff")
  assert.equal(held.retry?.until, undefined, "native verification never waits for a quota reset")
  assert.ok(held.retry!.at - Date.now() > 5_000, "a check that answered it can't tell waits the first step")
  console.log(`reopen waits: "${said.hears}"`)
  await f.w.close()
  // A check that only ran out of time found nothing against the session: its message goes again in a second or two.
  const quick = await world("claude")
  quick.w.options.resumeVerdict = async () => ({ kind: "unavailable", retry: true, soon: true, reason: "Whether another process has this session open could not be checked." })
  await quick.w.restart()
  const asked = Date.now()
  await quick.send("Still there?")
  const soon = quick.w.live.snapshot(quick.conversation())!.requests.find(request => request.text.includes("Still there?"))!
  assert.equal(soon.status, "held")
  assert.ok(soon.retry!.at - asked <= 2_500, `a timed-out check is asked again soon, not in ${soon.retry!.at - asked} ms`)
  await quick.w.close()
  // One that doesn't clear (its harness is gone) refuses the message.
  const g = await world("claude")
  g.w.options.resumeVerdict = async () => ({ kind: "unavailable", reason: "The saved session's provider is not available." })
  await g.w.restart()
  const refused = await g.send("Still there?")
  assert.ok("refused" in refused, `said as taken: ${"hears" in refused ? refused.hears : ""}`)
  assert.equal(refused.refused, "unavailable")
  assert.match(refused.why, /didn't get this: Mako couldn't open its session\. .*provider is not available/)
  console.log(`reopen fails: refused, "${refused.why}"`)
  await g.w.close()
}

/** host-stall-fix: on Claude, on a model Claude refuses; `agents_move` to Claude with a model said "on Claude Code already". */
async function sameHarnessModel(): Promise<void> {
  const f = await world("claude", { model: "claude-opus-5-5" })
  const moved = await f.move("claude", { model: "claude-sonnet-5" })
  assert.ok(!("refused" in moved), JSON.stringify(moved))
  const one = moved.moved[0]!
  assert.notEqual(one.state, "here", `the repro: ${one.hears}`)
  assert.equal(one.state, "moved")
  assert.equal(one.runsOn, "claude-sonnet-5")
  assert.equal(f.w.store.edges().of(f.child)?.asked.model, "claude-sonnet-5", "its edge says what it runs on")
  const before = f.prompts().length
  const said = await f.send("Next batch, please.")
  assert.ok(!("refused" in said), JSON.stringify(said))
  await until("its next turn", () => f.prompts().length === before + 1)
  assert.equal(f.prompts().at(-1)!.settings?.model, "claude-sonnet-5", "its next turn runs on the model it was moved to")
  assert.equal(f.w.live.session(f.conversation())?.harness, "claude", "in the same harness")
  await f.w.settle(40, 20_000)
  // A message after that one names nothing: the process runs on what it was tuned to.
  const after = f.prompts().length
  await f.send("And the one after.")
  await until("the turn after", () => f.prompts().length === after + 1)
  assert.equal(f.prompts().at(-1)!.settings, undefined, "the retune rides one message, once")
  await f.w.settle(40, 20_000)
  // After a restart the session reopens on it.
  await f.w.restart()
  const starts = f.w.starts.length
  await f.send("After the restart.")
  await until("its session to reopen", () => f.w.starts.slice(starts).some((start) => start.conversation === f.conversation()))
  assert.equal(f.w.starts.slice(starts).find((start) => start.conversation === f.conversation())!.tuning?.model, "claude-sonnet-5", "a reopened session starts on it")
  const unknown = await f.move("claude", { model: "gpt-6.1-sol" })
  assert.ok("refused" in unknown || "refused" in (unknown.left?.[0] ?? {}), `a model Claude doesn't list is refused: ${JSON.stringify(unknown)}`)
  const again = await f.move("claude")
  assert.ok(!("refused" in again) && again.moved[0]!.state === "here", "a move naming nothing new is still a no-op")
  await f.w.settle(40, 20_000)
  console.log(`same harness: "${one.hears}"`)
  await f.w.close()
}

/** host-stall-fix's model came from Cursor (`claude-opus-5-5[cyber=false,...]`), borrow-build's from Codex (`gpt-6.1-sol`). */
async function carriedAcross(): Promise<void> {
  const claude = catalogs.claude
  assert.deepEqual(carriedTuning(claude, { model: "claude-opus-5-5[cyber=false,context=1m,effort=medium,fast=false]", options: { plan: false, fast: false } }), { model: "claude-opus-5-5", options: { fast: false } }, "Cursor's encoding goes as the model it names, with the options Claude has")
  assert.equal(carriedTuning(claude, { model: "gpt-6.1-sol", options: { effort: "high" } }), undefined, "a model Claude doesn't list goes as nothing")
  assert.deepEqual(carriedTuning(claude, { model: "claude-opus-5-5[1m]" }), { model: "claude-opus-5-5[1m]" }, "Claude's own bracketed alias stays")
  assert.deepEqual(carriedTuning(undefined, { model: "claude-opus-5-5[context=1m,fast=false]", options: { plan: false } }), { model: "claude-opus-5-5" }, "unread, only an encoding is dropped")
  assert.deepEqual(carriedTuning(undefined, { model: "claude-opus-5-5[1m]" }), { model: "claude-opus-5-5[1m]" })
  for (const [from, model, expected] of [
    ["cursor", "claude-opus-5-5[cyber=false,context=1m,effort=medium,fast=false]", "claude-opus-5-5"],
    ["codex", "gpt-6.1-sol", undefined],
  ] as const) {
    const f = await world(from)
    const id = randomUUID()
    const starts = f.w.starts.length
    const snapshot = await f.w.continueOn(f.conversation(), { kind: "move", move: { id, to: { harness: "claude", tuning: { model, options: { plan: false } } } } })
    assert.ok(snapshot)
    await until("the move to land", () => f.w.live.session(f.conversation())?.harness === "claude" && !f.w.live.switching(f.conversation()))
    await f.send("Go on.")
    await until("its Claude session", () => f.w.starts.slice(starts).some((start) => start.conversation === f.conversation() && start.harness === "claude"))
    const start = f.w.starts.slice(starts).find((each) => each.conversation === f.conversation() && each.harness === "claude")!
    assert.equal(start.tuning?.model, expected, `${from}'s ${model} onto Claude`)
    await f.w.settle(40, 20_000)
    console.log(`carried from ${from}: ${model} -> ${start.tuning?.model ?? "Claude's default"}`)
    await f.w.close()
  }
}

/**
 * host-stalls, 2026-11-16: its saved Claude session couldn't be resumed and isn't one its harness lost (`unavailable`
 * without `lost`), so the reopen refused to start a replacement. The person's host, from before #587, answered both of
 * its Apex's messages "host-stalls takes it now, as its next turn", 470 ms and 150 ms before that refusal, and nothing
 * ran. The send waits for the reopen and says it failed, whether the session was in memory (it wakes) or read in from
 * its journal with no located record (a transfer under the message's own ID).
 */
async function unresumableRefused(located: boolean): Promise<void> {
  let refuse = false
  const verdict = async (): Promise<ResumeVerdict> => refuse ? { kind: "unavailable", reason: "The native session identity or source has not been located." } : { kind: "resumable", record: "same" }
  const f = await world("claude", { resumeVerdict: verdict, ...(!located && { unlocated: ["claude"] }) })
  await f.w.crashed()
  refuse = true
  const before = f.prompts().length
  const said = await f.send("Third case: the Monitor.")
  assert.ok("refused" in said, `said as taken: ${"hears" in said ? said.hears : ""}`)
  assert.match(said.why, /didn't get this: Mako couldn't open its session\. The saved native session cannot be resumed/)
  await f.w.settle(40, 20_000)
  assert.equal(f.prompts().length, before, "nothing ran")
  console.log(`unresumable (${located ? "in memory" : "unlocated"}): "${said.why.slice(0, 90)}…"`)
  await f.w.close()
}

/** A host that comes back with less room must recover the same Fins, one at a time. */
async function lessRoom(): Promise<void> {
  for (const shutdown of ["restart", "crashed"] as const) {
    let limit = 3
    const started: string[] = []
    const w = new AgentsWorld({
      root: join(root, shutdown), finLimit: () => limit, resumeInSlices: true, noRoomWatch: true,
      script: async turn => {
        started.push(turn.conversation)
        await turn.world.hold(turn.conversation)
        return "Finished."
      },
    })
    try {
      const apex = await w.apex("claude", "full")
      for (const name of ["one", "two", "three"]) {
        const fin = await w.agents.start(apex.caller, { name, clientKey: name, harness: "codex", brief: { objective: name }, cwd: w.root, wake: "never" })
        assert.ok(!("refused" in fin) && fin.conversation)
      }
      await until("the three original turns", () => started.length === 3)
      const original = new Set(started)
      started.length = 0
      limit = 1
      await w[shutdown]()
      for (let i = 0; i < 3; i += 1) {
        await until(`${shutdown} recovery ${i + 1}`, () => started.length > i)
        assert.equal(started.length, i + 1)
        assert.equal([...original].filter(id => w.live.atWork(id)).length, 1)
        w.release(started[i]!)
      }
      await w.settle()
      assert.deepEqual(new Set(started), original)
      assert.equal(started.length, 3)
    } finally {
      await w.close()
    }
  }
}

/** `CASE=<name>` runs that one alone. */
const cases = { lessRoom, lostAfterExit: () => lostSession("closed"), lostAfterCrash: () => lostSession("crashed"), movedThenExit: () => movedThenRestarted("closed", "apex"), movedThenCrash: () => movedThenRestarted("crashed", "apex"), movedThenPerson: () => movedThenRestarted("closed", "person"), movedThenCrashPerson: () => movedThenRestarted("crashed", "person"), movedThenCut, movedStartFailed, movedThenHeld, reopenKnown, reopenFails, unresumableInMemory: () => unresumableRefused(true), unresumableUnlocated: () => unresumableRefused(false), sameHarnessModel, carriedAcross }
try {
  for (const [name, run] of Object.entries(cases)) if (!process.env.CASE || process.env.CASE === name) await run()
  console.log("fin reopen ok")
} finally {
  rmSync(root, { recursive: true, force: true })
}
