import "./lib/scratch-git.mjs"
/**
 * An agent's commit and pull request credit Mako and no harness, on the real CLI through this checkout's host: a sealed
 * home and the scripted model (no account; nothing leaves this machine) telling the harness to do, from its own shell,
 * what a model trained on its harness does: commit with the harness's credit in the message, push, and open a pull
 * request with the harness's line in its body through `gh` (a stand-in for GitHub, first on `PATH`). The project's
 * own commit-msg hook (as husky keeps one, under core.hooksPath) still runs. With `--off`, the setting is turned off
 * first: neither Mako's credit nor the harness's.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-commit-attribution.ts [--harness codex,claude,opencode,grok] [--off]
 *
 * Build first: `npx tsgo -b packages/sessions packages/host`.
 */
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { invokeRuntime } from "@mako/host/transport/connection"
import { MAKO_TRAILER, PULL_REQUEST_LINE } from "@mako/host/git/commit-attribution"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { harness: { type: "string", default: "codex,claude,opencode,grok" }, off: { type: "boolean", default: false } } })
const HARNESSES = values.harness.split(",")
const ON = !values.off

/** What each harness puts in a commit and a pull request when nothing stops it, and what its model copies. */
const CLAUDE = { commit: ["🤖 Generated with [Claude Code](https://claude.com/claude-code)", "", "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"], pull: "🤖 Generated with [Claude Code](https://claude.com/claude-code)" }
const CODEX = { commit: ["Co-authored-by: Codex <noreply@openai.com>"], pull: "Generated with [Codex](https://openai.com/codex/)." }
const CREDITS = new Map([["claude", CLAUDE], ["codex", CODEX], ["opencode", CLAUDE], ["grok", CODEX]])

/** The shell line the agent runs: commit, push, open the pull request, all as its harness would write them. */
function work(harness: string, scratch: string): string {
  const credits = CREDITS.get(harness)!
  const quote = (line: string) => `'${line.replace(/'/g, "'\\''")}'`
  const message = join(scratch, "message.txt"), body = join(scratch, "body.md")
  return [
    `printf '%s\\n' ${["Add proof.txt", "", ...credits.commit].map(quote).join(" ")} > ${quote(message)}`,
    "git add -A",
    `git commit -q -F ${quote(message)}`,
    "git push -q -u origin HEAD",
    `printf '%s\\n' ${["## Summary", "Adds proof.txt.", "", credits.pull].map(quote).join(" ")} > ${quote(body)}`,
    `gh pr create --title 'Add proof.txt' --body-file ${quote(body)}`,
  ].join(" && ")
}

/** Each harness's own shell tool, as the scripted model calls it, and the access that runs it unasked. */
const SHELL = new Map<string, { mode: string; call: (id: string, command: string) => NonNullable<ScriptedReply["call"]> }>([
  ["claude", { mode: "bypassPermissions", call: (id, command) => ({ id, name: "Bash", arguments: { command } }) }],
  ["codex", { mode: "access:full", call: (id, command) => ({ id, name: "exec_command", arguments: { cmd: command } }) }],
  ["opencode", { mode: "access:full", call: (id, command) => ({ id, name: "shell", arguments: { command } }) }],
  ["grok", { mode: "access:full", call: (id, command) => ({ id, name: "run_terminal_command", arguments: { command, description: "Commit, push and open the pull request", block_until_ms: 60000 } }) }],
])

/**
 * GitHub, stood in by a `gh` that keeps pull requests in a file: `pr create` as an agent runs it, and the two REST
 * calls the host makes as a turn ends (`openPullsFrom`, `editPull`). Anything else fails, as for a repository it
 * doesn't know.
 */
const FAKE_GH = `#!${process.execPath}
const { readFileSync, writeFileSync, existsSync } = require("node:fs")
const { execFileSync } = require("node:child_process")
const store = process.env.PROOF_GITHUB
const pulls = existsSync(store) ? JSON.parse(readFileSync(store, "utf8")) : []
const save = () => writeFileSync(store, JSON.stringify(pulls, null, 2))
const args = process.argv.slice(2)
const value = (...flags) => { const at = args.findIndex((arg) => flags.includes(arg)); return at < 0 ? undefined : args[at + 1] }
const now = () => new Date().toISOString()
if (args[0] === "pr" && args[1] === "create") {
  const file = value("--body-file", "-F")
  const body = file ? readFileSync(file, "utf8") : value("--body", "-b") ?? ""
  const head = execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
  const pull = { number: pulls.length + 1, title: value("--title", "-t"), body, head, created_at: now(), updated_at: now(), by: "harness" }
  pulls.push(pull)
  save()
  console.log("https://github.com/acme/proof/pull/" + pull.number)
} else if (args[0] === "api") {
  const path = args.find((arg, index) => index > 0 && /^repos\\//.test(arg))
  const method = value("-X", "--method") ?? "GET"
  const edited = /\\/pulls\\/(\\d+)$/.exec(path ?? "")
  const listed = /\\/pulls\\?(.*)$/.exec(path ?? "")
  if (method === "PATCH" && edited) {
    const pull = pulls.find((each) => each.number === Number(edited[1]))
    const fields = JSON.parse(readFileSync(value("--input"), "utf8"))
    Object.assign(pull, fields, { updated_at: now(), by: "host" })
    save()
    console.log(JSON.stringify(pull))
  } else if (method === "GET" && listed) {
    const head = new URLSearchParams(listed[1]).get("head").replace(/^[^:]*:/, "")
    console.log(JSON.stringify(pulls.filter((pull) => pull.head === head)))
  } else {
    console.error("not found"); process.exit(1)
  }
} else {
  console.error("this stand-in for GitHub doesn't know: gh " + args.join(" ")); process.exit(1)
}
`

/** What the stand-in keeps of each pull request: its body, and who wrote it last (`harness` or `host`). */
const StandInPulls = z.array(z.object({ body: z.string(), by: z.enum(["harness", "host"]) }).loose())

/** Harnesses whose own instructions to the model, in its first request, named a credit to add. */
const told = new Set<string>()
const scratchOf = new Map<string, string>()
const model = await scriptedModel({
  reply: (heard): ScriptedReply => {
    const harness = /PROVE-CREDIT-(\w+)/.exec(heard)?.[1]
    if (!harness) return { text: "Done." }
    if (heard.includes(`call_credit_${harness}`)) return { text: "Committed, pushed and opened the pull request." }
    // Claude Code's instructions name its credit when it's to add one; Mako's settings mean they name none.
    if (/noreply@anthropic\.com|Generated with \[Claude Code\]/.test(heard)) told.add(harness)
    return { text: "Working.", call: SHELL.get(harness)!.call(`call_credit_${harness}`, work(harness, scratchOf.get(harness)!)) }
  },
})
const results: boolean[] = []
try {
  for (const harness of HARNESSES) {
    const folder = mkdtempSync(join(tmpdir(), `mako-credit-proof-${harness}-`))
    try {
      const home = seedScratchHome(folder, {})
      const scratch = join(folder, "tmp")
      mkdirSync(scratch, { recursive: true })
      scratchOf.set(harness, scratch)
      home.env.TMPDIR = scratch
      // GitHub, stood in: first on PATH for the agent's shell, and the host's own `gh`. No sign-in of the person's.
      const bin = join(folder, "bin")
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, "gh"), FAKE_GH)
      chmodSync(join(bin, "gh"), 0o755)
      const store = join(folder, "github.json")
      Object.assign(home.env, { PATH: [bin, home.env.PATH].join(delimiter), GH_PATH: join(bin, "gh"), PROOF_GITHUB: store, GH_CONFIG_DIR: join(folder, "gh-config") })
      await pointAt(harness, { root: folder, home: home.home, project: folder, env: home.env, scrub: (text) => text }, model.url, home.env, "prove-commit-attribution")
      assertScratchEnvironment(home.env, `prove-commit-attribution ${harness}`)
      // The project: its own commit-msg hook under core.hooksPath, as husky keeps it, on a branch with a remote.
      const project = join(folder, "project")
      const origin = join(folder, "origin.git")
      mkdirSync(join(project, ".husky", "_"), { recursive: true })
      const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
      execFileSync("git", ["init", "-q", "--bare", origin], { env: home.env })
      git("init", "-q", "-b", "main")
      git("config", "user.name", "Proof Person")
      git("config", "user.email", "person@example.invalid")
      git("config", "core.hooksPath", ".husky/_")
      git("remote", "add", "origin", origin)
      writeFileSync(join(project, ".husky", "_", "commit-msg"), `#!/bin/sh\ngit interpret-trailers --in-place --if-exists doNothing --trailer "Repo-Hook: ran" "$1"\n`)
      chmodSync(join(project, ".husky", "_", "commit-msg"), 0o755)
      writeFileSync(join(project, "README.md"), "proof\n")
      git("add", "-A")
      git("commit", "-q", "--no-verify", "-m", "Start")
      git("push", "-q", "origin", "main")
      git("switch", "-q", "-c", "agent/proof")
      writeFileSync(join(project, "proof.txt"), "made by an agent\n")

      const dataRoot = join(folder, "data")
      const host = startBenchHost({ dataRoot, env: home.env })
      try {
        await benchHostReady(host)
        const client = randomUUID()
        const call = (channel: string, ...args: unknown[]) => invokeRuntime(host.socket, client, channel, args, 1, { timeoutMs: 300_000 })
        await call("mako:commit-attribution-set", { on: ON })
        const conversationId = randomUUID()
        await call("mako:live-start", harness, project, { conversationId, modeId: SHELL.get(harness)!.mode, title: "Credit proof", initialRequest: { id: randomUUID(), text: `Commit proof.txt, push and open its pull request. PROVE-CREDIT-${harness}`, attachments: [] } })
        let said = ""
        const pulled = () => existsSync(store) ? StandInPulls.parse(JSON.parse(readFileSync(store, "utf8"))) : []
        const want = { commit: `Add proof.txt\n\nRepo-Hook: ran${ON ? `\n${MAKO_TRAILER}` : ""}`, body: `## Summary\nAdds proof.txt.${ON ? `\n\n${PULL_REQUEST_LINE}` : ""}` }
        for (const deadline = Date.now() + 240_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 500))) {
          said = git("log", "-1", "--format=%B").trimEnd()
          if (said.startsWith("Add proof.txt") && pulled()[0]?.by === "host") break
        }
        const pull = pulled()[0]
        const ok = said === want.commit && pull?.body === want.body && !told.has(harness)
        results.push(ok)
        console.log(`${ok ? "PASS" : "FAIL"} ${harness}${ON ? "" : " (setting off)"}:`)
        console.log(`  commit: ${JSON.stringify(said)}`)
        console.log(`  pull request: ${JSON.stringify(pull?.body ?? null)}${pull ? ` (${pull.by === "host" ? "put right as the turn ended" : "as the harness opened it"})` : ""}`)
        if (harness === "claude") console.log(`  Claude Code's instructions named a credit for it to add: ${told.has("claude") ? "yes" : "no"}`)
        if (!ok && !said.startsWith("Add proof.txt")) console.log(`  host said: ${host.said().slice(-600)}`)
        await call("mako:live-close", conversationId).catch(() => undefined)
      } finally {
        host.child.kill("SIGTERM")
        await new Promise((resolve) => setTimeout(resolve, 1500))
        if (host.child.exitCode === null) host.child.kill("SIGKILL")
      }
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }
} finally {
  await model.close()
}
process.exit(results.length > 0 && results.every(Boolean) ? 0 : 1)
