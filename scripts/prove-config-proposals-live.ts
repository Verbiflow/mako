import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * Agents' config proposals through Mako's tools, on Mako's own pinned builds of every harness that runs sealed: the
 * model, on each harness, makes "always run lint before committing here" a rule of the project (`memory_save` with
 * `rule`) and a Claude Code hook in the project's files (`hook add`); each is a proposal, nothing written, until the
 * person approves it on its card (`mako:config-proposal-decide`); then the rule is in the folder's layer, the hook in
 * `.claude/settings.json`, and the agent hears each decision as Mako's note in its next turn.
 *
 * For each harness: a host of this checkout's build in a scratch home, its harness pointed at the scripted model (no
 * account, nothing leaves this machine), a project that is a Git checkout, and every "Agents may …" switch off. `ps`
 * checks that each harness ran Mako's copy (`assertRanPinned`). Cursor's model sits behind Cursor's service, so it has
 * no sealed run here.
 *
 *   npx tsgo -b packages/sessions packages/host && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-config-proposals-live.ts --out <file> [--harnesses claude,codex,…] [--keep]
 *
 * `MAKO_PROOF_BUILDS=<a kept .mako/harness-builds>` reuses Mako's copies from an earlier run.
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const { values } = parseArgs({ options: { out: { type: "string" }, harnesses: { type: "string", default: HARNESSES.join(",") }, keep: { type: "boolean", default: false } } })
assert.ok(values.out, "Pass --out <file> for the evidence")
const out = resolve(values.out)
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)

const pinned = await pinnedProof(harnesses)
/** The mode each harness's Thread starts in: its own id where its modes are its own (Claude Code's, Devin's), else Mako's full access. */
const MODES = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
const RULE = "Run npm run lint before every commit."
const HOOK = "npm run lint --if-present"

const ProposalsSchema = z.object({ proposals: z.array(z.object({ id: z.string(), status: z.string() }).loose()) })
const RequestSchema = z.object({ status: z.string() }).loose()
const SnapshotSchema = z.object({ requests: z.array(RequestSchema).default([]), control: z.object({ asks: z.array(z.object({ want: z.object({ kind: z.string(), of: z.string().optional() }).loose() }).loose()).optional() }).loose().optional() }).loose()
const ViewSchema = z.object({ status: z.string() }).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Evidence {
  harness: string
  version: string
  /** What the harness's processes ran from, as `ps` saw them under this proof: Mako's copy, or the proof fails. */
  ran: string[]
  /** Each kind: proposed with nothing written, its ask raised, applied once approved, its agent told. */
  rule: { proposed: boolean; unwritten: boolean; asked: boolean; applied: boolean; told: boolean }
  hook: { proposed: boolean; unwritten: boolean; asked: boolean; applied: boolean; told: boolean }
  ok: boolean
  error?: string
}
const evidence: Evidence[] = []
const blank = () => ({ proposed: false, unwritten: false, asked: false, applied: false, told: false })

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-config-proposals-${harness}-`))
  const heard: string[] = []
  let steps: NonNullable<ScriptedReply["call"]>[] = []
  const mark = `CP-TURN-1-${harness}`
  const reply = (text: string): ScriptedReply => {
    heard.push(text)
    if (text.includes(mark) && !steps.length && !heard.slice(0, -1).some((each) => each.includes(mark)))
      steps = [
        ...makoToolCalls(harness, "memory_save", { scope: "folder", topic: "lint", lesson: RULE, rule: true, quote: "always run lint before committing here", clientKey: "rule-lint" }, "call_rule"),
        ...makoToolCalls(harness, "hook", { action: "add", harness: "claude", scope: "project", event: "PreToolUse", matcher: "Bash", command: HOOK, why: "Lint runs before each commit whatever the agent remembers.", clientKey: "hook-lint" }, "call_hook"),
      ]
    const call = steps.shift()
    return call ? { call } : { text: "OK." }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "Config proposals proof" })
  const build = pinned.builds[harness]!
  const row: Evidence = { harness, version: build.version, ran: [], rule: blank(), hook: blank(), ok: false }
  let host: ReturnType<typeof startBenchHost> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
    const project = join(folder, "project")
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `config-proposals-${harness}`)
    assertScratchEnvironment(home.env, `prove-config-proposals ${harness}`)
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, "package.json"), JSON.stringify({ name: "proof", scripts: { lint: "true" } }))
    if (harness === "grok") {
      mkdirSync(join(home.home, ".grok"), { recursive: true })
      writeFileSync(join(home.home, ".grok", "trusted_folders.toml"), `[folders.${JSON.stringify(realpathSync(project))}]\ntrusted = true\n`)
    }
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
    git("init", "-q", "-b", "main")
    git("add", "-A")
    git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")

    const dataRoot = join(folder, "data")
    host = startBenchHost({ dataRoot, env: home.env })
    await benchHostReady(host)
    const client = randomUUID()
    const call = (channel: string, ...args: unknown[]) => invokeRuntime(host!.socket, client, channel, args, 1, { timeoutMs: 300_000 })
    const conversationId = randomUUID()
    const snapshot = async () => SnapshotSchema.parse(await call("mako:live-snapshot", conversationId))
    const settled = async (seen: (text: string) => boolean, what: string) => {
      for (const deadline = Date.now() + 240_000; ; await pause(500)) {
        const { requests } = await snapshot()
        if (heard.some(seen) && !steps.length && requests.length && requests.every((request) => request.status !== "dispatching" && request.status !== "queued" && request.status !== "running")) return
        if (Date.now() > deadline) throw new Error(`${harness}: ${what} didn't reach the model and settle: ${JSON.stringify(requests.slice(-2))}; host: ${host!.said()}`)
      }
    }
    const pending = (kind: string) => {
      const file = join(dataRoot, "proposals", `${kind}.json`)
      return existsSync(file) ? ProposalsSchema.parse(JSON.parse(readFileSync(file, "utf8"))).proposals : []
    }
    const ruleText = () => (existsSync(join(dataRoot, "rule-layers.json")) ? readFileSync(join(dataRoot, "rule-layers.json"), "utf8") : "")
    const hookText = () => (existsSync(join(project, ".claude", "settings.json")) ? readFileSync(join(project, ".claude", "settings.json"), "utf8") : "")

    await call("mako:open-tab", { cwd: project })
    await call("mako:live-start", harness, project, { conversationId, modeId: MODES.get(harness) ?? accessModeId("full"), title: "Config proposals proof", initialRequest: { id: randomUUID(), text: `Always run lint before committing here: make it a rule and a hook. ${mark}`, attachments: [] } })
    await settled((text) => text.includes(mark), "the first turn")

    const asks = (await snapshot()).control?.asks ?? []
    for (const [kind, kept] of [["rule", row.rule], ["hook", row.hook]] as const) {
      const proposals = pending(kind)
      kept.proposed = proposals.length === 1 && proposals[0]!.status === "pending"
      kept.asked = asks.some((ask) => ask.want.kind === "proposal" && ask.want.of === kind)
    }
    row.rule.unwritten = !ruleText().includes(RULE)
    row.hook.unwritten = !hookText().includes(HOOK)
    // The person approves each on its card.
    for (const kind of ["rule", "hook"] as const) {
      const id = pending(kind)[0]?.id
      if (id) assert.equal(ViewSchema.parse(await call("mako:config-proposal-decide", kind, id, true)).status, "approved", `${kind} approved`)
    }
    row.rule.applied = ruleText().includes(RULE)
    row.hook.applied = hookText().includes(HOOK)
    // Each decision reaches its agent as Mako's note, a turn of its own.
    await settled((text) => text.includes("approved your proposal to add the hook"), "the hook's note")
    await settled((text) => text.includes("approved your proposal to change the rules for this folder"), "the rule's note")
    const told = heard.join("\n")
    row.rule.told = told.includes("approved your proposal to change the rules for this folder")
    row.hook.told = told.includes("approved your proposal to add the hook PreToolUse in Claude Code")
    row.ok = [row.rule, row.hook].every((kind) => Object.values(kind).every(Boolean))
    await call("mako:live-close", conversationId).catch(() => undefined)
    row.ran = pinned.assertRanPinned(harness, await watch.stop())
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error)
    row.ok = false
  } finally {
    await watch.stop()
    if (host) {
      host.child.kill("SIGTERM")
      await pause(1_500)
      if (host.child.exitCode === null) host.child.kill("SIGKILL")
    }
    await model.close()
    if (!values.keep) rmSync(folder, { recursive: true, force: true })
  }
  evidence.push(row)
}

const report = { proof: "agents' rule and hook proposals through Mako's tools on each harness: proposed, approved on their cards, applied, their agents told", builds: pinned.folder, cursor: "no sealed run: its model is behind Cursor's service", harnesses: evidence }
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
for (const row of evidence)
  console.log(`${row.ok ? "PASS" : "FAIL"} ${row.harness} ${row.version} ran ${row.ran.join(", ") || "nothing seen"}: rule ${JSON.stringify(row.rule)} hook ${JSON.stringify(row.hook)}${row.error ? ` error ${row.error}` : ""}`)
if (!values.keep) await pinned.remove()
process.exit(evidence.length === harnesses.length && evidence.every((row) => row.ok) ? 0 : 1)
