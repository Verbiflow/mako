// A Thread's storage line reaches its agent on its next turn through Mako's note (`makoNote`'s notices), the one path
// every harness's prompt takes, and each harness's own input serializer carries it to the model. It goes to the Thread
// that wrote the files and was at work, once: never to the Thread that started it, a sibling, or a finished Fin. The
// injected transport observes what LiveConversations hands it; no model is called.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { OpenCode } from "@opencode/client"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { makoNote } from "@mako/host/conversations/mako-note"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import { ThreadIdSchema, type ThreadId } from "@mako/host/contracts/thread-identity"
import { acpPromptBlocks } from "@mako/host/harnesses/acp-prompt"
import { claudeInputContent } from "@mako/host/harnesses/claude/input"
import { codexInput } from "@mako/host/harnesses/codex/input"
import { promptText } from "@mako/host/harnesses/cursor/sdk/driver"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { openCodeLegacyFetch } from "@mako/host/harnesses/opencode/legacy-api"
import { ThreadFootprints, type FootprintRoots } from "@mako/host/workspaces/thread-footprints"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const FIXTURE = "Injected driver fixture"
const GB = 1024 ** 3
const root = mkdtempSync(join(tmpdir(), "mako-footprint-delivery-"))
const id = () => ThreadIdSchema.parse(randomUUID())

const waitFor = async (predicate: () => boolean, message: string) => {
  const timeout = Date.now() + 3_000
  while (!predicate()) {
    if (Date.now() >= timeout) throw new Error(message)
    await new Promise<void>((resolve) => setTimeout(resolve, 5))
  }
}

// The production input serializers: what each harness hands its model of the prompt Mako prepared.
const TextBlocks = z.array(z.object({ type: z.literal("text"), text: z.string() })).transform((items) => items.map((item) => item.text).join("\n"))
const PromptBody = z.object({ text: z.string() })
const acp = (text: string) => TextBlocks.parse(acpPromptBlocks(text, [], {}))
const openCode = async (text: string) => {
  let captured = ""
  const transport: typeof fetch = async (_url, init) => {
    captured = PromptBody.parse(JSON.parse(String(init?.body))).text
    return Response.json({ data: { id: "fixture" } })
  }
  const client = OpenCode.make({ baseUrl: "http://localhost", fetch: openCodeLegacyFetch(transport) })
  await client.session.prompt({ sessionID: "session", id: "fixture", text, files: [] })
  return captured
}
const HARNESSES = [
  ["claude", async (text: string) => TextBlocks.parse(await claudeInputContent(text, []))],
  ["codex", (text: string) => TextBlocks.parse(codexInput(text, []))],
  ["cursor", (text: string) => promptText(text, [])],
  ["grok", acp],
  ["devin", acp],
  ["antigravity", acp],
  ["opencode", openCode],
] as const

/** One conversation of `thread` on `harness`, its note's notices read from `footprints`, as the host wires them. */
function conversation(harness: string, thread: ThreadId, footprints: ThreadFootprints) {
  const folder = mkdtempSync(join(root, `${harness}-`))
  const conversationId = randomUUID()
  const sent: string[] = []
  let owner: LiveConversations
  const state = (status: LiveSessionState["status"]): LiveSessionState => ({
    id: conversationId, nativeId: conversationId, nativePath: join(folder, "native-session"), harness, cwd: folder, status, connection: "connected", modes: [], currentMode: null, configOptions: [],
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
    start: async () => state("ready"),
    prompt: async (_id, text, _attachments, _settings, dispatch) => {
      dispatch.report({ kind: "submitted", source: "transport-call" })
      sent.push(text)
      owner.observe({ type: "live-session", session: state("running") })
      owner.observe({ type: "live-update", id: conversationId, update: { kind: "text", text: "Done." } })
      setTimeout(() => owner.observe({ type: "live-session", session: state("ready") }), 0)
    },
    permission: async () => {},
    cancel: async () => {},
    close: () => {},
    setMode: async () => {},
  }
  owner = new LiveConversations({
    appPath: folder,
    root: join(folder, "journals"),
    driver: () => driver,
    history: async () => null,
    emit: () => {},
    // As `core-conversations.ts` wires it: the conversation's Thread's line, taken once.
    controlInstructions: makoNote({
      cloudMachine: false, launchedWith: () => undefined, controlLine: () => undefined, ownSlot: () => false,
      notices: () => footprints.notices(thread),
    }),
  })
  const settled = () => (owner.snapshot(conversationId)?.requests ?? []).every((request) => request.status === "completed" || request.status === "failed")
  return {
    start: () => owner.start(harness, folder, { conversationId }),
    send: async (text: string) => {
      const before = sent.length
      owner.submit(conversationId, randomUUID(), text)
      await waitFor(() => sent.length === before + 1 && settled(), `"${text}" never went`)
      return sent.at(-1)!
    },
    stop: () => owner.stop(),
  }
}

/** A Shiver whose Fin wrote past 20 GB while at work; its lead, a sibling and a finished Fin wrote little or are done. */
async function shiver() {
  const sizes = new Map<string, number>()
  const roots = new Map<ThreadId, FootprintRoots>()
  const lead = id(), writer = id(), sibling = id(), finished = id()
  for (const thread of [lead, writer, sibling, finished]) roots.set(thread, { scratch: `/s/${thread}` })
  sizes.set(`/s/${lead}`, 2 * GB).set(`/s/${writer}`, 5 * GB).set(`/s/${sibling}`, 1 * GB).set(`/s/${finished}`, 5 * GB)
  let working: ThreadId[] = [lead, writer, sibling, finished]
  const file = join(root, `footprints-${randomUUID()}.json`)
  const footprints = new ThreadFootprints({
    file,
    threads: async () => [...roots.keys()],
    roots: (thread) => roots.get(thread) ?? {},
    working: () => working,
    ended: (thread) => thread === finished,
    measure: async ({ scratch = "" }) => {
      const bytes = sizes.get(scratch) ?? 0
      return { bytes, parts: { scratch: bytes, data: 0, worktree: 0 }, largest: [{ path: `${scratch}/target`, bytes: bytes * 0.8 }], logical: bytes, partial: false, lengths: false }
    },
  })
  await footprints.pass()
  sizes.set(`/s/${writer}`, 21 * GB).set(`/s/${finished}`, 22 * GB)
  working = [lead, writer, sibling]
  const crossed = await footprints.pass()
  return { file, footprints, lead, writer, sibling, finished, crossed }
}

const STORAGE = "Storage: this Thread's own files on this computer reached"
try {
  {
    const { crossed, writer, finished } = await shiver()
    assert.deepEqual(crossed.map((each) => [each.footprint.thread, each.told]).sort(), [[finished, false], [writer, true]].sort(),
      "both crossed; only the one at work, not finished, is told")
  }
  for (const [harness, serialize] of HARNESSES) {
    const { footprints, lead, writer, sibling, finished } = await shiver()
    const of = (thread: ThreadId) => conversation(harness, thread, footprints)
    const fin = of(writer), parent = of(lead), peer = of(sibling), done = of(finished)
    try {
      for (const each of [fin, parent, peer, done]) await each.start()
      const first = await serialize(await fin.send("Next step"))
      assert.equal(first.split(STORAGE).length - 1, 1, `${harness}: the writer's next turn carries the line once`)
      assert.ok(first.includes("21.0 GB") && first.includes(`/s/${writer}/target`) && first.includes("past 40.0 GB"), `${harness}: its size, biggest folder and next step`)
      assert.ok(first.includes("Next step"), `${harness}: with the message it came with`)
      assert.equal((await serialize(await fin.send("Another"))).includes(STORAGE), false, `${harness}: not again on the turn after`)
      for (const [name, other] of [["the Thread that started it", parent], ["its sibling", peer], ["a finished Fin", done]] as const)
        assert.equal((await serialize(await other.send("Hello"))).includes(STORAGE), false, `${harness}: ${name} hears nothing`)
    } finally {
      for (const each of [fin, parent, peer, done]) await each.stop()
    }
  }
  {
    // A line not yet heard survives a restart, and is heard once after it.
    const { file, writer } = await shiver()
    const again = new ThreadFootprints({ file, threads: async () => [writer], roots: () => ({}), working: () => [], measure: async () => assert.fail("nothing should be measured on restart") })
    assert.equal((await again.notices(writer)).length, 1, "kept across a restart until heard")
    assert.deepEqual(await again.notices(writer), [], "then heard once")
  }
  console.log(`footprint delivery: a writer at work hears its storage line once, on its next turn, on ${HARNESSES.map(([name]) => name).join(", ")}; the Thread that started it, a sibling and a finished Fin hear nothing; a line not yet heard survives a restart`)
} finally {
  rmSync(root, { recursive: true, force: true })
}
