import "./lib/scratch-git.mjs"
/**
 * An agent's commit names its harness, model and Thread, on the real CLI through this checkout's host: a sealed home,
 * the scripted model (no account; nothing leaves this machine) telling the harness to commit from its own shell, in a
 * project whose own commit-msg hook (as husky keeps one, under core.hooksPath) still runs.
 *
 *   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-commit-attribution.ts [--harness codex,claude,opencode,grok]
 *
 * Build first: `npx tsgo -b packages/sessions packages/host`.
 */
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { harness: { type: "string", default: "codex,claude,opencode,grok" } } })
const HARNESSES = values.harness.split(",")
const COMMIT = "git add -A && git commit -q -m 'Add proof.txt'"
/** Each harness's own shell tool, as the scripted model calls it, and the access that runs it unasked. */
const SHELL = new Map<string, { mode: string; call: (id: string) => NonNullable<ScriptedReply["call"]> }>([
  ["claude", { mode: "bypassPermissions", call: (id) => ({ id, name: "Bash", arguments: { command: COMMIT } }) }],
  ["codex", { mode: "access:full", call: (id) => ({ id, name: "exec_command", arguments: { cmd: COMMIT } }) }],
  ["opencode", { mode: "access:full", call: (id) => ({ id, name: "shell", arguments: { command: COMMIT } }) }],
  ["grok", { mode: "access:full", call: (id) => ({ id, name: "run_terminal_command", arguments: { command: COMMIT, description: "Commit proof.txt", block_until_ms: 30000 } }) }],
])

const model = await scriptedModel({
  reply: (heard): ScriptedReply => {
    const result = /"role":"tool"[^}]*?"content":"((?:[^"\\]|\\.){0,600})/.exec(heard)?.[1] ?? /"type":"function_call_output"[^}]*?"output":"((?:[^"\\]|\\.){0,600})/.exec(heard)?.[1]
    if (process.env.PROOF_DEBUG && result !== undefined) console.error(`[model] the call answered: ${result}`)
    const harness = /COMMIT-WITH-(\w+)/.exec(heard)?.[1]
    // The call's result came back with its id: the commit ran.
    if (!harness || heard.includes(`call_commit_${harness}`)) return { text: "Committed." }
    return { text: "Committing.", call: SHELL.get(harness)!.call(`call_commit_${harness}`) }
  },
})
const results: Array<{ harness: string; ok: boolean; trailers: string[]; thread?: string }> = []
try {
  for (const harness of HARNESSES) {
    const folder = mkdtempSync(join(tmpdir(), `mako-commit-proof-${harness}-`))
    try {
      const home = seedScratchHome(folder, {})
      mkdirSync(join(folder, "tmp"), { recursive: true })
      home.env.TMPDIR = join(folder, "tmp")
      await pointAt(harness, { root: folder, home: home.home, project: folder, env: home.env, scrub: (text) => text }, model.url, home.env, "prove-commit-attribution")
      assertScratchEnvironment(home.env, `prove-commit-attribution ${harness}`)
      // The project: its own commit-msg hook under core.hooksPath, as husky keeps it.
      const project = join(folder, "project")
      mkdirSync(join(project, ".husky", "_"), { recursive: true })
      const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
      git("init", "-q", "-b", "main")
      git("config", "user.name", "Proof Person")
      git("config", "user.email", "person@example.invalid")
      git("config", "core.hooksPath", ".husky/_")
      writeFileSync(join(project, ".husky", "_", "commit-msg"), `#!/bin/sh\ngit interpret-trailers --in-place --if-exists doNothing --trailer "Repo-Hook: ran" "$1"\n`)
      chmodSync(join(project, ".husky", "_", "commit-msg"), 0o755)
      writeFileSync(join(project, "README.md"), "proof\n")
      git("add", "-A")
      git("commit", "-q", "--no-verify", "-m", "Start")
      writeFileSync(join(project, "proof.txt"), "made by an agent\n")

      const dataRoot = join(folder, "data")
      const host = startBenchHost({ dataRoot, env: home.env })
      try {
        await benchHostReady(host)
        const client = randomUUID()
        const call = (channel: string, ...args: unknown[]) => invokeRuntime(host.socket, client, channel, args, 1, { timeoutMs: 300_000 })
        const conversationId = randomUUID()
        await call("mako:live-start", harness, project, { conversationId, modeId: SHELL.get(harness)!.mode, title: "Commit proof", initialRequest: { id: randomUUID(), text: `Commit proof.txt. COMMIT-WITH-${harness}`, attachments: [] } })
        let log = ""
        for (const deadline = Date.now() + 240_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 500))) {
          log = git("log", "-1", "--format=%s%n%(trailers:only,unfold)")
          if (log.startsWith("Add proof.txt")) break
        }
        const trailers = log.split("\n").slice(1).filter(Boolean)
        const made = trailers.find((line) => line.startsWith("Made-with: Mako ("))
        const ok = log.startsWith("Add proof.txt") && trailers.includes("Repo-Hook: ran") && Boolean(made && / · Thread [0-9a-f]{8}$/.test(made))
        results.push({ harness, ok, trailers })
        console.log(`${ok ? "PASS" : "FAIL"} ${harness}: ${log.startsWith("Add proof.txt") ? trailers.join(" | ") : `no commit; host said: ${host.said().slice(-400)}`}`)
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
process.exit(results.every((result) => result.ok) ? 0 : 1)
