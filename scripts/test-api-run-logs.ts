import assert from "node:assert/strict"
import { z } from "zod"
import { randomUUID } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Payload, RuntimeThreads, serveRuntime, threadStream, MAX_EVENT_BYTES, PROTOCOL_VERSION, type Operation, type Reply } from "@mako/protocol"
import { createFakeGateway } from "@mako/protocol/fake-gateway"
import { API_RUN_LOG_GENERATION, ApiRunStartSchema, apiRunLog, isApiRunLog, type ApiRunBound } from "@mako/protocol/device-runs"
import { ApiRunStarts } from "@mako/host/conversations/api-runs"
import { RUN_LOG_IDLE_MS, RunLogs, RunLogStore } from "@mako/host/conversations/run-logs"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { LiveStartOptions } from "@mako/host/contracts/live-conversations"

/**
 * A public API run on a device writes its tree's events into a log in the account, as a cloud run's machine writes its
 * Thread's (`RunLogs`): the run's own conversations and its Fins' here, nothing else of this device's, cut to what the
 * gateway carries; and what it owes the log outlives a dropped link and a restarted host, recorded once.
 */

// SAFETY: a host event as a live driver emits one, filled only as far as `RunLogs` and the gateway's line read it.
const batch = (conversation: string, text = "words"): HostEvent => ({ type: "live-batch", batch: { id: conversation, revision: 2, updates: [{ kind: "text", id: "m-1", text }] } }) as never
const SentSchema = z.object({ payload: z.object({ batch: z.object({ id: z.string(), historyChanged: z.boolean().optional(), updates: z.array(z.unknown()) }) }) })
const conversationOf = (text: string) => SentSchema.parse(JSON.parse(text)).payload.batch.id

/** Its start opens the log before its harness starts, places it once its Thread is known, and answers it. */
{
  const bound: ApiRunBound = { key: "key-1", name: "CI", places: ["device:d-1"] }
  const conversationId = randomUUID()
  const launch = ApiRunStartSchema.parse({ remote: "https://github.com/acme/app", access: "full", conversationId, requestId: randomUUID(), text: "Fix it.", title: "Fix it", bound })
  const steps: string[] = []
  let running: { harness: string; modeId: string; folder: string } | undefined
  const api = new ApiRunStarts({
    self: async () => ({ name: "Studio", apiRuns: true }),
    checkout: async () => ({ folder: "/repos/app" }),
    plan: async (input) => {
      const options: LiveStartOptions = { modeId: "build", conversationId: input.conversationId }
      return { harness: "opencode", options, access: "full" }
    },
    start: async (harness) => {
      steps.push("start")
      running = { harness, modeId: "build", folder: "/repos/app/.worktrees/run" }
    },
    running: () => running,
    thread: () => (running ? "thread-1" : undefined),
    bind: () => void steps.push("bind"),
    bindTurn: () => {},
    prompt: async () => {},
    asked: () => false,
    logs: {
      open: async (log, conversation) => void steps.push(`open ${log} ${conversation}`),
      placed: async (log, thread) => void steps.push(`placed ${log} ${thread}`),
    },
  })
  const started = await api.start(launch)
  const log = apiRunLog(conversationId)
  assert.ok(isApiRunLog(log) && log === `rl-${conversationId.replaceAll("-", "")}`, "named from its conversation, as the account names it")
  assert.deepEqual(steps, [`open ${log} ${conversationId}`, "start", "bind", `placed ${log} thread-1`], "kept before its harness starts")
  assert.equal(started.log, log, "the answer names the log, which the account reads from then on")
  console.log("ok - an API run's start opens its log before its harness starts and answers it")
}

/** Only the run's tree's batches go into its log: its conversations, a harness switch's, its Fins'; never the person's. */
{
  const root = mkdtempSync(join(tmpdir(), "mako-run-logs-"))
  try {
    const store = new RunLogStore(join(root, "run-logs"))
    const sent: Array<{ log: string; conversation: string; text: string; compact: string | undefined }> = []
    const placed = new Map<string, string>()
    const parents = new Map<string, string>([["fin-thread", "run-thread"], ["fin-fin-thread", "fin-thread"], ["person-fin", "person-thread"]])
    let clock = 0
    const releases: string[] = []
    const logs = new RunLogs(store, {
      threadOf: (conversation) => placed.get(conversation),
      ancestors: (thread) => {
        const chain: string[] = []
        for (let at = parents.get(thread); at; at = parents.get(at)) chain.push(at)
        return chain
      },
      emit: (to, event, _trace, compact) => (sent.push({ log: to, conversation: conversationOf(event.text), text: event.text, compact: compact?.text }), true),
      release: (log) => (releases.push(log), true),
      now: () => clock,
    })
    logs.own(batch("c-person"))
    assert.equal(sent.length, 0, "with no run here, nothing goes anywhere")
    const log = apiRunLog(randomUUID())
    await logs.open(log, "c-run")
    logs.own(batch("c-run", "first words"))
    // Not placed yet: the run's own conversation goes by its start; a Fin's waits until it's placed.
    logs.own(batch("c-fin"))
    await logs.placed(log, "run-thread")
    placed.set("c-run", "run-thread").set("c-switched", "run-thread").set("c-fin", "fin-thread").set("c-fin-fin", "fin-fin-thread").set("c-person", "person-thread").set("c-person-fin", "person-fin")
    for (const conversation of ["c-switched", "c-fin", "c-fin-fin", "c-person", "c-person-fin"]) logs.own(batch(conversation))
    // SAFETY: another host event, which `RunLogs` passes over by its type alone.
    logs.own({ type: "threads" } as never)
    assert.deepEqual(sent.map((each) => [each.log, each.conversation]), [[log, "c-run"], [log, "c-switched"], [log, "c-fin"], [log, "c-fin-fin"]], "the run, its harness switch and its Fins, in order; the person's own Threads never")
    // A batch past what the gateway carries goes as the notice to read the conversation again, as a cloud run's.
    logs.own(batch("c-run", "x".repeat(MAX_EVENT_BYTES)))
    const notice = SentSchema.parse(JSON.parse(sent.at(-1)!.text))
    assert.deepEqual([notice.payload.batch.historyChanged, notice.payload.batch.updates.length], [true, 0], "too large: the notice, never the batch")
    clock = RUN_LOG_IDLE_MS - 1
    logs.sweep()
    assert.deepEqual(releases, [], "at work, it's kept")
    clock = RUN_LOG_IDLE_MS
    logs.sweep()
    assert.deepEqual(releases, [log], "idle, it's let go; its next batch holds it again")
    console.log("ok - only an API run's tree's batches go into its log, cut to what the gateway carries")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/**
 * Off the network mid-turn, then the host restarts before it's back: what the turn did reaches the log once it is, in
 * order, none lost and none twice, a resend of one the log took before the restart included.
 */
{
  const root = mkdtempSync(join(tmpdir(), "mako-run-logs-"))
  const gateway = createFakeGateway()
  try {
    const log = apiRunLog(randomUUID())
    const generation = await gateway.assign(log, "d-studio")
    assert.equal(generation, API_RUN_LOG_GENERATION, "the account's making of it runs it under the first generation")
    const folder = join(root, "run-logs")
    const handle = async (operation: Operation): Promise<Reply> => ({ v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.of(null) })
    /** A host: its store and its runtime's Threads as `CloudAccounts` makes them, with what it owes claimed again. */
    const host = () => {
      const store = new RunLogStore(folder)
      const threads = new RuntimeThreads({ numbers: store, owed: store, claims: store.held() })
      const emit = (text: string) => {
        if (threads.generation(log) === undefined) threads.assign(log, API_RUN_LOG_GENERATION)
        return threads.emit(log, Payload.of(text))
      }
      return { store, threads, emit }
    }
    const first = host()
    await first.store.open(log, "c-run")
    const link = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-studio", build: "test", threads: first.threads, handle })
    first.emit("turn started")
    while (first.threads.stats()[0]?.waiting) await new Promise((resolve) => setImmediate(resolve))
    link.close()
    await link.done
    // Off the network: the turn goes on, and what it does waits, on disk too.
    for (const text of ["tool started", "tool done", "reply"]) first.emit(text)
    assert.equal(first.threads.stats()[0]!.waiting, 3)
    // The host stops before the network is back. The new one owes the same three, under the same numbers.
    const second = host()
    assert.deepEqual(second.threads.claims(), [{ threadId: log, generation: API_RUN_LOG_GENERATION }], "claimed again as it starts")
    assert.equal(second.threads.stats()[0]!.waiting, 3)
    const back = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-studio", build: "test", threads: second.threads, handle })
    second.emit("turn completed")
    while (second.threads.stats()[0]?.waiting) await new Promise((resolve) => setImmediate(resolve))
    const stream = (await gateway.connectClient({ kind: "client", client: "desktop", deviceId: "desk-1" })).subscribe({ stream: threadStream(log), after: 0 })
    const seen: unknown[] = []
    for (let i = 0; i < 5; i++) seen.push((await stream.next()).event.decode())
    assert.deepEqual(seen, ["turn started", "tool started", "tool done", "reply", "turn completed"], "in order, none lost")
    back.close()
    await back.done
    // A host that stopped after the log took an event, before its acknowledgement came, owes it still: sent again, once.
    const owedLine = readFileSync(join(folder, `${log}.owed.jsonl`), "utf8")
    assert.equal(owedLine, "", "everything paid, the file is empty")
    second.store.owe(log, API_RUN_LOG_GENERATION, { localSeq: 2, event: Payload.of("tool started").text })
    const third = host()
    const last = await serveRuntime(await gateway.connectRuntime(), { runtimeId: "d-studio", build: "test", threads: third.threads, handle })
    while (third.threads.stats()[0]?.waiting) await new Promise((resolve) => setImmediate(resolve))
    third.emit("next turn")
    assert.equal((await stream.next()).event.decode(), "next turn", "the resend was taken once: nothing between")
    last.close()
    console.log("ok - a device off the network mid-turn and restarted: its run's log gets everything once it's back, in order, once")
  } finally {
    await gateway.close()
    rmSync(root, { recursive: true, force: true })
  }
}
