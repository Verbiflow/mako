import "./lib/scratch-git.mjs"
// Codex's shell calls at Mako's gate, on the real Codex CLI: Mako's own live driver, in a sealed home, against the
// scripted model (no account; nothing leaves this machine), with Mako's conversation server answering the PreToolUse
// hook its session config installs. Each platform runs that hook through its own shell and files its trust under its
// own path, so this runs on Windows as it does on a Mac: a hook that doesn't run says nothing, and every call goes.
// - A shell call reaches the gate before it runs, saying how long it may be held, and runs once the gate lets it go.
// - One the gate refuses never runs, and the model reads why.
// - One Mako's routes refuse runs once it starts as the refusal said to, in the words of the shell Codex runs it in.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/test-codex-gate-live.ts
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BUILD_WAIT_MOST_MS } from "@mako/host/contracts/build-gate"
import { installCodex } from "@mako/host/harnesses/codex/index"
import { callGateAnswer, gateRefusal, HookCall } from "@mako/host/harnesses/call-gate"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/** How long the gate holds the first call: past Codex's own turnaround, so a call that didn't wait shows. */
const HELD_MS = 3_000
const TURN_MS = 60_000
/** A stand-in for `gh` in the project, named by its path so no real one is reached; it writes down that it ran. */
const windows = process.platform === "win32"
const MERGE = `${windows ? ".\\gh.cmd" : "./gh"} pr merge 5`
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
const routed: { command: string; refused: string; ranEarly: boolean }[] = []
let project = ""
const tools = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [() => {}], async (_conversation, _event, body, _binding, waitMs) => {
  const command = String(HookCall.safeParse(body).data?.tool_input?.command ?? "")
  if (command.includes("pr merge")) {
    const answer = callGateAnswer("before", HookCall.safeParse(body).data, { folder: project, ...windows && driver.windowsShell && { shell: driver.windowsShell } }, "c")
    routed.push({ command, refused: String(answer.reason ?? ""), ranEarly: existsSync(join(project, "merged.txt")) })
    return answer
  }
  const first = command.includes("goes.txt")
  if (first) await delay(HELD_MS)
  gated.push({ command, waitMs, ranEarly: existsSync(join(project, first ? "goes.txt" : "refused.txt")) })
  return first ? {} : gateRefusal(REFUSED)
})

try {
  await sandboxed("mako-codex-gate", "codex", async (sandbox) => {
    project = sandbox.project
    const heard: string[] = []
    writeFileSync(join(project, windows ? "gh.cmd" : "gh"), windows ? "@>merged.txt echo merged %MAKO_NATIVE%\r\n" : "#!/bin/sh\necho merged $MAKO_NATIVE > merged.txt\n")
    if (!windows) chmodSync(join(project, "gh"), 0o755)
    // The last starts as the refusal the model just read said to.
    const start = () => /starting with (?:`([^`]+)`|(\S+?)\.? )/.exec(`${routed[0]?.refused} `)?.slice(1).find(Boolean) ?? "no form was given;"
    const commands = [() => "git init goes.txt", () => "git init refused.txt", () => MERGE, () => `${start()} ${MERGE}`]
    const model = await scriptedModel({
      reply: (body) => {
        heard.push(body)
        const command = commands.shift()?.()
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
      while (heard.length < 5 && Date.now() < deadline) await delay(100)
      const said = `heard ${heard.length} requests; the gate heard ${JSON.stringify(gated)}`
      assert.ok(heard.length >= 5, `the model hears each call's result: ${said}`)
      assert.equal(gated.length, 2, `each shell call reached the gate: ${said}`)
      assert.deepEqual(gated.map((call) => call.waitMs), [BUILD_WAIT_MOST_MS, BUILD_WAIT_MOST_MS], "and said how long it may be held")
      assert.ok(!gated[0]!.ranEarly, `the held call didn't run in the ${HELD_MS} ms the gate held it`)
      assert.ok(existsSync(join(project, "goes.txt")), "let go, it ran")
      assert.ok(!existsSync(join(project, "refused.txt")), "the refused call never ran")
      const read = heard[2]!.slice(heard[2]!.lastIndexOf('"input":')).slice(0, 1_500)
      // Codex 0.177 drops the reason's last full stop, and 0.170 adds one of its own.
      assert.ok(read.includes(REFUSED.slice(0, -1)), `and the model reads why, whole: ${read}`)
      assert.equal(routed.length, 2, `both merges reached the routes: ${JSON.stringify(routed)}`)
      assert.match(routed[0]!.refused, /pull_request_merge/, "the merge is refused")
      assert.ok(!routed[1]!.ranEarly, "and didn't run")
      assert.equal(routed[1]!.refused, "", `started as the refusal said, it goes: ${routed[1]!.command}`)
      assert.equal(existsSync(join(project, "merged.txt")) && readFileSync(join(project, "merged.txt"), "utf8").trim(), "merged 1", "and it ran, with the override set")
      assert.ok(heard[3]!.includes(start().replaceAll('"', '\\"')), "in words the model read")
      console.log(`PASS: on ${process.platform}, Codex's shell calls wait at Mako's gate, a refused one never runs, and ${JSON.stringify(routed[1]!.command)} does`)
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
