import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import os from "node:os"
import { join } from "node:path"
import { mock } from "node:test"
import { z } from "zod"
import { AccountRoot, clearLoginPending, recordAccountHome } from "@mako/host/harnesses/accounts-common"
import { claudeAccountCapability } from "@mako/host/harnesses/claude/accounts"
import { scriptedModel } from "./scripted-model.ts"

/**
 * A Claude Code session goes on under another of the person's accounts, natively, as Mako launches the two: on a
 * fresh machine (no `~/.claude` at all), "personal" signed in through Mako's login and "work" an older profile whose CLI
 * had made a session store of its own. A session started on personal resumes under work: the stand-in model hears
 * work's access token, with personal's whole turn in the request, its thinking block and signature included, and the
 * session's file is the one file in the shared store. The real CLI in a scratch home, a stand-in model and made-up
 * tokens; a stand-in `security` keeps every Keychain read off the person's Keychain.
 *
 *   npx tsx scripts/prove-claude-account-switch.ts [claude executable]
 *
 * Without an argument it runs the build Mako ships (`@anthropic-ai/claude-agent-sdk-darwin-arm64`). Not in CI: it runs
 * the real CLI.
 */
const CLAUDE = process.argv[2] ?? join(import.meta.dirname, "..", "node_modules", "@anthropic-ai", "claude-agent-sdk-darwin-arm64", "claude")
const home = await realpath(await mkdtemp(join(os.tmpdir(), "mako-claude-switch-")))
mock.method(os, "homedir", () => home)
syncBuiltinESMExports()

function run(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve) => {
    const child = spawn(CLAUDE, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let err = ""
    child.stdout.on("data", (chunk: Buffer) => (out += chunk))
    child.stderr.on("data", (chunk: Buffer) => (err += chunk))
    const limit = setTimeout(() => child.kill(), 90_000)
    child.on("exit", (code) => {
      clearTimeout(limit)
      resolve({ code, out, err })
    })
  })
}

/** The parts of an Anthropic Messages request this proof reads: each message's text and thinking blocks. */
const Block = z.object({ type: z.string(), thinking: z.string().optional(), signature: z.string().optional(), text: z.string().optional() }).loose()
const AnthropicRequest = z.object({ messages: z.array(z.object({ role: z.string(), content: z.union([z.string(), z.array(Block)]) }).loose()) }).loose()

const THOUGHT = "personal-only-thought about the plan"
const ANSWER = "personal-first-answer"
let turn = 0
const model = await scriptedModel({
  reply: () => (++turn === 1 ? { reasoning: THOUGHT, text: ANSWER } : { text: "work-second-answer" }),
  aside: "notes",
})
const original = { ...process.env }
try {
  // Keychain reads go to a stand-in that has nothing, for Mako's reads and the CLI's alike: credentials are files.
  const bin = join(home, "bin")
  await mkdir(bin)
  await writeFile(join(bin, "security"), "#!/bin/sh\nexit 44\n", { mode: 0o755 })
  process.env.PATH = `${bin}:${original.PATH ?? ""}`
  process.env.HOME = home
  process.env.CLAUDE_CODE_EXECUTABLE = CLAUDE
  for (const key of ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) delete process.env[key]

  const root = new AccountRoot(join(home, ".mako"))
  const claude = claudeAccountCapability(root)
  const realHome = join(home, ".claude")
  const scopes = ["user:inference", "user:profile", "user:sessions:claude_code"]
  const signIn = async (dir: string, who: string) => {
    await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${who}`, refreshToken: `sk-ant-ort01-${who}`, expiresAt: Date.now() + 8 * 3_600_000, scopes, subscriptionType: "max" } }), { mode: 0o600 })
    await writeFile(join(dir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { accountUuid: `${who}-uuid`, organizationUuid: `${who}-org`, emailAddress: `${who}@example.invalid` } }))
  }

  // personal: signed in through Mako's own login on a machine with no ~/.claude. The login links before the CLI runs.
  assert.equal(await lstat(realHome).catch(() => null), null, "a fresh machine")
  assert.ok(claude.mode === "selectable" && claude.nativeLogin)
  const login = await claude.prepareAccountLogin({ name: "personal", renew: false })
  assert.equal(login.kind, "command")
  const personal = root.dir("claude", "personal")
  assert.equal(await realpath(join(personal, "projects")), join(realHome, "projects"), "personal's sessions are the shared store's before its CLI first runs")
  await signIn(personal, "personal")
  await clearLoginPending(personal)

  // work: an older profile whose CLI ran before the links, with a session of its own under its own projects folder.
  const work = root.dir("claude", "work")
  await mkdir(join(work, "projects", "-older"), { recursive: true })
  await writeFile(join(work, "projects", "-older", "older.jsonl"), "{}\n")
  await recordAccountHome(work, realHome)
  await signIn(work, "work")

  const project = join(home, "project")
  await mkdir(project)
  const launch = async (name: string) => ({
    ...await claude.accountEnv(name, process.env),
    ANTHROPIC_BASE_URL: model.url,
    DISABLE_TELEMETRY: "1", DISABLE_AUTOUPDATER: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  })

  const first = await run(["-p", "Start the plan.", "--output-format", "json"], project, await launch("personal"))
  assert.equal(first.code, 0, first.err.slice(-500))
  const session = String(JSON.parse(first.out).session_id)
  const firstBearers = new Set(model.bearers)
  console.log(`personal ran session ${session}; the model heard ${[...firstBearers].join(", ")}`)
  assert.deepEqual([...firstBearers], ["sk-ant-oat01-personal"])

  const files = (await readdir(join(realHome, "projects"), { recursive: true })).map(String)
  assert.ok(files.some((file) => file.endsWith(`${session}.jsonl`)), "the session's file is in the shared store")
  assert.ok(files.includes(join("-older", "older.jsonl")) === false, "work's own store isn't merged until work launches")

  const heardBefore = model.heard.length
  model.bearers.length = 0
  const workEnv = await launch("work")
  assert.ok((await lstat(join(work, "projects"))).isSymbolicLink(), "work's own store became a link at its launch")
  assert.ok((await readdir(join(realHome, "projects", "-older"))).includes("older.jsonl"), "and its older session joined the shared store")
  const second = await run(["-p", "Go on.", "--resume", session, "--output-format", "json"], project, workEnv)
  assert.equal(second.code, 0, second.err.slice(-500))
  assert.equal(String(JSON.parse(second.out).session_id), session, "the same session went on")
  const secondBearers = [...new Set(model.bearers)]
  console.log(`work resumed it; the model heard ${secondBearers.join(", ")}`)
  assert.deepEqual(secondBearers, ["sk-ant-oat01-work"], "every request of the resumed turn carried work's token, none personal's")
  const resumed = model.heard.slice(heardBefore).at(-1) ?? ""
  const request = AnthropicRequest.parse(JSON.parse(resumed))
  const blocks = request.messages.flatMap((message) => Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }])
  assert.ok(blocks.some((block) => block.type === "text" && block.text?.includes("Start the plan.")), "personal's prompt is in work's request")
  assert.ok(blocks.some((block) => block.type === "text" && block.text?.includes(ANSWER)), "and personal's answer")
  const thinking = blocks.find((block) => block.type === "thinking")
  console.log(`personal's thinking in work's request: ${thinking ? `"${thinking.thinking}" signed "${thinking.signature}"` : "absent"}`)
  assert.equal(thinking?.thinking, THOUGHT, "personal's thinking block went to work's request, as the provider issued it")
  assert.equal(thinking?.signature, "scripted", "with its signature")
  assert.match(JSON.parse(second.out).result, /work-second-answer/)
  console.log("ok  a Claude Code session started on one account resumes natively under another: one session file, the other account's token, the first account's turn and thinking signatures sent as they were issued")
} finally {
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]
  Object.assign(process.env, original)
  mock.restoreAll()
  syncBuiltinESMExports()
  await model.close()
  await rm(home, { recursive: true, force: true })
}
