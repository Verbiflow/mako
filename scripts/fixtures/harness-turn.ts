import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { Sandbox } from "../harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "../scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "../scripted-model.ts"
import { scriptedWindsurf } from "../scripted-windsurf.ts"
import { admitted } from "./admitted-start.ts"
import { sealedDrivers } from "./sealed-drivers.ts"

/** The mode each runs its command in without asking (`probe-steer-semantics.ts`). */
const MODES = new Map([["claude", "bypassPermissions"], ["codex", "access:full"], ["grok", "access:full"], ["devin", "bypass"]])

type Call = NonNullable<ScriptedReply["call"]>
function shellCall(harness: string, command: string, heard: string): Call {
  const id = `call_${randomUUID().slice(0, 8)}`
  switch (harness) {
    case "claude": return { id, name: "Bash", arguments: { command, description: "Run it" } }
    case "codex": return /"name"\s*:\s*"exec_command"/.test(heard) || !/"name"\s*:\s*"exec"/.test(heard)
      ? { id, name: "exec_command", arguments: { cmd: command } }
      : { id, name: "exec", input: `text(JSON.stringify(await tools.exec_command(${JSON.stringify({ cmd: command })})))` }
    case "grok": return { id, name: "run_terminal_command", arguments: { command, description: "Run it" } }
    case "devin": return { id, name: "exec", arguments: { command } }
    case "antigravity": return { id, name: "run_command", arguments: { CommandLine: command, WaitMsBeforeAsync: 5000, toolSummary: "Run it" } }
    default: return { id, name: "shell", arguments: { command } }
  }
}

/** A session a turn left: its native ID, and where its harness keeps it. */
export const Opened = z.object({ nativeId: z.string(), nativePath: z.string() })
export const Resumed = Opened.extend({ heard: z.array(z.string()), stop: z.string().optional(), error: z.string().optional() })

/** One turn in `cwd` through Mako's driver, its command run and answered; what the model heard, each request in turn. */
export async function turn(harness: string, sandbox: Sandbox, cwd: string, ask: { prompt: string; command: string; answer: string; resume?: z.infer<typeof Opened> }): Promise<z.infer<typeof Resumed>> {
  const heard: string[] = []
  const reply = (request: string): ScriptedReply => {
    if (!request.includes(ask.prompt)) return { text: "Title" }
    heard.push(request)
    return heard.length === 1 ? { text: "Looking.", call: shellCall(harness, ask.command, request) } : { text: ask.answer }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply }) : await scriptedModel({ reply, answers: SCRIPTED_GETS })
  // Mako's own copy of each, as a host runs it (`docs/pinned-harness-builds.md`).
  const env = { ...sandbox.env, ...process.env.MAKO_HARNESS_BUILDS && { MAKO_HARNESS_BUILDS: process.env.MAKO_HARNESS_BUILDS } }
  await pointAt(harness, sandbox, model.url, env, "windows-records")
  if (harness === "claude") Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "windows-records" })
  const driver = sealedDrivers().get(harness)!
  const id = randomUUID()
  const events: LiveDriverEvent[] = []
  const session = () => events.findLast((event) => event.type === "live-session")?.session
  const emit = (event: LiveDriverEvent) => {
    events.push(event)
    if (event.type !== "live-permission") return
    const option = event.request.options?.find((each) => /allow/i.test(`${each.kind} ${each.optionId}`))
    if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
  }
  const modeId = MODES.get(harness)
  try {
    const opened = await driver.start(cwd, admitted(harness, {
      conversationId: id, emit, ...modeId && { modeId }, ...ask.resume && { resume: ask.resume.nativeId, threadPath: ask.resume.nativePath },
      mcpSnapshot: async () => ({ cwd, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    const from = events.length
    await driver.prompt(id, ask.prompt, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const until = Date.now() + 20_000
    const ran = () => events.slice(from).some((event) => event.type === "live-session" && event.session.status === "running")
    while (!(ran() && session()?.status !== "running" && heard.length > 1) && session()?.status !== "failed" && Date.now() < until) await delay(50)
    const last = session()
    return { nativeId: last?.nativeId ?? opened.nativeId ?? "", nativePath: last?.nativePath ?? opened.nativePath ?? "", heard, stop: last?.lastStop, error: last?.error }
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
  }
}
