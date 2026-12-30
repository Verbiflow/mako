// Mako's hooks for agy, sealed: the `hooks.json` a launch adds, its one command run as agy runs it (`sh -c`, and on Windows `cmd /c` of Mako's batch file) against
// Mako's real conversation server, the gate's answers in agy's words (a deny, a held write, a note for the next
// request, a Fin's stop ask), when the person's own code keeps a launch from holding writes, and the launch's
// arguments. The live proof is `npm run harness:layer -- antigravity`.
import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { readdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { namedHookAnswer, PendingNotes } from "@mako/host/harnesses/call-gate"
import { routedMessage, ROUTED_LEAD } from "@mako/host/contracts/native-routing"
import { CallNotes } from "@mako/host/harnesses/call-notes"
import { WriteHolds } from "@mako/host/harnesses/write-holds"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { AGY_SPAWNS } from "@mako/host/harnesses/antigravity/routing"
import { AGY_CALLS_AUTHORIZATION, AGY_CALLS_VARIABLE, AGY_WINDOWS_HOOK, AGY_WINDOWS_HOOK_SCRIPT, AGY_WRITE_MATCHER, AGY_WRITING_TOOLS, agyHooks, agyHooksFolder, agyHooksRun, agyPersonCodeRuns, agyToolReads, prepareAgyHooks, routeAgyCalls } from "@mako/host/harnesses/antigravity/hooks"
import { pinnedArtifact } from "@mako/host/harnesses/pinned-builds"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"
import type { CallThread } from "@mako/host/contracts/native-calls"
import { onWindows } from "@mako/host/base/platform"
import type { JsonObject } from "@mako/host/contracts/json"

const worktree = "/Users/p/.mako/worktrees/proj-1/fix-login"
const thread: CallThread = { folder: worktree, worktree, main: "/Users/p/proj", recipe: { kind: "ready", processes: ["web"] }, computer: true }
/** What a test changes of one hook run agy sends. */
type RunFields = { conversationId?: string; rootConversationId?: string; terminationReason?: string; error?: string; fullyIdle?: boolean; executionNum?: number }
const pre = (command: string, extra: RunFields = {}) => ({ hookEventName: "PreToolUse", conversationId: "agy-1", rootConversationId: "agy-1", cwd: worktree, toolCall: { id: "t", name: "run_command", args: { CommandLine: command, WaitMsBeforeAsync: 3000 } }, ...extra })
const post = (command: string, conversationId = "agy-1") => ({ ...pre(command), hookEventName: "PostToolUse", conversationId })
function stop(extra: RunFields = {}) {
  return { hookEventName: "Stop", conversationId: "agy-1", rootConversationId: "agy-1", terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false, executionNum: 0, ...extra }
}

// The hooks file: one command for each event Mako answers, before writing calls and every MCP tool only.
{
  const { mako } = agyHooks()
  const handler = <T extends number>(timeout: T) => z.object({ type: z.literal("command"), command: z.string(), timeout: z.literal(timeout) })
  const Grouped = <T extends number>(timeout: T) => z.array(z.object({ matcher: z.string(), hooks: z.array(handler(timeout)) }))
  const Flat = z.array(handler(10))
  const hooks = z.object({ PreToolUse: Grouped(202), PostToolUse: Grouped(10), PostInvocation: Flat, Stop: Flat }).strict().parse(mako)
  const commands = new Set(hooks.PostToolUse.flatMap((group) => group.hooks.map((hook) => hook.command)).concat([...hooks.PostInvocation, ...hooks.Stop].map((hook) => hook.command)))
  assert.equal(commands.size, 1, "one command answers every event, which names itself in what it sends")
  // Before a call, the same post may be held while a build waits for room, and says how long.
  const before = hooks.PreToolUse[0]!.hooks[0]!.command
  assert.match(before, /curl -sf -m 200 .*\?wait=180000"; else/)
  assert.equal(before.replace("-m 200", "-m 8").replace("?wait=180000", ""), [...commands][0])
  const windows = z.object({ PreToolUse: Grouped(202), PostToolUse: Grouped(10) }).loose().parse(agyHooks(true).mako)
  assert.equal(windows.PreToolUse[0]!.hooks[0]!.command, `${windows.PostToolUse[0]!.hooks[0]!.command} build`, "on Windows, the batch run as `build`")
  assert.equal(hooks.PreToolUse[0]!.matcher, AGY_WRITE_MATCHER)
  assert.equal(hooks.PostToolUse[0]!.matcher, "run_command|mcp_.*", "a note after a call is for the shell and MCP tools only")
  // agy anchors a matcher; it runs the hook for what may write and never for a read, which would pay for its process.
  const hooked = new RegExp(`^(?:${hooks.PreToolUse.map(group => group.matcher).join("|")})$`)
  const restricted = new RegExp(`^(?:${hooks.PreToolUse[1]!.matcher})$`)
  assert.equal(windows.PreToolUse[1]!.hooks[0]!.command, `${windows.PostToolUse[0]!.hooks[0]!.command} build coordinate`)
  for (const tool of ["run_command", "write_file", "edit_file", "manage_task", "send_message", "schedule", "invoke_subagent", "define_subagent", "manage_subagents", "run_workflow", "swarm", "mcp_mako_agents_start", "mcp_notes_save"])
    assert.ok(hooked.test(tool), `${tool} runs the hook`)
  for (const tool of ["read_file", "search_web", "update_steps", "ask_question", "run_commandx"]) assert.ok(!hooked.test(tool), `${tool} doesn't run the hook`)
  assert.deepEqual(AGY_WRITING_TOOLS.filter((tool) => !/^[a-z_]+$/.test(tool)), [], "every name is safe inside the matcher's expression")
  // Every tool a recorded agy build offers is matched or known to only read: one a later build adds that is neither
  // fails here, once its tool list is recorded, before a launch could let it write unheld.
  const Recorded = z.object({ configurations: z.array(z.object({ tools: z.record(z.string(), z.json()) })) })
  const fixtures = new URL("./fixtures/native-tools/", import.meta.url)
  const builds = readdirSync(fixtures).filter((name) => name.startsWith("antigravity-"))
  assert.ok(builds.length > 0)
  for (const build of builds) {
    const offered = Recorded.parse(JSON.parse(readFileSync(new URL(build, fixtures), "utf8"))).configurations.flatMap((configuration) => Object.keys(configuration.tools))
    for (const tool of offered) {
      assert.equal(restricted.test(tool), ["swarm", "send_message", "run_workflow", "invoke_subagent", "schedule"].includes(tool), `${build}: ${tool} when disconnected`)
      assert.ok(hooks.PreToolUse.filter(group => new RegExp(`^(?:${group.matcher})$`).test(tool)).length <= 1)
    }
    assert.deepEqual([...new Set(offered)].filter((tool) => !hooked.test(tool) && !agyToolReads(tool)), [], `${build}: tools the hook neither runs for nor knows as reading`)
  }
}

// The gate's answers, in agy's words.
{
  const notes = new CallNotes()
  const pending = new PendingNotes()
  const holds = new WriteHolds()
  let asks = 0
  const context = (finStop?: () => string | undefined) => ({ thread, conversation: "c", binding: "c", notes, pending, holds, ...finStop && { finStop } })
  const Deny = z.object({ decision: z.literal("deny"), reason: z.string() }).strict()
  assert.match(Deny.parse(await namedHookAnswer(pre("gh pr merge 297 --squash"), context())).reason, /pull_request_merge/, "a routed refusal is agy's deny, its reason the call's error")
  assert.equal(await namedHookAnswer(pre("npm test"), context()), undefined, "a call Mako lets go prints nothing: `{}` would deny it")
  assert.equal(await namedHookAnswer({ ...pre("x"), toolCall: { name: "mcp_mako_thread_history", args: {} } }, context()), undefined)
  // Its own agents' tools, as the host passes its `nativeRouting`: a spawn names agents_start, a message agents_send.
  const agyRouted = { ...context(), spawns: AGY_SPAWNS }
  assert.match(Deny.parse(await namedHookAnswer({ ...pre("x"), toolCall: { name: "invoke_subagent", args: { TypeName: "self", Role: "r", Prompt: "p" } } }, agyRouted)).reason, /mcp_mako_agents_start/)
  assert.match(Deny.parse(await namedHookAnswer({ ...pre("x"), toolCall: { name: "send_message", args: { Recipient: "fin:payments", Message: "m" } } }, agyRouted)).reason, /mcp_mako_agents_send/)
  assert.equal(await namedHookAnswer({ ...pre("x"), toolCall: { name: "mcp_mako_agents_send", args: { to: "fin:payments", forward: true } } }, agyRouted), undefined, "Mako's own send goes")
  // A note after the call, for the model's next request: agy reads none from PostToolUse.
  assert.equal(await namedHookAnswer(post("gh pr checks"), context()), undefined)
  assert.equal(await namedHookAnswer(post("lsof -i :3000", "agy-child"), context()), undefined)
  const Injected = z.object({ injectSteps: z.array(z.object({ systemMessage: z.object({ systemMessage: z.string() }) })) }).strict()
  const after = Injected.parse(await namedHookAnswer({ hookEventName: "PostInvocation", conversationId: "agy-1" }, context()))
  assert.equal(after.injectSteps.length, 1)
  assert.match(after.injectSteps[0]!.systemMessage.systemMessage, /pull_request_status/)
  assert.equal(await namedHookAnswer({ hookEventName: "PostInvocation", conversationId: "agy-1" }, context()), undefined, "said once")
  assert.match(JSON.stringify(await namedHookAnswer({ hookEventName: "PostInvocation", conversationId: "agy-child" }, context())), /port_holder/, "a subagent's note goes to the subagent")
  assert.equal(await namedHookAnswer(post("gh pr checks"), context()), undefined)
  assert.equal(await namedHookAnswer({ hookEventName: "PostInvocation", conversationId: "agy-1" }, context()), undefined, "a rule's note is given once per conversation")
  // A held write waits for its turn's checkpoint; a read-only command and a refusal don't.
  const gate = Promise.withResolvers<void>()
  const unhold = holds.hold("c", { until: gate.promise, frozen: () => false, wrote: () => {} })
  holds.attend("c", true)
  let answered = false
  const held = namedHookAnswer(pre("echo hi > out.txt"), context()).then((answer) => { answered = true; return answer })
  assert.equal(await namedHookAnswer(pre("ls"), context()), undefined, "a command that only reads goes at once")
  assert.ok(Deny.safeParse(await namedHookAnswer(pre("gh pr merge 1"), context())).success, "a refusal goes at once")
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(answered, false, "a writing command waits while the turn's checkpoint is taken")
  gate.resolve()
  assert.equal(await held, undefined, "and then goes, with nothing to say")
  unhold()
  // The Fin's stop ask: once its loop ends of itself with nothing running, never for a subagent, a cancel or an error.
  const finStop = () => { asks += 1; return asks === 1 ? "Report before you end." : undefined }
  assert.equal(await namedHookAnswer(stop({ conversationId: "agy-child" }), context(finStop)), undefined, "a subagent's loop ending isn't the turn's")
  assert.equal(await namedHookAnswer(stop({ fullyIdle: false }), context(finStop)), undefined, "background work still running wakes it")
  assert.equal(await namedHookAnswer(stop({ terminationReason: "USER_CANCELED" }), context(finStop)), undefined)
  assert.equal(await namedHookAnswer(stop({ terminationReason: "ERROR", error: "x" }), context(finStop)), undefined)
  assert.equal(asks, 0, "none of those asked")
  assert.deepEqual(await namedHookAnswer(stop(), context(finStop)), { decision: "continue", reason: "Report before you end." })
  assert.equal(await namedHookAnswer(stop({ executionNum: 1 }), context(finStop)), undefined, "asked once a turn")
  assert.equal(await namedHookAnswer(stop(), context()), undefined, "without a Fin's ask its turn ends")
  assert.equal(await namedHookAnswer({ hookEventName: "SessionStart" }, context()), undefined)
  assert.equal(await namedHookAnswer("garbage", context()), undefined)

  // A spawn, through the tools agy's `nativeRouting` declares: `invoke_subagent`, `swarm` `add` and `run_workflow` are
  // refused on any Thread, an Apex's or not, with the words naming `agents_start` as agy names it; a subagent's, a swarm
  // worker's and a workflow agent's own spawn the same way. The arguments are as agy 1.5.22's hook sent them
  // (`test:native-routing-live`).
  assert.ok(antigravityAcp.nativeRouting.kind === "per-call")
  const spawns = antigravityAcp.nativeRouting.spawns
  const routed = { ...context(), spawns }
  const call = (name: string, args: JsonObject, conversationId = "agy-1") => ({ hookEventName: "PreToolUse", conversationId, rootConversationId: "agy-1", cwd: worktree, toolCall: { id: "s", name, args } })
  const routedCall = (name: string, args: JsonObject) => namedHookAnswer(call(name, args), routed)
  const schedules: JsonObject[] = [{ CronExpression: "* * * * *" }, { IsDaemon: true, DurationSeconds: 60 }, { MaxIterations: 2 }]
  for (const args of schedules)
    assert.match(Deny.parse(await routedCall("schedule", { Prompt: "check", ...args })).reason, /mcp_mako_automation/)
  assert.match(Deny.parse(await routedCall("schedule", { Prompt: "check", DurationSeconds: 5, IsDaemon: false })).reason, /wait/)
  for (const action of ["status", "models", "model", "kill", "title"])
    assert.equal(await routedCall("swarm", { action }), undefined)
  for (const name of ["manage_task", "manage_subagents", "define_subagent", "update_steps", "ask_question", "read_file", "search_web", "mcp_mako_automation"])
    assert.equal(await routedCall(name, {}), undefined)
  const spawn = (conversationId = "agy-1") => call("invoke_subagent", { TypeName: "self", Role: "Reviewer", Prompt: "Review the diff." }, conversationId)
  const swarm = (conversationId = "agy-1") => call("swarm", { action: "add", brief: "CHILD-TASK swarm: say hi and stop.", n: 2, name: "helper" }, conversationId)
  const workflow = (conversationId = "agy-1") => call("run_workflow", { Description: "Two helpers answer", Script: "r = await parallel(['a', 'b'], lambda x: agent(x, schema={'type': 'string'}))", WaitMsBeforeAsync: 10000 }, conversationId)
  const refusal = Deny.parse(await namedHookAnswer(spawn(), routed)).reason
  assert.equal(refusal, routedMessage("mcp_mako_agents_start"))
  assert.match(refusal, /`agents_start` \(mcp_mako_agents_start\)/)
  assert.ok(refusal.startsWith(ROUTED_LEAD))
  assert.match(Deny.parse(await namedHookAnswer(swarm(), routed)).reason, / A swarm of 2 is 2 agents_start calls, each worker's brief and task its brief\.objective; /)
  assert.match(Deny.parse(await namedHookAnswer(workflow(), routed)).reason, / A workflow's agents are agents_start calls: .* run_command \(python3\)\. /)
  for (const [made, by] of [[spawn, "a subagent"], [swarm, "a swarm worker"], [workflow, "a workflow agent"]] as const)
    assert.ok(Deny.safeParse(await namedHookAnswer(made("agy-child"), routed)).success, `${by}'s own spawn is refused too`)
  assert.equal(await namedHookAnswer(call("swarm", { action: "status" }), { ...routed, holds: new WriteHolds() }), undefined, "a swarm's status starts no agent")
  for (const made of [spawn, swarm, workflow]) assert.equal(await namedHookAnswer(made(), context()), undefined, "a launch with no routing leaves spawns to agy")
  assert.equal(await namedHookAnswer({ ...spawn(), hookEventName: "PostToolUse" }, routed), undefined, "after the call there's nothing to refuse")
  assert.ok(Deny.safeParse(await namedHookAnswer(pre("gh pr merge 1"), routed)).success, "the shell's routes stand beside it")
}

// Windows's form, read on any machine: a batch file beside `hooks.json` named by a relative path, so nothing on the
// command line `cmd /c` runs needs quoting, and only where Windows's own curl is there to run it.
{
  const command = z.array(z.object({ command: z.string() })).parse(agyHooks(true).mako.Stop)[0]!.command
  assert.equal(command, `.\\${AGY_WINDOWS_HOOK}`)
  assert.doesNotMatch(command, /["\s%^&|<>()]/, "nothing cmd would read as quoting, a separator or a variable")
  const lines = AGY_WINDOWS_HOOK_SCRIPT.split("\r\n")
  assert.equal(lines.at(-1), "", "CRLF to its last line")
  assert.ok(lines.every((line) => !line.includes("\n")))
  assert.ok(lines.includes(`if not defined ${AGY_CALLS_VARIABLE} goto drain`) && lines.includes("more >nul"), "a launch that posts nowhere drains stdin and says nothing")
  assert.equal(lines.filter((line) => line === "exit /b 0").length, 2, "it always succeeds")
  const root = await mkdtemp(join(tmpdir(), "mako-agy-hooks-windows-"))
  try {
    assert.equal(agyHooksRun({}, true), false, "no Windows folder: no curl to run")
    assert.equal(agyHooksRun({ SystemRoot: root }, true), false)
    await mkdir(join(root, "System32"))
    await writeFile(join(root, "System32", "curl.exe"), "")
    assert.equal(agyHooksRun({ SystemRoot: root }, true), true, "Windows's own curl")
    assert.equal(agyHooksRun({}, false), true, "elsewhere `sh` and curl run it")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

// The command itself, as agy runs it in the folder of its `hooks.json`: `sh -c`, or on Windows `cmd /c` with the
// command as written (1.5.8 on). No address means no decision. A failed connection or a grant
// that is gone refuses coordination calls only. It always succeeds, so only what Mako prints decides: agy through 1.5.24 denied a
// call whose hook failed, and 1.5.25 lets it go on. The folder has a space in its path, as a Windows user's folder may.
{
  const root = await mkdtemp(join(tmpdir(), "mako agy hooks "))
  const folder = await prepareAgyHooks(join(root, "data root"))
  assert.ok(folder, "the hooks run here")
  if (onWindows()) assert.equal(await readFile(join(folder, ".agents", AGY_WINDOWS_HOOK), "utf8"), AGY_WINDOWS_HOOK_SCRIPT)
  const command = z.array(z.object({ command: z.string() })).parse(agyHooks().mako.Stop)[0]!.command
  const base: NodeJS.ProcessEnv = onWindows() ? { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } : { PATH: process.env.PATH }
  const coordinated = agyHooks().mako.PreToolUse[1]!.hooks[0]!.command
  const run = (env: NodeJS.ProcessEnv, input: JsonObject, commandLine = command) => new Promise<{ code: number; stdout: string }>((resolve) => {
    const done = (error: (Error & { code?: unknown }) | null, stdout: string) => resolve({ code: error === null ? 0 : Number(error.code ?? 1), stdout })
    const options = { cwd: join(folder, ".agents"), env: { ...base, ...env } }
    const child = onWindows() ? execFile("cmd.exe", ["/c", commandLine], { ...options, windowsVerbatimArguments: true }, done) : execFile("/bin/sh", ["-c", commandLine], options, done)
    child.stdin!.end(JSON.stringify(input))
  })
  assert.deepEqual(await run({}, pre("gh pr merge 1")), { code: 0, stdout: "" }, "without the launch's address it says nothing")
  assert.deepEqual(await run({ [AGY_CALLS_VARIABLE]: "http://127.0.0.1:9/calls/hook", [AGY_CALLS_AUTHORIZATION]: "Bearer x" }, pre("gh pr merge 1")), { code: 0, stdout: "" }, "nor when Mako can't be reached")
  const schedule = { ...pre(""), toolCall: { name: "schedule", args: { IsDaemon: true } } }
  assert.deepEqual(await run({}, schedule, coordinated), { code: 0, stdout: "" }, "standalone resume")
  const offline = await run({ [AGY_CALLS_VARIABLE]: "http://127.0.0.1:9/calls/hook" }, schedule, coordinated)
  assert.equal(JSON.parse(offline.stdout).decision, "deny")
  const servers = await startConversationMcp({ authorizeAgent() {} }, async () => ({}), [() => {}], (conversation, event, body, binding) =>
    event === "hook" ? namedHookAnswer(body, { thread, conversation, binding, spawns: AGY_SPAWNS, notes: new CallNotes(), pending: new PendingNotes(), holds: new WriteHolds() }) : {})
  try {
    const grant = servers.mint("b", "conv")
    const env: NodeJS.ProcessEnv = {}
    routeAgyCalls([{ type: "http", name: "mako", url: grant.makoUrl!, headers: [{ name: "Authorization", value: `Bearer ${grant.token}` }] }], env)
    assert.equal(env[AGY_CALLS_VARIABLE], grant.makoUrl!.replace(/\/mako$/, "/calls/hook"))
    const denied = await run(env, pre("gh pr merge 297 --squash"))
    assert.equal(denied.code, 0)
    assert.match(z.object({ decision: z.literal("deny"), reason: z.string() }).parse(JSON.parse(denied.stdout)).reason, /pull_request_merge/)
    assert.deepEqual(await run(env, pre("npm test")), { code: 0, stdout: "" }, "a call Mako lets go: an empty answer")
    assert.deepEqual(await run({ ...env, [AGY_CALLS_AUTHORIZATION]: "Bearer revoked" }, pre("gh pr merge 1")), { code: 0, stdout: "" }, "a grant that no longer holds: nothing")
    assert.equal(JSON.parse((await run({ ...env, [AGY_CALLS_AUTHORIZATION]: "Bearer revoked" }, schedule, coordinated)).stdout).decision, "deny")
    assert.match(JSON.parse((await run(env, schedule, coordinated)).stdout).reason, /mcp_mako_automation/)
    assert.deepEqual(await run(env, { ...pre(""), toolCall: { name: "swarm", args: { action: "status" } } }, coordinated), { code: 0, stdout: "" })
    const none = { ...env }
    routeAgyCalls([{ type: "http", name: "other", url: "http://127.0.0.1:1/mcp", headers: [] }], none)
    assert.deepEqual(none, {}, "a launch without Mako's server posts nowhere")
  } finally {
    servers.close()
    await rm(root, { recursive: true, force: true })
  }
}

// What the person's own setup runs beside Mako's hook, which keeps a launch from holding writes.
{
  const root = await mkdtemp(join(tmpdir(), "mako-agy-hooks-test-"))
  try {
    const home = join(root, "home")
    const project = join(root, "project")
    await mkdir(join(project, ".git"), { recursive: true })
    await mkdir(join(project, "app"), { recursive: true })
    const env = { HOME: home }
    const launch = (extra: { env?: NodeJS.ProcessEnv; servers?: { name: string; process: boolean }[] } = {}) => ({ env, cwd: join(project, "app"), servers: [{ name: "mako", process: false }], ...extra })
    assert.equal(await agyPersonCodeRuns(launch()), false, "nothing of the person's")
    assert.equal(await agyPersonCodeRuns(launch({ servers: [{ name: "notes", process: true }] })), true, "a process MCP server Mako passes")
    const cli = join(home, ".gemini", "antigravity-cli")
    await mkdir(cli, { recursive: true })
    await writeFile(join(cli, "hooks.json"), JSON.stringify({ lint: { enabled: false, PostToolUse: [{ matcher: "*", hooks: [{ command: "x" }] }] } }))
    assert.equal(await agyPersonCodeRuns(launch()), false, "a disabled hook runs nothing")
    await writeFile(join(cli, "hooks.json"), JSON.stringify({ lint: { PostToolUse: [{ matcher: "*", hooks: [{ command: "x" }] }] } }))
    assert.equal(await agyPersonCodeRuns(launch()), true, "a hook in the sign-in's root")
    assert.equal(await agyPersonCodeRuns(launch({ env: { ...env, GEMINI_API_KEY: "k" } })), false, "a key's launch has a root of its own")
    await rm(join(cli, "hooks.json"))
    await mkdir(join(project, ".agents"))
    await writeFile(join(project, ".agents", "hooks.json"), "\uFEFF" + JSON.stringify({ gate: { Stop: [{ command: "x" }] } }))
    assert.equal(await agyPersonCodeRuns(launch()), true, "a workspace hook at the repository's root, BOM and all")
    await writeFile(join(project, ".agents", "hooks.json"), "{ not json")
    assert.equal(await agyPersonCodeRuns(launch()), true, "a file that can't be read counts")
    await rm(join(project, ".agents"), { recursive: true })
    await mkdir(join(cli, "plugins", "linter"), { recursive: true })
    assert.equal(await agyPersonCodeRuns(launch()), true, "an installed plugin")
    await rm(join(cli, "plugins"), { recursive: true })
    await mkdir(join(home, ".gemini", "config"), { recursive: true })
    await writeFile(join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { notes: { command: "notes-mcp", disabled: true }, web: { serverUrl: "https://x" } } }))
    assert.equal(await agyPersonCodeRuns(launch()), false, "a disabled process server and a remote one run nothing here")
    await writeFile(join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { notes: { command: "notes-mcp" } } }))
    assert.equal(await agyPersonCodeRuns(launch()), true, "a process MCP server of the person's")

    // The launch: Mako's folder added where it routes calls, written once, and its environment set from Mako's server.
    const dataRoot = join(root, "mako")
    assert.equal(await prepareAgyHooks(dataRoot), agyHooksFolder(dataRoot))
    const file = join(agyHooksFolder(dataRoot), ".agents", "hooks.json")
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), agyHooks())
    // A stand-in for Mako's own copy, as a host finds it (`MAKO_HARNESS_BUILDS`), on any platform.
    const builds = join(root, "builds")
    const pinned = pinnedArtifact("antigravity")
    assert.ok(pinned, "Mako pins agy for this machine")
    const copy = join(builds, "antigravity", pinned.version)
    await mkdir(copy, { recursive: true })
    await writeFile(join(copy, pinned.artifact.executable), "#!/bin/sh\n", { mode: 0o755 })
    await writeFile(join(copy, "build.json"), "{}")
    const launchEnv = { PATH: "", HOME: home, MAKO_HARNESS_BUILDS: builds }
    const routed = await antigravityAcp.launch({ cwd: project, appPath: root, execPath: process.execPath, env: launchEnv, routesCalls: true, dataRoot })
    const plain = await antigravityAcp.launch({ cwd: project, appPath: root, execPath: process.execPath, env: launchEnv, dataRoot })
    assert.ok(routed && plain)
    assert.deepEqual(routed.args.slice(-2), ["--add-dir", agyHooksFolder(dataRoot)], "Mako's hooks, on Windows too")
    assert.equal(routed.callsUnchecked, undefined, "its hook answers its calls")
    assert.ok(routed.prepareMcp && routed.holdsWrites)
    const routedEnv: NodeJS.ProcessEnv = {}
    await (await routed.prepareMcp([{ type: "http", name: "mako", url: "http://127.0.0.1:5/b/mako", headers: [{ name: "Authorization", value: "Bearer g" }] }], routedEnv))()
    assert.deepEqual(routedEnv, { [AGY_CALLS_VARIABLE]: "http://127.0.0.1:5/b/calls/hook", [AGY_CALLS_AUTHORIZATION]: "Bearer g" })
    assert.ok(!plain.args.includes("--add-dir") && !plain.prepareMcp && !plain.holdsWrites, "a launch that doesn't route calls gets no hooks")
    const resumed = await antigravityAcp.launch({ cwd: project, appPath: root, execPath: process.execPath, env: launchEnv, routesCalls: true, dataRoot, resume: "previous" })
    assert.ok(resumed?.prepareMcp)
    assert.deepEqual(resumed.args.slice(-2), routed.args.slice(-2))
    resumed.configureEnvironment(routedEnv)
    assert.equal(routedEnv[AGY_CALLS_VARIABLE], undefined)
    assert.equal(routedEnv[AGY_CALLS_AUTHORIZATION], undefined)
    await (await resumed.prepareMcp([{ type: "http", name: "mako", url: "http://127.0.0.1:5/new/mako", headers: [{ name: "Authorization", value: "Bearer fixture" }] }], routedEnv))()
    assert.equal(routedEnv[AGY_CALLS_VARIABLE], "http://127.0.0.1:5/new/calls/hook")
    plain.configureEnvironment(routedEnv)
    assert.equal(routedEnv[AGY_CALLS_VARIABLE], undefined)
    resumed.ended?.()
    routed.ended?.()
    plain.ended?.()
    assert.equal(plain.callsUnchecked, true, "and its instructions carry the refused routes as rules")
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

console.log("antigravity hooks: the hooks file, its command against Mako's server, the gate's answers, the person's own code and the launch")
