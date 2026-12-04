import "./lib/scratch-git.mjs"
// `show` under one name, twice, on each harness's pinned build as Mako's live driver launches it, against a scripted
// model in a sealed home (no account; nothing leaves this machine): the model shows a picture as "Report", then a
// changed one under the same name. The real `show` tool and `TurnMedia` answer it on the real conversation server.
// The model must hear each version ("as Report v1", "as Report v2"), the host must count them by the Thread, and
// where the harness keeps a result's `_meta`, the transcript's events carry the name and version.
//
//   npx tsgo -b packages/host && npx tsx scripts/prove-show-versions-live.ts [harness ...] [--evidence <file>]
//
// It runs Mako's own pinned builds (`scripts/lib/pinned-proof.ts`); `MAKO_PROOF_BUILDS` names a kept folder of them.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { registerShowTool, TurnMedia } from "@mako/host/media/index"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"

const args = process.argv.slice(2)
const evidenceAt = args.indexOf("--evidence")
const evidence = evidenceAt === -1 ? undefined : args[evidenceAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (evidenceAt === -1 || index !== evidenceAt + 1))
const harnesses = named.length ? named : ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const pinned = await pinnedProof(harnesses)

/** A 1×1 PNG, and the same with a byte more: the second show is a changed picture. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64")
const NAME = "Report"

interface Run {
  harness: string
  build?: string
  /** What the model heard back from each show, in order. */
  heard: string[]
  /** The versions the host counted for the Thread. */
  counted: number[]
  /** Whether the driver's events carried the name and version (`_meta` kept). */
  stated: boolean
  /** What the harness's processes ran from, as `ps` saw them under this run: Mako's copy, or the run fails. */
  ran?: string[]
  failures: string[]
}

/** Each run's media store, its folder and the versions it counted, by its conversation. */
const stores = new Map<string, { media: TurnMedia; cwd: string; counted: number[] }>()
const storeOf = (conversation: string) => {
  const store = stores.get(conversation)
  assert.ok(store, `no run for ${conversation}`)
  return store
}
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server, conversation) => {
  registerShowTool(server, {
    media: {
      show: (path) => storeOf(conversation()).media.show(path),
      version: (thread, name, files) => {
        const store = storeOf(conversation())
        const version = store.media.version(thread, name, files)
        store.counted.push(version)
        return version
      },
    },
    cwd: (id) => stores.get(id)?.cwd,
    thread: () => "proof-thread",
  }, conversation)
}])
const drivers = sealedDrivers()

async function prove(harness: string, sandbox: Sandbox): Promise<Run> {
  const run: Run = { harness, ...pinned.builds[harness] && { build: pinned.builds[harness].version }, heard: [], counted: [], stated: false, failures: [] }
  const driver = drivers.get(harness)
  assert.ok(driver, `no driver for ${harness}`)
  // The second picture differs from the first by a byte: a changed report, so its next version.
  await writeFile(join(sandbox.project, "report.png"), PNG)
  await writeFile(join(sandbox.project, "report-2.png"), Buffer.concat([PNG, Buffer.from("v2")]))
  const steps = [
    ...makoToolCalls(harness, "show", { files: [{ path: join(sandbox.project, "report.png") }], name: NAME }, "call_show_1"),
    ...makoToolCalls(harness, "show", { files: [{ path: join(sandbox.project, "report-2.png") }], name: NAME }, "call_show_2"),
  ]
  const bodies: string[] = []
  const next = (body: string): ScriptedReply => {
    bodies.push(body)
    const call = steps.shift()
    return call ? { call } : { text: "Done." }
  }
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  // What actually ran: every harness process this run starts must be Mako's copy (`assertRanPinned`).
  const watch = pinned.watch()
  let close: () => Promise<void>
  if (harness === "antigravity") {
    const model = await scriptedModel({ reply: next })
    Object.assign(env, { GEMINI_API_KEY: "show-proof", GOOGLE_GEMINI_BASE_URL: model.url, AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "true" })
    close = model.close
  } else if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "show-proof")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
    await pointAt(harness, sandbox, model.url, env, "show-proof")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const id = randomUUID()
  const media = new TurnMedia(join(sandbox.root, "media"))
  stores.set(id, { media, cwd: sandbox.project, counted: run.counted })
  const events: LiveDriverEvent[] = []
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: tools.mint(id, id), nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        events.push(event)
        if (event.type === "live-permission") {
          const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
          if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
        }
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Show me the report, then show it again once it changes.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    while (Date.now() < deadline && !(steps.length === 0 && bodies.some((body) => body.includes(`as ${NAME} v2`)))) await delay(100)
    await delay(1_000)
    try { run.ran = pinned.assertRanPinned(harness, await watch.stop()) }
    catch (error) { run.failures.push(error instanceof Error ? error.message : String(error)) }
  } finally {
    await watch.stop()
    await Promise.resolve(driver.close(id)).catch(() => {})
    await close()
    media.close()
  }
  run.heard = [1, 2].filter((version) => bodies.some((body) => body.includes(`as ${NAME} v${version}`))).map((version) => `v${version}`)
  const said = JSON.stringify(events)
  run.stated = said.includes(`"name":"${NAME}"`) && said.includes(`"version":2`)
  if (run.heard.join() !== "v1,v2") run.failures.push(`the model heard ${run.heard.join(", ") || "no version"}, not v1 and v2`)
  if (run.counted.join() !== "1,2") run.failures.push(`the host counted ${run.counted.join(", ") || "nothing"}, not 1 then 2`)
  return run
}

const runs: Run[] = []
try {
  for (const harness of harnesses) {
    const run = await sandboxed("mako-show-versions", harness, (sandbox) => prove(harness, sandbox))
    runs.push(run)
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness} ${run.build ?? ""}: heard ${run.heard.join(", ")}; counted ${run.counted.join(", ")}; events carry name and version: ${run.stated}; ran ${run.ran?.join(", ") ?? "unseen"}${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  tools.close()
  for (const driver of drivers.values()) await driver.stop?.()
  await pinned.remove()
}
if (evidence) await writeFile(evidence, JSON.stringify(runs, null, 1))
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness heard each version")
