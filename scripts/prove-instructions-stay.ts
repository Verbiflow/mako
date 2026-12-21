import "./lib/scratch-git.mjs"
// Whether a compacted session holds the text Mako puts in a harness's own instructions slot, as the process running it
// was launched with it: what a layer's `instructionsStay` claims (`LayerCapabilities`), so Mako's note then says only
// what the compaction dropped. Each harness runs in a sealed home against a scripted model (no account; nothing leaves
// this machine): two turns on one launch, the session resumed by a new process whose slot says one line differently,
// then compacted, and a turn after. Every request of that last turn must hold every line of the resumed launch's slot.
// What a resume alone does is told, not required: Claude Code 2.1.351 goes on with the text the session began with.
//
//   npx tsgo -b packages/host && npx tsx scripts/prove-instructions-stay.ts [harness ...]
//
// It runs Mako's own pinned builds (`scripts/lib/pinned-proof.ts`); `MAKO_PROOF_BUILDS` keeps them between runs.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { CallThread } from "@mako/host/contracts/native-calls"
import { launchBlocks, type ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { COMPACT_SUMMARY } from "./decode-scenarios.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const named = process.argv.slice(2)
const harnesses = named.length ? named : ["claude", "opencode", "antigravity"]
const pinned = await pinnedProof(harnesses)
const drivers = sealedDrivers()
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server) => {
  server.registerTool("stay_probe", { description: "Offers Mako's server, whose words the slot carries.", inputSchema: {} }, async () => ({ content: [{ type: "text", text: "ok" }] }))
}])
const ANSWER = "The release is on Tuesday."
/** Long enough that a harness finds something to compact. */
const LONG = "Here is the release log to keep in mind. ".repeat(400)

/** The longest run of a line's plain words, which every wire carries as written; undefined for a line with none. */
function plainRun(line: string): string | undefined {
  return (line.match(/[A-Za-z0-9 ,.;:()-]{40,}/g) ?? []).sort((a, b) => b.length - a.length)[0]?.trim()
}

async function prove(harness: string, driver: ProviderLiveDriver, sandbox: Sandbox): Promise<string[]> {
  const bodies: string[] = []
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  const model = await scriptedModel({ reply: (body) => { bodies.push(body); return { text: body.includes("## Work State") || body.includes("Work State") ? COMPACT_SUMMARY : ANSWER } }, aside: "A title", ...harness !== "antigravity" && { answers: SCRIPTED_GETS } })
  if (harness === "antigravity") Object.assign(env, { GEMINI_API_KEY: "stay-probe", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
  else await pointAt(harness, sandbox, model.url, env, "stay-probe")
  const id = randomUUID()
  await mkdir(join(sandbox.root, "scratch"), { recursive: true })
  const grant = tools.mint(id, id)
  let thread: CallThread = { recipe: { kind: "ready", processes: ["web"] } }
  const events: LiveDriverEvent[] = []
  const lines: string[] = []
  const options = { conversationTools: grant, nativeRouting: () => ({ role: "thread" as const }), nativeCalls: () => thread }
  const start = (resume?: string) => driver.start(sandbox.project, admitted(harness, {
    conversationId: id, modeId: "access:full", ...options, ...resume && { resume },
    emit: (event) => void events.push(event),
    mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
  }, { env }))
  const idle = async (seen: number) => {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline && bodies.length <= seen) await delay(50)
    // The model answers in words alone, so one quiet second after its last request is the turn's end.
    for (let last = -1; last !== bodies.length && Date.now() < deadline;) { last = bodies.length; await delay(1_000) }
  }
  /** The blocks each request of what `run` does lacks, of those this launch put in the slot. */
  const check = async (what: string, run: () => Promise<void>, required = true) => {
    const seen = bodies.length
    await run()
    await idle(seen)
    const slot = words()
    assert.ok(slot.length > 5, `${what}: Mako put ${slot.length} lines in the slot`)
    const asked = bodies.slice(seen).filter((body) => body.includes(MARK))
    const lacking = asked.map((body) => slot.filter((line) => !body.includes(line))).filter((missing) => missing.length)
    const stale = asked.filter((body) => gone.some((line) => body.includes(line))).length
    lines.push(`${asked.length && !lacking.length ? "ok  " : required ? "FAIL" : "note"} ${harness} ${pinned.builds[harness]!.version} ${what}: ${asked.length} requests, each with ${slot.length} lines of the slot${stale ? `, ${stale} with a line of the launch before` : ""}${lacking.length ? `, lacking ${JSON.stringify(lacking)}` : ""}`)
  }
  let MARK = ""
  /** What the slot says now, by line, and the lines only the launch before it said. */
  const words = () => launchBlocks(options).flatMap((block) => block.text.split("\n")).flatMap((line) => plainRun(line) ?? [])
  let gone: string[] = []
  const ask = (text: string) => {
    MARK = `mark-${randomUUID().slice(0, 8)}`
    return driver.prompt(id, `${MARK} ${text}`, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
  }
  try {
    const first = await start()
    await check("first turn", () => ask(`Which day is the release? ${LONG}`))
    await check("second turn", () => ask(`And again? ${LONG}`))
    const native = first.nativeId ?? events.flatMap((event) => event.type === "live-session" && event.session.nativeId ? [event.session.nativeId] : []).at(-1)
    assert.ok(native, `${harness} named no session to resume`)
    await driver.close(id)
    // A project with no recipe is told of apps in another line: the resumed launch's slot must win over what the session was made with.
    const before = words()
    thread = { recipe: { kind: "none" } }
    gone = before.filter((line) => !words().includes(line))
    assert.ok(gone.length && words().some((line) => !before.includes(line)), "the resumed launch's slot says something new")
    await start(native)
    await check("resumed by a new process", () => ask("Which day was it?"), false)
    if (driver.compaction.kind === "supported") {
      const action = randomUUID(), seen = bodies.length
      await driver.compaction.start(id, action)
      const deadline = Date.now() + 60_000
      const settled = () => events.find((event) => event.type === "live-action-result" && event.actionId === action)
      while (Date.now() < deadline && !settled()) await delay(50)
      const result = settled()
      lines.push(`     ${harness} compacted: ${result?.type === "live-action-result" ? JSON.stringify(result.result) : "no result"}, ${bodies.length - seen} requests`)
      await check("after a compaction", () => ask("Say it once more."))
    }
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    // A server its conversations share (OpenCode's) outlives them, and holds the sandbox.
    await driver.stop?.()
    tools.revoke(id, id)
    await model.close()
  }
  return lines
}

const lines: string[] = []
try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    assert.ok(driver, `no driver for ${harness}`)
    const found = await sandboxed("mako-stay", harness, (sandbox) => prove(harness, driver, sandbox))
    lines.push(...found)
    console.log(found.join("\n"))
  }
} finally {
  await tools.close?.()
  for (const driver of drivers.values()) await driver.stop?.()
  await pinned.remove()
}
assert.ok(!lines.some((line) => line.startsWith("FAIL")), "the slot stands after a compaction, as the running process was launched with it")
