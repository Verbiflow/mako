import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, globSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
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
 * Skills an agent makes with Mako's `skill` tool reach every harness's model, on Mako's own pinned builds: Claude Code
 * loads the project's and the Thread's own through Mako's plugin (`mako:<name>`, taken mid-session by `reloadPlugins`),
 * and every other harness hears in Mako's `skills` block the ones it doesn't load itself, and nothing of the ones it does.
 *
 * For each harness: a host of this checkout's build in a scratch home, its harness pointed at the scripted model (no
 * account, nothing leaves this machine), a project that is a Git checkout with a skill of its own in `.agents/skills`,
 * and the person's "Agents may add skills" switch on (`agents.addTools`), so a project skill applies at once. In the
 * first turn the model calls `skill create` for a Thread skill and a project skill; the next turn's request is read for
 * what reached the model.
 *
 * Cursor's model sits behind Cursor's service, so it has no sealed run here, as in `harness:layer`.
 *
 *   npx tsgo -b packages/sessions packages/host && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-skills-reach.ts --out <file> [--harnesses claude,codex,…] [--keep]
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
/** The skills, each with a token no harness's own words hold. */
const SKILLS = {
  existing: { name: "proj-existing", description: "Check the changelog before a release, token SK-EXISTING-11." },
  thread: { name: "thread-made", description: "Write this Thread's notes as bullets, token SK-THREAD-22." },
  project: { name: "proj-made", description: "Run the linter before a commit, token SK-PROJECT-33." },
} as const
const BLOCK_LEAD = "Skills you can follow here that your harness doesn't load itself"

const RequestSchema = z.object({ status: z.string() }).loose()
const SnapshotSchema = z.object({ requests: z.array(RequestSchema).default([]) }).loose()
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Evidence {
  harness: string
  version: string
  /** What the harness's processes ran from, as `ps` saw them under this proof: Mako's copy, or the proof fails. */
  ran: string[]
  created: { thread: boolean; project: boolean }
  /** In the turn after the skills were made: Claude's names for them, or the `skills` block's lines. */
  claude?: { existing: boolean; thread: boolean; project: boolean; noBlock: boolean }
  block?: { thread: boolean; existingListed: boolean; projectListed: boolean }
  ok: boolean
  error?: string
}
const evidence: Evidence[] = []

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-skills-reach-${harness}-`))
  const heard: string[] = []
  let steps: NonNullable<ScriptedReply["call"]>[] = []
  const reply = (text: string): ScriptedReply => {
    heard.push(text)
    if (text.includes(`SK-TURN-1-${harness}`) && !steps.length && !heard.slice(0, -1).some((each) => each.includes(`SK-TURN-1-${harness}`)))
      steps = [
        ...makoToolCalls(harness, "skill", { action: "create", name: SKILLS.thread.name, scope: "thread", description: SKILLS.thread.description, body: "Write the notes as bullets.", clientKey: "thread-made" }, "call_thread"),
        ...makoToolCalls(harness, "skill", { action: "create", name: SKILLS.project.name, scope: "project", description: SKILLS.project.description, body: "Run npm run lint first.", why: "The proof's project skill", clientKey: "proj-made" }, "call_project"),
      ]
    const call = steps.shift()
    return call ? { call } : { text: "OK." }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "Skills proof" })
  const build = pinned.builds[harness]!
  const row: Evidence = { harness, version: build.version, ran: [], created: { thread: false, project: false }, ok: false }
  let host: ReturnType<typeof startBenchHost> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
    const project = join(folder, "project")
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `skills-reach-${harness}`)
    assertScratchEnvironment(home.env, `prove-skills-reach ${harness}`)
    const existing = join(project, ".agents", "skills", SKILLS.existing.name)
    mkdirSync(existing, { recursive: true })
    writeFileSync(join(existing, "SKILL.md"), `---\nname: ${SKILLS.existing.name}\ndescription: ${JSON.stringify(SKILLS.existing.description)}\n---\n\nRead CHANGELOG.md first.\n`)
    // The person trusts the project in Grok, as Grok asks before it reads a project's skills (`folder-trust.ts`).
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
    await call("mako:preference-set", "agents.addTools", true)
    const conversationId = randomUUID()
    const settled = async (mark: string) => {
      for (const deadline = Date.now() + 240_000; ; await pause(500)) {
        const requests = SnapshotSchema.parse(await call("mako:live-snapshot", conversationId)).requests
        const asked = heard.findLast((text) => text.includes(mark))
        if (asked && !steps.length && requests.length && requests.every((request) => request.status !== "dispatching" && request.status !== "queued" && request.status !== "running")) return asked
        if (Date.now() > deadline) throw new Error(`${harness}'s turn ${mark} didn't reach the model and settle: ${JSON.stringify(requests.slice(-2))}; host: ${host!.said()}`)
      }
    }
    await call("mako:open-tab", { cwd: project })
    await call("mako:live-start", harness, project, { conversationId, modeId: MODES.get(harness) ?? accessModeId("full"), title: "Skills proof", initialRequest: { id: randomUUID(), text: `Make two skills. SK-TURN-1-${harness}`, attachments: [] } })
    await settled(`SK-TURN-1-${harness}`)
    // Where each was written: the Thread's in its data folder under the host's data root, the project's in the checkout.
    row.created = {
      thread: globSync(`**/skills/${SKILLS.thread.name}/SKILL.md`, { cwd: dataRoot }).some((path) => !path.includes("claude-plugin")),
      project: existsSync(join(project, ".agents", "skills", SKILLS.project.name, "SKILL.md")),
    }

    await call("mako:live-prompt", conversationId, randomUUID(), `Say OK. SK-TURN-2-${harness}`, [])
    const next = await settled(`SK-TURN-2-${harness}`)
    // What this turn says: Mako's note goes ahead of the person's words, after the first turn's.
    const after = next.lastIndexOf(`SK-TURN-1-${harness}`)
    const thisTurn = after === -1 ? next : next.slice(after)
    // The block's own lines, as the request carries them (a JSON body escapes its line breaks): a harness's own list of
    // its skills may use the same shape, so only what follows the block's lead counts.
    const lead = thisTurn.indexOf(BLOCK_LEAD)
    const blockLines = lead === -1 ? [] : thisTurn.slice(lead, lead + 2_200).split(/\\n|\n/).slice(1).filter((line) => line.startsWith("- ") || line.startsWith("…"))
    const listed = (name: string) => blockLines.some((line) => line.startsWith(`- ${name}: `))
    if (harness === "claude") {
      row.claude = { existing: next.includes(`mako:${SKILLS.existing.name}`), thread: next.includes(`mako:${SKILLS.thread.name}`), project: next.includes(`mako:${SKILLS.project.name}`), noBlock: !next.includes(BLOCK_LEAD) }
      row.ok = row.created.thread && row.created.project && Object.values(row.claude).every(Boolean)
    } else {
      row.block = { thread: listed(SKILLS.thread.name), existingListed: listed(SKILLS.existing.name), projectListed: listed(SKILLS.project.name) }
      // Every one of these reads the project's `.agents/skills` itself (Grok once the folder is trusted), so the block
      // lists only the Thread's own.
      row.ok = row.created.thread && row.created.project && row.block.thread && !row.block.existingListed && !row.block.projectListed
    }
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

const report = { proof: "skills made with Mako's skill tool reach each harness's model: Claude through Mako's plugin, the rest through the skills block", builds: pinned.folder, cursor: "no sealed run: its model is behind Cursor's service", harnesses: evidence }
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`)
for (const row of evidence)
  console.log(`${row.ok ? "PASS" : "FAIL"} ${row.harness} ${row.version} ran ${row.ran.join(", ") || "nothing seen"}: created ${JSON.stringify(row.created)} ${row.claude ? `claude ${JSON.stringify(row.claude)}` : `block ${JSON.stringify(row.block)}`}${row.error ? ` error ${row.error}` : ""}`)
if (!values.keep) await pinned.remove()
process.exit(evidence.length === harnesses.length && evidence.every((row) => row.ok) ? 0 : 1)
