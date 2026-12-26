// Mako's primer on a harness without a slot of its own reaches the model in
// Mako's note, through LiveConversations with an injected driver and the
// host's own note (`makoNote`). After anything that may have dropped it from
// the transcript (a compaction, a rewind, a refused send that carried it,
// another binding), the next accepted prompt carries it again; a new process
// resuming the same native session, or a refused send that carried nothing
// new, doesn't repeat it. Codex's primer, its turn's application context,
// follows the same rule, read from the thread's rollout.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { readFile } from "node:fs/promises"
import type { SpawnOptions } from "node:child_process"
import { mock } from "node:test"
import { z } from "zod"
import { processRunner } from "@mako/git/process-runner"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { makoNote } from "@mako/host/conversations/mako-note"
import { heardBy, noteHeard, standingLines, type ControlSaid } from "@mako/host/conversations/control-cadence"
import { MAKO_SERVER_INSTRUCTIONS, primerBlocks } from "@mako/host/contracts/primer"
import { withoutInstructions } from "@mako/host/contracts/mcp-reach"
import { OpenCode } from "@opencode/client"
import { controlNote, notedPrompt } from "@mako/host/base/control-launch"
import { skillsBlock } from "@mako/host/contracts/skill-reach"
import { ToolDelivery } from "@mako/host/harnesses/tool-delivery"
import { acpPromptBlocks } from "@mako/host/harnesses/acp-prompt"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { GROK_LAYER } from "@mako/host/harnesses/grok/layer"
import { DEVIN_LAYER } from "@mako/host/harnesses/devin/layer"
import { cursorLayer } from "@mako/host/harnesses/cursor/layer"
import { promptText } from "@mako/host/harnesses/cursor/sdk/driver"
import { claudeLayer } from "@mako/host/harnesses/claude/layer"
import { claudeInputContent } from "@mako/host/harnesses/claude/input"
import { codexLayer } from "@mako/host/harnesses/codex/layer"
import { codexInput } from "@mako/host/harnesses/codex/input"
import { opencodeLayer } from "@mako/host/harnesses/opencode/layer"
import { openCodeLegacyFetch } from "@mako/host/harnesses/opencode/legacy-api"
import { claudeSdkOptions } from "@mako/host/harnesses/claude/sdk-options"
import { configureOpenCodePrimer } from "@mako/host/harnesses/opencode/primer-file"
import { createCodexEngine } from "@mako/host/harnesses/codex-app"
import { admitted } from "./fixtures/admitted-start.ts"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { CONTEXT_COMPACTED } from "@mako/host/contracts/native-activity"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const FIXTURE = "Injected driver fixture"
/** What Codex's thread/start and thread/resume carry of Mako's `mako` server. */
const OpenedSchema = z.object({ config: z.object({ mcp_servers: z.object({ mako: z.object({ url: z.string() }) }) }) })
const BLOCKS = primerBlocks({ role: "thread", noRecipe: false, computer: true }).map((block) => block.text)
const FILE_LINK = "Link files with ordinary Markdown links to their absolute path, optionally followed by :line, so the person can open them."
const carries = (text: string) => BLOCKS.every((block) => text.includes(block))
const carriesAny = (text: string) => BLOCKS.some((block) => text.includes(block))

const waitFor = async (predicate: () => boolean, message: string) => {
  const timeout = Date.now() + 3_000
  while (!predicate()) {
    if (Date.now() >= timeout) throw new Error(message)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

/** `idleMs`: the process hibernates once idle that long, and the next message resumes its session in a new one. */
function primerHost(options: { idleMs?: number; harness?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "mako-primer-delivery-"))
  const id = randomUUID()
  const sent: string[] = []
  let starts = 0
  let refuse = false
  let owner: LiveConversations
  const harness = options.harness ?? "test-provider"
  const state = (status: LiveSessionState["status"], connection: LiveSessionState["connection"] = "connected"): LiveSessionState => ({
    id, nativeId: id, nativePath: join(root, "native-session"), harness, cwd: root, status, connection, modes: [], currentMode: null, configOptions: [],
  })
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    approvalEvidence: { kind: "submission-only", reason: FIXTURE },
    launchEnvironment: { kind: "unavailable", reason: FIXTURE },
    nativeIdentity: { kind: "unavailable", reason: FIXTURE },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: FIXTURE, feedback: { kind: "next-message", reason: FIXTURE } },
    backgroundStop: { kind: "ends-with-turn", evidence: FIXTURE },
    turnRecovery: { kind: "manual", reason: FIXTURE },
    resume: fixtureResume(),
    provider: harness,
    available: () => true,
    start: async () => {
      starts += 1
      return state("ready")
    },
    prompt: async (_id, text, _attachments, _settings, dispatch) => {
      if (refuse) {
        refuse = false
        throw new Error("The harness refused the message")
      }
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push(text)
      owner.observe({ type: "live-session", session: state("running") })
      owner.observe({ type: "live-update", id, update: { kind: "text", text: "Done." } })
      setTimeout(() => owner.observe({ type: "live-session", session: state("ready") }), 0)
    },
    permission: async () => {},
    cancel: async () => {},
    close: () => {},
    setMode: async () => {},
  }
  owner = new LiveConversations({
    appPath: root,
    root: join(root, "journals"),
    driver: () => driver,
    history: async () => null,
    emit: () => {},
    controlInstructions: makoNote({
      cloudMachine: false,
      launchedWith: () => undefined,
      controlLine: () => undefined,
      ownSlot: () => false,
      notices: () => [],
    }),
    ...options.idleMs !== undefined && {
      providerIdleMs: options.idleMs,
      resumeVerdict: async () => ({ kind: "resumable" as const, record: "same" as const }),
    },
  })
  const settled = () => (owner.snapshot(id)?.requests ?? []).every((request) => request.status === "completed" || request.status === "failed")
  return {
    id,
    owner,
    starts: () => starts,
    hibernated: () => owner.snapshot(id)?.session.connection === "hibernated",
    start: () => owner.start(harness, root, { conversationId: id }),
    send: async (text: string) => {
      const before = sent.length
      owner.submit(id, randomUUID(), text)
      await waitFor(() => sent.length === before + 1 && settled(), `"${text}" never went`)
      return sent.at(-1)!
    },
    refused: async (text: string) => {
      refuse = true
      owner.submit(id, randomUUID(), text)
      await waitFor(() => owner.snapshot(id)?.session.status === "failed", `"${text}" was never refused`)
    },
    observe: (event: Parameters<LiveConversations["observe"]>[0]) => owner.observe(event),
    cleanup: async () => {
      await owner.stop()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

type Host = ReturnType<typeof primerHost>

/**
 * One way the model can miss the primer: after `lose`, the next accepted prompt carries it. `kept`: what happened
 * leaves it in the transcript, so the next prompt doesn't repeat it.
 */
async function primerAfter(lose: (host: Host) => Promise<void>, options: { idleMs?: number; harness?: string; kept?: boolean } = {}) {
  const host = primerHost(options)
  try {
    await host.start()
    assert.ok(carries(await host.send("First")), "the first prompt carries the primer")
    assert.ok(BLOCKS.some(block => block.includes(FILE_LINK)), "the common primer includes clickable absolute file guidance")
    assert.equal(carriesAny(await host.send("Second")), false, "a prompt after it doesn't repeat it")
    await lose(host)
    if (options.kept) assert.equal(carriesAny(await host.send("Next")), false, "the transcript still holds it, so the next prompt doesn't repeat it")
    else assert.ok(carries(await host.send("Next")), "the next accepted prompt carries the primer again")
  } finally {
    await host.cleanup()
  }
}

const running = (host: Host, status: "running" | "ready") =>
  host.observe({ type: "live-session", session: { ...host.owner.snapshot(host.id)!.session, status } })

const cases: Array<[string, () => Promise<void>]> = [
  ["a send that failed", () => primerAfter((host) => host.refused("Refused"), { kept: true })],
  ["a send that failed carrying it", () => primerAfter(async (host) => {
    host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
    await host.refused("Refused")
  })],
  ["a compaction", () => primerAfter(async (host) => host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } }))],
  ["a compaction the harness starts", () => primerAfter(async (host) => {
    running(host, "running")
    host.observe({ type: "live-activity", id: host.id, activity: { kind: "compacting" } })
    running(host, "ready")
  })],
  ["a rewind", () => primerAfter(async (host) => host.observe({ type: "live-rewound", id: host.id, run: "run-1" }))],
  ["a new process for the binding", () => primerAfter(async (host) => {
    const starts = host.starts()
    await waitFor(host.hibernated, "the idle provider never hibernated")
    await waitFor(() => host.starts() === starts, "the provider started again before the next message")
  }, { idleMs: 15, kept: true })],
]

// The real common note/queue path, with each note-backed harness's identity.
// The injected transport observes exactly what LiveConversations hands it; no model is called.
for (const harness of ["cursor", "grok", "devin"]) {
  cases.push([`${harness} compaction`, () => primerAfter(async host => {
    host.observe({ type: "live-update", id: host.id, update: { kind: "event", label: CONTEXT_COMPACTED } })
  }, { harness })])
  cases.push([`${harness} resume`, () => primerAfter(async host => {
    await waitFor(host.hibernated, `${harness} never hibernated`)
  }, { harness, idleMs: 15, kept: true })])
}

// Use the production input serializers. A retained system slot in this fixture never incorporates a resume's
// configuration. Every change must therefore reach the next prompt even if the launch file itself is current.
const TextBlocks = z.array(z.object({ type: z.literal("text"), text: z.string() })).transform(items => items[0]!.text)
const PromptBody = z.object({ text: z.string() })
const acp = (text: string) => TextBlocks.parse(acpPromptBlocks(text, [], {}))
const openCode = async (text: string) => {
  let captured = ""
  const transport: typeof fetch = async (_url, init) => {
    captured = PromptBody.parse(JSON.parse(String(init?.body))).text
    return Response.json({ data: { id: "fixture" } })
  }
  for (const send of [transport, openCodeLegacyFetch(transport)]) {
    captured = ""
    const client = OpenCode.make({ baseUrl: "http://localhost", fetch: send })
    await client.session.prompt({ sessionID: "session", id: "fixture", text, files: [] })
    assert.equal(captured, text)
  }
  return captured
}
for (const [name, layer, serialize] of [
  ["claude", claudeLayer.capabilities, async (text: string) => TextBlocks.parse(await claudeInputContent(text, []))],
  ["codex", codexLayer.capabilities, (text: string) => TextBlocks.parse(codexInput(text, []))],
  ["cursor", cursorLayer.capabilities, (text: string) => promptText(text, [])],
  ["grok", GROK_LAYER, acp],
  ["devin", DEVIN_LAYER, acp],
  ["antigravity", antigravityAcp.layer, acp],
  ["opencode", opencodeLayer.capabilities, openCode],
] as const) cases.push([name + " changed rules", async () => {
  const tools = { computerUrl: "http://localhost/computer", makoUrl: "http://localhost/mako", token: "" }
  const own = layer.instructions.kind === "native"
  // Seen to hold the slot past a compaction (`scripts/prove-instructions-stay.ts`), so what it holds isn't said again then.
  const stays = layer.instructionsStay !== undefined
  assert.equal(stays, ["claude", "opencode", "antigravity"].includes(name))
  const project = (mark: string) => ({ id: "project-files" as const, text: "Project " + mark })
  let delivery: ToolDelivery
  let mark = "A"
  let at = { bindingId: "binding", generation: 1, nativeId: "session", cwd: "/work", scope: "account-a" }
  const launch = (kind: "new" | "resume" | "fork") => {
    delivery = new ToolDelivery(tools)
    delivery.follow({
      conversationId: at.bindingId, emit() {}, conversationTools: tools,
      projectInstructions: { block: project(mark), paths: [], fallbackNames: [] },
      ...kind === "resume" && { resume: at.nativeId },
      ...kind === "fork" && { fork: { nativeId: "parent", runId: "point" } },
    }, layer)
  }
  const note = makoNote({
    cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined,
    layer: () => layer, ownSlot: () => own, delivery: () => delivery, notices: () => [],
    skills: async () => skillsBlock([{ name: "guide", description: "Guide " + mark }]),
    projectFiles: async () => project(mark),
  })
  let said: ControlSaid | undefined
  const send = async (compacted = false) => {
    const current = await note(at.bindingId, "thread", { role: "thread" })
    if (name === "codex") {
      assert.equal(current.turnInstructions?.find(block => block.id === "project-files")?.text, project(mark).text)
      assert.equal(current.turnInstructions?.some(block => block.id === "routes"), delivery!.thread === "offered")
    }
    const heard = heardBy(said, said && noteHeard(said, said.nativeId!, at.cwd), at)
    const next = standingLines(heard, at, { ...current.standing, "rules:you": "Rule " + mark }, compacted ? delivery!.slot : current.opening)
    const input = await serialize(notedPrompt(controlNote(next.lines), "Go"))
    said = next.said
    return input
  }
  launch("new")
  const first = await send()
  assert.match(first, /Rule A/)
  assert.equal(carries(first), !own, "no duplicate native primer")
  assert.equal(first.includes("Project A"), !own)
  assert.equal(await send(), "Go")
  mark = "B"
  const warm = await send()
  assert.match(warm, /Rule B/)
  assert.match(warm, /Guide B/)
  assert.equal(warm.includes("Project B"), name !== "codex")
  assert.ok(!carriesAny(warm))
  assert.equal(await send(), "Go")
  at.generation++
  launch("resume")
  assert.equal(await send(), "Go", "same transcript after a cold open")
  mark = "C"
  at.generation++
  launch("resume")
  const cold = await send()
  assert.match(cold, /Rule C/)
  assert.equal(cold.includes("Project C"), name !== "codex")
  assert.equal(await send(), "Go")
  delivery!.record("mako", "unavailable")
  const lost = await send()
  assert.match(lost, /unavailable/)
  assert.doesNotMatch(lost, /skill read|agents_start/)
  assert.equal(await send(), "Go")
  delivery!.record("mako", "offered")
  assert.match(await send(), /Guide C/)
  at.scope = "account-b"
  assert.match(await send(), /Rule C/)
  said = undefined
  const compacted = await send(true)
  assert.match(compacted, /Rule C/, "a compaction drops what only the transcript held")
  assert.equal(carries(compacted), name !== "codex" && !stays, "and nothing the system prompt or the developer channel holds")
  assert.equal(compacted.includes("Project C"), name !== "codex" && !stays)
  at = { ...at, bindingId: "child", nativeId: "copy" }
  launch("fork")
  const forked = await send()
  assert.match(forked, /Rule C/)
  assert.equal(carries(forked), name !== "codex", "a fork may go on with an older slot")
  at = { ...at, bindingId: "portable", nativeId: "new" }
  launch("new")
  const portable = await send()
  assert.match(portable, /Rule C/)
  assert.equal(carries(portable), !own)
  assert.equal(await send(), "Go")
  console.log(name, "note bytes", { fresh: Buffer.byteLength(first) - 2, changed: Buffer.byteLength(warm) - 2, stable: 0 })
}])

cases.push(["native instruction slots", async () => {
  const root = mkdtempSync(join(tmpdir(), "mako-primer-slots-"))
  const tools = { token: "fixture", makoUrl: "http://127.0.0.1:1/mako", computerUrl: "http://127.0.0.1:1/computer" }
  const instructions = BLOCKS.join("\n\n")
  const id = randomUUID()
  const options = (resume?: string) => admitted("claude", {
    conversationId: id, resume, emit: () => {}, conversationTools: tools,
    mcpSnapshot: async () => ({ cwd: root, generatedAt: 0, servers: [], providers: [] }),
  }, { env: {} })
  let primerFolder: string | undefined
  const codex = createCodexEngine({ dataRoot: root })
  const originalSpawn = processRunner.spawn
  let fixtureStderr = ""
  // Only replace the native executable with a fixture. The production engine still
  // constructs turn/start and exchanges it over real child stdin/stdout.
  const spawn = mock.method(processRunner, "spawn", (_command: string, args: readonly string[], settings: SpawnOptions) => {
    assert.deepEqual(args, ["app-server", "-c", "thread_unload_delay_secs=0"])
    const child = originalSpawn(process.execPath, [resolve("scripts/fixtures/primer-app-server.mjs")], settings)
    child.stderr?.on("data", chunk => { fixtureStderr += String(chunk) })
    return child
  })
  const states: LiveSessionState[] = []
  try {
    for (const phase of ["start", "resume", "after compaction"]) {
      const input = options(phase === "start" ? undefined : id)
      const configured = await claudeSdkOptions(root, input, input.trace)
      assert.deepEqual(configured.options.systemPrompt, { type: "preset", preset: "claude_code", append: instructions }, `Claude ${phase}: native preset append keeps the full primer`)
      assert.equal(configured.options.resume, input.resume)

      const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ instructions: ["person.md"], model: "fixture" }) }
      // The unique suffix gives this fixture sole ownership of the hashed temp file.
      await configureOpenCodePrimer(env, `${instructions}\nFixture ${root}`)
      const config = z.object({ instructions: z.array(z.string()), model: z.string() }).parse(JSON.parse(env.OPENCODE_CONFIG_CONTENT))
      assert.equal(config.instructions[0], "person.md")
      assert.equal(config.model, "fixture")
      const file = config.instructions[1]!
      primerFolder = dirname(file)
      assert.ok((await readFile(file, "utf8")).includes(FILE_LINK), `OpenCode ${phase}: the configured instruction file carries file guidance`)
    }

    const log = join(root, "calls.jsonl")
    const open = async (resume?: string) => codex.start(root, admitted("codex", {
      conversationId: id, resume, conversationTools: tools,
      emit: event => { if (event.type === "live-session") states.push(event.session) },
    }, { env: { CODEX_EXECUTABLE: process.execPath, PATH: process.env.PATH, PRIMER_CALLS: log, PRIMER_ROLLOUT: join(root, "rollout.jsonl") } }))
    const send = async (text: string, project?: string) => {
      const turnInstructions = project && [...primerBlocks({ role: "thread", noRecipe: false, computer: true }), { id: "project-files" as const, text: project }]
      await codex.prompt(id, text, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {}, ...turnInstructions && { turnInstructions } })
      await waitFor(() => states.at(-1)?.status === "ready", "the fixture turn never ended")
    }
    // [what it sends, whether that turn carries the primer]
    const expected: Array<[string, boolean, string | undefined]> = []
    const turn = async (text: string, primer: boolean, project?: string) => { await send(text, project); expected.push([text, primer, project]) }
    await open()
    await turn("first", true)
    await codex.compact(id, randomUUID())
    await waitFor(() => states.at(-1)?.status === "ready", "the immediate compaction never ended")
    await turn("immediately after compaction", true)
    // The fixture records only context entries that changed. A resume proves the rollout actually received them.
    await codex.close(id)
    await open("fixture-thread")
    await turn("second", false)
    await codex.compact(id, randomUUID())
    await waitFor(() => states.at(-1)?.status === "ready", "the fixture compaction never ended")
    await turn("after compaction", true)
    await turn("then", false)
    await codex.close(id)
    await open("fixture-thread")
    await turn("after resume", false)
    await turn("resumed again", false)
    await codex.close(id)
    await open("fixture-thread")
    await codex.compact(id, randomUUID())
    await waitFor(() => states.at(-1)?.status === "ready", "the fixture compaction never ended")
    await turn("compacted after a resume", true)
    await codex.close(id)
    await open()
    await turn("a new thread", true)
    await turn("first project", true, "Project A")
    await turn("interrupted project", true, "Project B")
    await turn("changed project", true, "Project B")
    const rollout = await readFile(join(root, "rollout.jsonl"), "utf8")
    assert.ok(rollout.includes("Project B"), "an interrupted delivery may leave keys cached without writing the new text")
    await turn("unchanged project", false, "Project B")
    await codex.compact(id, randomUUID())
    await waitFor(() => states.at(-1)?.status === "ready", "the changed project never compacted")
    await turn("after changing and compacting", true, "Project B")
    const frames = (await readFile(log, "utf8")).trim().split("\n").map(line => z.object({ method: z.string(), params: z.unknown().optional() }).parse(JSON.parse(line)))
    const turns = frames.filter(frame => frame.method === "turn/start")
    assert.equal(turns.length, expected.length)
    for (const [index, frame] of turns.entries()) {
      const [text, primer, project] = expected[index]!
      const params = z.object({ additionalContext: z.record(z.string(), z.object({ kind: z.literal("application"), value: z.string() })).optional(), input: z.array(z.object({ text: z.string() })) }).parse(frame.params)
      assert.equal(params.input.map(item => item.text).join(""), text)
      if (primer) assert.deepEqual(Object.values(params.additionalContext ?? {}).map((entry) => entry.value), [...BLOCKS, ...project ? [project] : [], MAKO_SERVER_INSTRUCTIONS], `Codex "${text}" carries the primer, with the server's instructions, as the turn's developer application context, a block an entry`)
      else assert.equal(params.additionalContext, undefined, `Codex "${text}": the transcript holds the primer, so the turn leaves it out`)
      assert.equal(params.input.some(item => item.text.includes(FILE_LINK)), false, "the primer never replaces the person's words")
    }
    assert.ok(frames.some(frame => frame.method === "thread/resume"))
    const opened = frames.filter(frame => frame.method === "thread/start" || frame.method === "thread/resume")
    assert.ok(opened.length >= 2)
    for (const frame of opened) {
      const params = OpenedSchema.parse(frame.params)
      assert.equal(params.config.mcp_servers.mako.url, withoutInstructions(tools.makoUrl), `Codex's ${frame.method} reaches mako without its instructions`)
    }
    assert.ok(frames.some(frame => frame.method === "thread/compact/start"))
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nfixture spawns=${spawn.mock.callCount()}\n${fixtureStderr}`, { cause: error })
  } finally {
    try { await codex.close(id) } finally {
      spawn.mock.restore()
      if (primerFolder) rmSync(primerFolder, { recursive: true, force: true })
      rmSync(root, { recursive: true, force: true })
    }
  }
}])

cases.push(["a different binding's instruction slot", async () => {
  const note = makoNote({
    cloudMachine: false,
    launchedWith: () => undefined,
    controlLine: () => undefined,
    ownSlot: (conversation, binding) => conversation === "conversation" && binding === "with-slot",
    projectFiles: async (conversation, binding) => ({ id: "project-files", text: `${conversation}/${binding}` }),
    notices: () => [],
  })
  const withSlot = await note("with-slot", "conversation", { role: "thread" })
  assert.equal(withSlot.standing.routes, undefined, "the new binding already has the primer in its system prompt")
  assert.equal(withSlot.standing["project-files"], undefined)
  const fallback = await note("without-slot", "conversation", { role: "thread" })
  assert.ok(fallback.standing.routes)
  assert.equal(fallback.standing["project-files"], "conversation/without-slot", "trust follows the binding that opened the folder")
}])

cases.push(["another binding", async () => {
  const note = makoNote({ cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => false, notices: () => [] })
  const standing = (await note("binding-a", "conversation", { role: "thread" })).standing
  const a = { bindingId: "binding-a", generation: 1, nativeId: "native-a", cwd: "/work" }
  const heard = standingLines(heardBy(undefined, undefined, a), a, standing)
  assert.ok(carries(heard.lines.join("\n")), "the first binding hears the primer")
  assert.equal(standingLines(heardBy(heard.said, undefined, a), a, standing).lines.length, 0, "and not again")
  const replaced = (await note("binding-b", "conversation", { role: "thread" })).standing
  const b = { bindingId: "binding-b", generation: 1, nativeId: "native-b", cwd: "/work" }
  assert.ok(carries(standingLines(heardBy(heard.said, undefined, b), b, replaced).lines.join("\n")), "the binding that replaces it hears it whole")
}])

const failed: string[] = []
for (const [name, run] of cases) {
  try {
    await run()
    console.log(`  ok: the primer after ${name}`)
  } catch (error) {
    failed.push(name)
    console.log(`  FAIL: the primer after ${name}: ${error instanceof Error ? error.stack : String(error)}`)
  }
}
assert.deepEqual(failed, [], `the primer was lost after ${failed.join(", ")}`)
console.log("primer delivery: the next accepted prompt carries the primer after a compaction, a rewind, a refused send that carried it or another binding, and not after a new process on the same native session; Codex's follows its rollout")
