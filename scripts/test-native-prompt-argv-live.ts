import "./lib/scratch-git.mjs"
// Each harness's headless run takes the person's prompt outside its command
// line, which every user of this machine can read with `ps`: the real CLI
// runs the command its native runner builds, handed the prompt as Mako's
// native runs hand it (`handOffPrompt`), in a sealed home against the
// scripted model. While it runs, every process's arguments are sampled for a
// marker in the prompt; the model must hear the marker and the run answer.
// A CLI that isn't installed is skipped, saying so. Devin needs this Mac's
// sign-in to start its print mode at all; its answer still comes from the
// scripted model. Cursor's SDK child runs with a stand-in key: the child
// reads the prompt and starts the run, and the account refuses it.
//
//   tsx scripts/test-native-prompt-argv-live.ts [<harness>...]
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readdir, symlink } from "node:fs/promises"
import { join } from "node:path"
import { normalizeCursorSdkModels } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { handOffPrompt } from "@mako/host/conversations/native-prompt"
import { resolveExecutable } from "@mako/host/base/executable"
import { claudeNativeRunner } from "@mako/host/harnesses/claude/native-runner"
import { codexNativeRunner } from "@mako/host/harnesses/codex/native-runner"
import { cursorSdkNativeRunner } from "@mako/host/harnesses/cursor/sdk/native-runner"
import { devinExecutable } from "@mako/host/harnesses/devin/executable"
import { devinNativeRunner } from "@mako/host/harnesses/devin/native-runner"
import { grokNativeRunner } from "@mako/host/harnesses/grok/native-runner"
import type { NativeCommand, NativeRunner } from "@mako/host/harnesses/native-runner"
import { openCodeNativeRunner } from "@mako/host/harnesses/opencode/native-runner"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { realModelsFor } from "./lib/real-models.mjs"
import { personSignInFile } from "./scratch-harness-home.ts"

const ANSWER = "scripted answer for the prompt check"
const stores = new NativeStores(false)

interface Ran { code: number | null; stdout: string; stderr: string; exposed: string[] }

/** Runs the command as `NativeRuns` launches it, sampling every process's arguments for `marker` until it exits. */
async function run(command: NativeCommand, sandbox: Sandbox, env: NodeJS.ProcessEnv, marker: string, extra: string[] = []): Promise<Ran> {
  const executable = resolveExecutable(command.command, env) ?? command.command
  const handoff = handOffPrompt(command.prompt)
  const child = spawn(executable, [...command.args, ...extra, ...handoff.args], {
    cwd: sandbox.project, env: { ...env, ...command.env }, stdio: [handoff.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  })
  child.stdin?.on("error", () => {})
  child.stdin?.end(handoff.stdin)
  let stdout = "", stderr = ""
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString() })
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString() })
  const exposed = new Set<string>()
  let running = true
  const closed = new Promise<number | null>((resolve) => child.on("close", (code) => { running = false; resolve(code) }))
  const deadline = setTimeout(() => child.kill("SIGTERM"), 120_000)
  let samples = 0
  while (running) {
    const table = execFileSync("ps", ["-axww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    samples++
    for (const line of table.split("\n")) if (line.includes(marker)) exposed.add(line.trim().slice(0, 300))
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const code = await closed
  clearTimeout(deadline)
  handoff.release()
  assert.ok(samples > 0)
  return { code, stdout, stderr, exposed: [...exposed] }
}

function marker(harness: string, turn: string): string {
  return `heron-${harness}-${turn}-${Math.random().toString(36).slice(2, 8)}`
}

const checks = {
  async claude() {
    if (!resolveExecutable("claude")) return "not installed; skipped"
    return sandboxed("prompt-argv", "claude", async (sandbox) => {
      const heard: string[] = []
      const model = await scriptedModel({ reply: (text) => { heard.push(text); return { text: ANSWER } }, answers: SCRIPTED_GETS })
      try {
        const env = { ...sandbox.env }
        await pointAt("claude", sandbox, model.url, env, "prompt-argv")
        Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "prompt-argv" })
        const first = marker("claude", "fresh")
        await expectAnswered("claude fresh", await run(await claudeNativeRunner.fresh(`Say hi ${first}`, {}), sandbox, env, first), heard, first)
        const projects = join(sandbox.home, ".claude", "projects")
        const [folder] = await readdir(projects)
        const [file] = (await readdir(join(projects, folder!))).filter((name) => name.endsWith(".jsonl"))
        const second = marker("claude", "resume")
        await expectAnswered("claude resume", await run(await claudeNativeRunner.resume(file!.replace(/\.jsonl$/, ""), `Again ${second}`, {}), sandbox, env, second), heard, second)
        return "fresh and resume answered; no prompt in any process's arguments"
      } finally { await model.close() }
    })
  },
  async codex() {
    if (!resolveExecutable("codex")) return "not installed; skipped"
    return sandboxed("prompt-argv", "codex", async (sandbox) => {
      const heard: string[] = []
      const model = await scriptedModel({ reply: (text) => { heard.push(text); return { text: ANSWER } }, answers: SCRIPTED_GETS })
      try {
        const env = { ...sandbox.env }
        await pointAt("codex", sandbox, model.url, env, "prompt-argv")
        const first = marker("codex", "fresh")
        const fresh = await run(await codexNativeRunner.fresh(`Say hi ${first}`, {}), sandbox, env, first)
        await expectAnswered("codex fresh", fresh, heard, first)
        const session = /session id: (\S+)/.exec(fresh.stderr)?.[1]
        assert.ok(session, `codex names its session: ${fresh.stderr.slice(0, 500)}`)
        const second = marker("codex", "resume")
        await expectAnswered("codex resume", await run(await codexNativeRunner.resume(session, `Again ${second}`, {}), sandbox, env, second), heard, second)
        return "fresh and resume answered; no prompt in any process's arguments"
      } finally { await model.close() }
    })
  },
  async grok() {
    if (!resolveExecutable("grok")) return "not installed; skipped"
    return sandboxed("prompt-argv", "grok", async (sandbox) => {
      const heard: string[] = []
      const model = await scriptedModel({ reply: (text) => { heard.push(text); return { text: ANSWER } }, answers: SCRIPTED_GETS })
      try {
        const env = { ...sandbox.env }
        await pointAt("grok", sandbox, model.url, env, "prompt-argv")
        const first = marker("grok", "fresh")
        await expectAnswered("grok fresh", await run(await grokNativeRunner.fresh(`Say hi ${first}`, {}), sandbox, env, first), heard, first)
        return "fresh answered; no prompt in any process's arguments"
      } finally { await model.close() }
    })
  },
  async opencode() {
    const runner = openCodeNativeRunner(stores)
    if (!runner.available()) return "not installed; skipped"
    return sandboxed("prompt-argv", "opencode", async (sandbox) => {
      const heard: string[] = []
      const model = await scriptedModel({ reply: (text) => { heard.push(text); return { text: ANSWER } }, answers: SCRIPTED_GETS })
      try {
        const env = { ...sandbox.env }
        await pointAt("opencode", sandbox, model.url, env, "prompt-argv")
        const first = marker("opencode", "fresh")
        // A sealed home has no background service of its own to reach; a private server answers instead.
        const command = await runner.fresh(`Say hi ${first}`, { model: "anthropic/claude-sonnet-4-5" }, env)
        await expectAnswered("opencode fresh", await run(command, sandbox, env, first, ["--standalone"]), heard, first)
        return "fresh answered; no prompt in any process's arguments"
      } finally { await model.close() }
    })
  },
  async devin() {
    if (!devinExecutable()) return "not installed; skipped"
    // Its model is scripted, but Devin starts only signed in, and the sign-in linked here is the person's account.
    if (!realModelsFor("prompt arguments on Devin", "nothing to a model, but signs Devin in as the person")) return "needs the person's sign-in; skipped"
    const signedIn = personSignInFile(".local/share/devin/credentials.toml")
    if (!existsSync(signedIn)) return "not signed in; skipped"
    return sandboxed("prompt-argv", "devin", async (sandbox) => {
      const heard: string[] = []
      const model = await scriptedWindsurf({ reply: (text) => { heard.push(text); return { text: ANSWER } } })
      try {
        const env = { ...sandbox.env }
        await pointAt("devin", sandbox, model.url, env, "prompt-argv")
        await mkdir(join(sandbox.home, ".local/share/devin"), { recursive: true })
        await symlink(signedIn, join(sandbox.home, ".local/share/devin/credentials.toml"))
        const first = marker("devin", "fresh")
        await expectAnswered("devin fresh", await run(await devinNativeRunner.fresh(`Say hi ${first}`, {}), sandbox, env, first), heard, first)
        return "fresh answered; no prompt in any process's arguments"
      } finally { await model.close() }
    })
  },
  async cursor() {
    return sandboxed("prompt-argv", "cursor", async (sandbox) => {
      const catalog = normalizeCursorSdkModels([{ id: "composer-2", displayName: "Composer 2" }])
      const runner: NativeRunner = cursorSdkNativeRunner({
        stores,
        childLaunch: async () => ({ env: { CURSOR_API_KEY: "prompt-argv-stand-in" }, credential: { kind: "unavailable", reason: "stand-in" } }),
        stateRoot: () => join(sandbox.root, "cursor-state"),
        models: async () => catalog,
        home: sandbox.home,
      })
      const first = marker("cursor", "fresh")
      const command = await runner.fresh(`Say hi ${first}`, {})
      // The built child, as the app runs it; this script loads the host from source.
      command.args[0] = command.args[0]!.replace(/\/src\/(.*)\.(ts|js)$/, "/dist/$1.js")
      const ran = await run(command, sandbox, { ...sandbox.env }, first)
      assert.deepEqual(ran.exposed, [], `cursor: the prompt was on a command line: ${ran.exposed.join("\n")}`)
      assert.doesNotMatch(ran.stderr, /without a readable spec/, "the child reads its spec")
      assert.match(ran.stderr, /API Key/i, `the child read the prompt and started the run, which the stand-in key cannot pay for: ${ran.stderr.slice(-300)}`)
      return "the child read its prompt and started the run (refused for the stand-in key); no prompt in any process's arguments"
    })
  },
} satisfies Record<string, () => Promise<string>>

async function expectAnswered(label: string, ran: Ran, heard: readonly string[], word: string): Promise<void> {
  assert.deepEqual(ran.exposed, [], `${label}: the prompt was on a command line: ${ran.exposed.join("\n")}`)
  assert.equal(ran.code, 0, `${label} exited ${ran.code}: ${ran.stderr.slice(-800)}`)
  assert.ok(heard.some((text) => text.includes(word)), `${label}: the model heard the prompt`)
  assert.ok(ran.stdout.includes(ANSWER), `${label}: the run answered: ${ran.stdout.slice(-300)}`)
}

// The sampling sees a prompt that is on a command line, as the runners used to pass it.
await sandboxed("prompt-argv", "control", async (sandbox) => {
  const word = marker("control", "argv")
  const ran = await run({ command: "/bin/sh", args: ["-c", "sleep 0.5; true", word] }, sandbox, { ...sandbox.env }, word)
  assert.equal(ran.exposed.length, 1, "the sampling finds a prompt in a command line")
})

const named = process.argv.slice(2)
for (const harness of named.length ? named : Object.keys(checks)) {
  const check = Object.entries(checks).find(([name]) => name === harness)?.[1]
  if (!check) throw new Error(`No prompt check for ${harness}`)
  console.log(`${harness}: ${await check()}`)
}
