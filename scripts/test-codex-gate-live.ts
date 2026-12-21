import "./lib/scratch-git.mjs"
// Codex's shell calls at Mako's gate, on the real Codex CLI: Mako's own live driver, in a sealed home, against the
// scripted model (no account; nothing leaves this machine), with Mako's conversation server answering the PreToolUse
// hook its session config installs. Each platform runs that hook through its own shell and files its trust under its
// own path, so this runs on Windows as it does on a Mac: a hook that doesn't run says nothing, and every call goes.
// - A shell call reaches the gate before it runs, saying how long it may be held, and runs once the gate lets it go.
// - One the gate refuses never runs, and the model reads why.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/test-codex-gate-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BUILD_WAIT_MOST_MS } from "@mako/host/contracts/build-gate"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { gateRefusal, HookCall } from "@mako/host/harnesses/call-gate"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/** How long the gate holds the first call: past Codex's own turnaround, so a call that didn't wait shows. */
const HELD_MS = 3_000
const TURN_MS = 60_000
const REFUSED = "This computer is short of memory – try again once it has some."

const driver = sealedDrivers([installCodex]).get("codex")
assert.ok(driver, "Codex's live driver registered")

type Call = NonNullable<ScriptedReply["call"]>
/** Codex's shell as its model calls it: on its own, or from code mode where that is the only tool it has. */
function shellCall(command: string, heard: string): Call {
  const id = `call_${randomUUID().slice(0, 8)}`
  const offered = new Set([...heard.matchAll(/"name"\s*:\s*"([A-Za-z_][\w.-]*)"/g)].map((match) => match[1]!))
  const input = { cmd: command, yield_time_ms: 20_000 }
  return offered.has("exec_command") || !offered.has("exec")
    ? { id, name: "exec_command", arguments: input }
    : { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify(input)})))` }
}

const gated: { command: string; waitMs: number; ranEarly: boolean }[] = []
let project = ""
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async (_conversation, _event, body, _binding, waitMs) => {
  const command = String(HookCall.safeParse(body).data?.tool_input?.command ?? "")
  const first = command.includes("goes.txt")
  if (first) await delay(HELD_MS)
  gated.push({ command, waitMs, ranEarly: existsSync(join(project, first ? "goes.txt" : "refused.txt")) })
  return first ? {} : gateRefusal(REFUSED)
})

try {
  await sandboxed("mako-codex-gate", "codex", async (sandbox) => {
    project = sandbox.project
    const heard: string[] = []
    const commands = ["git init goes.txt", "git init refused.txt"]
    const model = await scriptedModel({
      reply: (body) => {
        heard.push(body)
        const command = commands.shift()
        return command ? { call: shellCall(command, body) } : { text: "Done." }
      },
      answers: SCRIPTED_GETS,
    })
    const env = { ...sandbox.env }
    await pointAt("codex", sandbox, model.url, env, "codex-gate")
    env.CODEX_HOME = join(sandbox.home, ".codex")
    const id = randomUUID()
    try {
      const started = driver.start(sandbox.project, admitted("codex", {
        conversationId: id, emit: () => {}, modeId: "access:full",
        mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
        nativeCalls: () => ({ folder: sandbox.project, recipe: { kind: "none" } }),
        conversationTools: tools.mint(id, id),
      }, { env }))
      await within(started, "Codex starts")
      await within(driver.prompt(id, "Run them.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} }), "Codex takes the prompt")
      const deadline = Date.now() + TURN_MS
      while (heard.length < 3 && Date.now() < deadline) await delay(100)
      const said = `heard ${heard.length} requests; the gate heard ${JSON.stringify(gated)}`
      assert.ok(heard.length >= 3, `the model hears both calls' results: ${said}`)
      assert.equal(gated.length, 2, `each shell call reached the gate: ${said}`)
      assert.deepEqual(gated.map((call) => call.waitMs), [BUILD_WAIT_MOST_MS, BUILD_WAIT_MOST_MS], "and said how long it may be held")
      assert.ok(!gated[0]!.ranEarly, `the held call didn't run in the ${HELD_MS} ms the gate held it`)
      assert.ok(existsSync(join(project, "goes.txt")), "let go, it ran")
      assert.ok(!existsSync(join(project, "refused.txt")), "the refused call never ran")
      const read = heard[2]!.slice(heard[2]!.lastIndexOf('"input":')).slice(0, 1_500)
      // Codex 0.177 drops the reason's last full stop, and 0.170 adds one of its own.
      assert.ok(read.includes(REFUSED.slice(0, -1)), `and the model reads why, whole: ${read}`)
      console.log(`PASS: on ${process.platform}, Codex's shell calls wait at Mako's gate and a refused one never runs`)
    } catch (error) {
      // Said here: the sandbox's own removal can fail after this, and would hide it.
      console.error(error, JSON.stringify(heard.at(-1)?.slice(-1_500)))
      throw error
    } finally {
      await Promise.race([Promise.resolve(driver.close(id)).catch(() => {}), delay(10_000)])
      await model.close()
    }
  })
} finally {
  await tools.close?.()
  await driver.stop?.()
}

async function within<T>(work: T | Promise<T>, what: string): Promise<T> {
  return Promise.race([Promise.resolve(work), delay(TURN_MS, undefined, { ref: false }).then(() => assert.fail(`${what} within ${TURN_MS / 1000} s`))])
}
