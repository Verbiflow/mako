import "./lib/scratch-git.mjs"
// Diff comments both ways, proven on Mako's own pinned build of each harness as Mako's live driver launches it, in a
// sealed home against a scripted model (no account; nothing leaves this machine). The person has left a comment on a
// changed line of the Thread's checkout; the model calls `diff_comments` three times through the harness's own way of
// calling an MCP tool: `list`, whose answer (the person's comment) must reach the model's next request; `add` on a new
// line, which the store keeps as that harness's; and `resolve` of the person's comment with a reply.
//
// The builds are Mako's own (`harness-builds.ts`), downloaded and sha256-checked into `<root>/home/.mako/harness-builds`
// as Settings installs them, named by `MAKO_HARNESS_BUILDS` for this process and every harness; `PATH` holds a
// link to Node and the system's folders alone (`pinnedProofPath`), each launch's environment is `PinnedBuilds.launch`'s,
// each resolved executable is asserted to be Mako's copy, and so is every harness process the run starts, by the
// executable the kernel ran (`HarnessProcesses`: ps for the processes under this one, lsof for each one's text).
//
//   npx tsx scripts/prove-diff-comments-live.ts --root /tmp/diff-comments-proof [--keep] [harness ...]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"

const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: "string" }, keep: { type: "boolean", default: false }, evidence: { type: "string" } } })
assert.ok(values.root, "Pass --root <new scratch folder>")
const root = resolve(values.root)
// `MAKO_PROOF_BUILDS` names a folder of Mako's copies another proof downloaded already, which `install` checks again.
const store = process.env.MAKO_PROOF_BUILDS ?? join(root, "home", ".mako", "harness-builds")
await mkdir(store, { recursive: true })
// Before any resolver is loaded: they read this process's environment, as a host's do once it names its folder.
const { HarnessProcesses, pinnedProofPath } = await import("./lib/pinned-processes.ts")
Object.assign(process.env, { MAKO_HARNESS_BUILDS: store, PATH: await pinnedProofPath(root) })
for (const name of ["CODEX_EXECUTABLE", "CLAUDE_CODE_EXECUTABLE", "OPENCODE_BIN_PATH", "DEVIN_CLI_PATH"]) delete process.env[name]

const { PinnedBuilds, isPinnedBuild, pinnedExecutable } = await import("@mako/host/harnesses/pinned-builds")
const { HARNESS_BUILDS } = await import("@mako/host/harnesses/harness-builds")
const { claudeRuntime } = await import("@mako/host/harnesses/claude/runtime")
const { startConversationMcp } = await import("@mako/host/tools/conversation-mcp")
const { DiffComments, diffCommentTools, registerDiffCommentTools } = await import("@mako/host/git/diff-comments")
const { Git } = await import("@mako/git")
const { admitted } = await import("./fixtures/admitted-start.ts")
const { sealedDrivers } = await import("./fixtures/sealed-drivers.ts")
const { sandboxed } = await import("./harness-sandbox.ts")
const { pointAt, SCRIPTED_GETS } = await import("./scripted-harness-env.ts")
const { scriptedModel } = await import("./scripted-model.ts")
type Call = NonNullable<import("./scripted-model.ts").ScriptedReply["call"]>

const HARNESSES = ["claude", "codex", "grok", "opencode"] as const
const harnesses = positionals.length ? positionals : [...HARNESSES]
const PERSON = "Why upper case here?"
const ADDED = "The new line needs a test."
const REPLY = "Kept upper case: it is a constant."

/** One `diff_comments` call, as each harness calls an MCP tool: Claude after ToolSearch loads it, Codex and OpenCode from code, Grok by `server__tool`. */
function call(harness: string, step: number, input: Record<string, string | number>): Call[] {
  const id = `call_${step}`
  switch (harness) {
    case "claude": return [...step === 0 ? [{ id: "call_search", name: "ToolSearch", arguments: { query: "select:mcp__mako__diff_comments", max_results: 1 } }] : [], { id, name: "mcp__mako__diff_comments", arguments: input }]
    case "codex": return [{ id, name: "exec", input: `text(JSON.stringify(await tools.mcp__mako__diff_comments(${JSON.stringify(input)})))` }]
    case "opencode": return [{ id, name: "execute", arguments: { code: `return await tools.mako.diff_comments(${JSON.stringify(input)})` } }]
    case "grok": return [{ id, name: "mako__diff_comments", arguments: input }]
    default: throw new Error(`no MCP call shape for ${harness}`)
  }
}

interface Run {
  harness: string
  version: string
  executable: string
  /** The person's comment, as `list` answered it, reached the model. */
  listed: boolean
  /** The comment the model added, kept as this harness's. */
  added: boolean
  /** The person's comment resolved by this harness, with its reply. */
  resolved: boolean
  /** Each harness process the run started, by the executable the kernel ran. */
  observed: string[]
  failures: string[]
}

const comments = new DiffComments({ root: join(root, "diff-comments") })
const projects = new Map<string, string>()
const harnessOf = new Map<string, string>()
const tools = diffCommentTools({
  comments,
  git: new Git(),
  cwd: (id) => projects.get(id),
  harness: (id) => harnessOf.get(id),
  place: async (id) => {
    const folder = projects.get(id)!
    return { folder, repositories: [{ name: "project", root: folder, startedFrom: null }] }
  },
})
const servers = await startConversationMcp({ authorizeAgent: () => {} }, async () => null, [(server, conversationId) => registerDiffCommentTools(server, tools, conversationId)])
const drivers = sealedDrivers()
const builds = new PinnedBuilds({ root: store, progress: () => {} })
const runs: Run[] = []

async function prove(harness: string, sandbox: import("./harness-sandbox.ts").Sandbox): Promise<Run> {
  const version = HARNESS_BUILDS.builds[harness]?.version ?? "none"
  const executable = pinnedExecutable(harness, process.env) ?? ""
  const run: Run = { harness, version, executable, listed: false, added: false, resolved: false, observed: [], failures: [] }
  assert.ok(executable && isPinnedBuild(executable), `${harness} resolves Mako's copy, not ${executable}`)

  // The Thread's checkout: a committed file changed since, and the person's comment on its second line.
  const git = (...args: string[]) => execFileSync("git", args, { cwd: sandbox.project, env: sandbox.env })
  git("init", "-q", "-b", "main")
  git("config", "user.email", "proof@example.com")
  git("config", "user.name", "Proof")
  await writeFile(join(sandbox.project, "a.ts"), "export const one = 1\nexport const two = 2\n")
  git("add", ".")
  git("commit", "-q", "-m", "start")
  await writeFile(join(sandbox.project, "a.ts"), "export const one = 1\nexport const TWO = 2\nexport const three = 3\n")
  const id = randomUUID()
  projects.set(id, sandbox.project)
  harnessOf.set(id, harness)
  const owner = { conversation: id }
  await comments.write(owner, { op: "add", id: "person-1", anchor: { workspace: sandbox.project, path: "a.ts", line: 2, side: "additions", code: "export const TWO = 2" }, body: PERSON })

  const steps: Call[] = [
    ...call(harness, 0, { action: "list" }),
    ...call(harness, 1, { action: "add", path: "a.ts", line: 3, body: ADDED }),
    ...call(harness, 2, { action: "resolve", id: "person-1", reply: REPLY }),
  ]
  const bodies: string[] = []
  const next = (body: string) => {
    bodies.push(body)
    const step = steps.shift()
    return step ? { call: step } : { text: "Done." }
  }
  // The launch's environment as the host's is: Mako's copy's folder first on a PATH that holds nothing of the person's.
  const env: NodeJS.ProcessEnv = await builds.launch(harness, { ...sandbox.env, MAKO_HARNESS_BUILDS: store, PATH: process.env.PATH }, true)
  const model = await scriptedModel({ reply: next, answers: SCRIPTED_GETS })
  await pointAt(harness, sandbox, model.url, env, "diff-comments-probe")
  if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
  const driver = drivers.get(harness)
  assert.ok(driver, `no driver for ${harness}`)
  const grant = servers.mint(id, id)
  // Claude's resolver runs the build Mako's Agent SDK package ships, of the pinned version, before any pinned copy.
  const claude = claudeRuntime(process.env)
  if (claude?.kind === "bundled") assert.ok(execFileSync(claude.executable, ["--version"], { encoding: "utf8" }).startsWith(`${HARNESS_BUILDS.builds.claude?.version} `), "the SDK's build is the pinned version")
  const watching = new HarnessProcesses(store, claude?.kind === "bundled" ? [claude.executable] : [])
  watching.start()
  try {
    await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: grant, nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        if (event.type === "live-permission") {
          const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
          if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
        }
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: [], providers: [] }),
    }, { env }))
    await driver.prompt(id, "Read my comments on the diff, comment on the new line, and resolve mine.", [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline && !(steps.length === 0 && bodies.at(-1)?.includes("it is a constant"))) await delay(200)
    await delay(1_000)
  } finally {
    const observed = await watching.stop()
    run.observed = [...new Set(observed.map((each) => each.executable))]
    if (!observed.length) run.failures.push("no harness process was seen running under the proof")
    for (const each of observed) if (!each.pinned) run.failures.push(`${each.harness} ran ${each.executable}, not Mako's copy`)
    await Promise.resolve(driver.close(id)).catch(() => {})
    await model.close()
  }

  const kept = await comments.list(owner)
  run.listed = bodies.slice(1).some((body) => body.includes("1 open, 0 resolved") && body.includes(PERSON))
  const added = kept.find((comment) => comment.body === ADDED)
  run.added = added?.by.kind === "agent" && added.by.harness === harness && added.line === 3 && added.code === "export const three = 3"
  const resolved = kept.find((comment) => comment.id === "person-1")
  run.resolved = resolved?.resolved?.by.kind === "agent" && resolved.resolved.by.harness === harness && resolved.replies?.at(-1)?.body === REPLY
  if (!run.listed) run.failures.push("list's answer never reached the model")
  if (!run.added) run.failures.push(`the added comment wasn't kept as ${harness}'s: ${JSON.stringify(added)}`)
  if (!run.resolved) run.failures.push(`the person's comment wasn't resolved by ${harness}: ${JSON.stringify(resolved)}`)
  return run
}

try {
  for (const harness of harnesses) {
    await builds.install(harness)
    const driver = drivers.get(harness)
    if (!driver?.available(process.cwd())) throw new Error(`${harness}: Mako's copy is in place but its driver says it isn't available`)
    const run = await sandboxed("mako-diff-comments", harness, (sandbox) => prove(harness, sandbox))
    runs.push(run)
    console.log(`${run.failures.length ? "FAIL" : "PASS"} ${harness} ${run.version} (${run.executable.slice(store.length + 1)}): listed ${run.listed}, added ${run.added}, resolved ${run.resolved}${run.failures.map((failure) => `\n  - ${failure}`).join("")}`)
  }
} finally {
  servers.close()
  for (const driver of drivers.values()) await driver.stop?.()
  if (values.evidence) await writeFile(values.evidence, JSON.stringify(runs, null, 1))
  if (!values.keep) await rm(root, { recursive: true, force: true })
}
console.log(`\n| harness | pinned build | ran (from ps and lsof) | list reached the model | add kept as the harness's | resolve with reply |\n|---|---|---|---|---|---|\n${runs.map((run) => `| ${run.harness} | ${run.version} | ${run.observed.map((path) => path.replace(realpathSync(store), "<pinned>").replace(/^.*\/node_modules\//, "<Mako's Agent SDK>/")).join(", ")} | ${run.listed ? "yes" : "no"} | ${run.added ? "yes" : "no"} | ${run.resolved ? "yes" : "no"} |`).join("\n")}`)
assert.deepEqual(runs.filter((run) => run.failures.length).map((run) => run.harness), [], "every harness read, added and resolved diff comments")
