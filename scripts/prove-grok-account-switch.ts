import "./lib/scratch-git.mjs"
/**
 * Whether a Grok session goes on under another of the person's Grok accounts (`npx tsx
 * scripts/prove-grok-account-switch.ts`, not in CI; the first `grok` on PATH, or `GROK_BUILD=<path to a grok binary>`).
 *
 * Mako keeps each Grok account as its own credential, an auth file of its own (`GROK_AUTH_PATH`) and a key account's
 * key, and leaves sessions, config and skills in the one `~/.grok` (`grokAccountCapability.accountEnv`,
 * `grokKeyEnvironment`). In a scratch HOME, against the scripted model: two key accounts. A session started on account A, its process closed, is loaded with
 * `session/load` in a process launched under account B; B's next turn is checked for A's turns, A's reasoning, and B's
 * own key on every request after the switch. Nothing here reads the person's own accounts.
 */
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION, type Client, type SessionNotification } from "@agentclientprotocol/sdk"
import { acpReadable, acpWritable } from "@mako/host/harnesses/acp-stream"
import { acpClientCapabilities } from "@mako/host/harnesses/acp-source"
import { createGrokAcpSource } from "@mako/host/harnesses/grok/acp"
import { grokKeyEnvironment } from "@mako/host/harnesses/grok/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { scriptedModel } from "./scripted-model.ts"

const KEY_A = "xai-account-a-token"
const KEY_B = "xai-account-b-token"
const MODEL = "grok-4.6"
const source = createGrokAcpSource()

const root = realpathSync(mkdtempSync(join(tmpdir(), "grok-account-switch-")))
const after: (() => void | Promise<void>)[] = []
try {
  const home = join(root, "home")
  const project = join(root, "project")
  mkdirSync(join(home, ".grok"), { recursive: true })
  mkdirSync(project, { recursive: true })
  execFileSync("git", ["init", "-q", project])

  const model = await scriptedModel({
    answers: new Map([
      ["/v1/api-key", JSON.stringify({ redacted_api_key: "xai-...switch", user_id: "switch", name: "switch", acls: ["api-key:model:*", "api-key:endpoint:*"], api_key_blocked: false, api_key_disabled: false, team_blocked: false })],
      ["/v1/models", JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model", name: "Grok", context_window: 256_000 }] })],
    ]),
    reply: (heard) => {
      const word = [...heard.matchAll(/Remember the word (\w+)/g)].at(-1)?.[1] ?? "nothing"
      return { reasoning: `REASONING-ABOUT-${word.toUpperCase()}`, text: `Noted ${word}.` }
    },
  })
  after.push(() => model.close())

  // Mako's own account folders and environment, as a host builds them for two key accounts (`withApiKeyAccounts`):
  // each its key and an auth file of its own (`grokKeyEnvironment`). An xAI sign-in differs only in where its token
  // comes from (its own `GROK_AUTH_PATH`); a stand-in can't issue one, since Grok refreshes it at auth.x.ai.
  const accounts = new AccountRoot(join(root, "mako"))
  const keyOf: Record<string, string> = { "key.alpha": KEY_A, "key.beta": KEY_B }

  const bin = join(root, "bin")
  mkdirSync(bin)
  if (process.env.GROK_BUILD) symlinkSync(process.env.GROK_BUILD, join(bin, "grok"))
  const base: NodeJS.ProcessEnv = {
    PATH: [bin, process.env.PATH].join(":"), HOME: home, GROK_HOME: join(home, ".grok"), GROK_TELEMETRY_ENABLED: "0", GROK_DISABLE_AUTOUPDATER: "1",
    GROK_XAI_API_BASE_URL: `${model.url}/v1`, GROK_CLI_CHAT_PROXY_BASE_URL: `${model.url}/v1`, GROK_MODELS_BASE_URL: `${model.url}/v1`,
  }
  const version = execFileSync("grok", ["--version"], { env: base, encoding: "utf8" }).trim()
  const envOf = async (name: string) => grokKeyEnvironment(keyOf[name]!, base, accounts.dir("grok", name))

  const agent = async (name: string) => {
    const env = await envOf(name)
    const launch = await source.launch({ appPath: "/app", execPath: process.execPath, cwd: project, env, access: "ask" })
    assert.ok(launch)
    launch.configureEnvironment?.(env)
    const child = spawn(launch.command, launch.args, { cwd: project, env, stdio: ["pipe", "pipe", "ignore"] })
    after.push(() => void child.kill("SIGTERM"))
    const updates: SessionNotification[] = []
    const client: Client = {
      async requestPermission() { return { outcome: { outcome: "cancelled" } } },
      async sessionUpdate(notification) { updates.push(notification) },
    }
    const connection = new ClientSideConnection(() => client, ndJsonStream(acpWritable(child.stdin), acpReadable(child.stdout)))
    const initialized = await connection.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: acpClientCapabilities(source) })
    // A key account's Grok offers the key, which Mako's sign-in flow takes when a session asks for one (`openAuthenticatedSession`).
    const methods = (initialized.authMethods ?? []).map((method) => method.id)
    assert.ok(methods.includes("xai.api_key"), `Grok offers the account's key (offered ${methods.join(", ")})`)
    await connection.authenticate({ methodId: "xai.api_key" })
    return { child, connection, updates, env }
  }
  const close = async (child: ReturnType<typeof spawn>) => {
    child.kill("SIGTERM")
    await new Promise((exited) => child.once("exit", exited))
  }

  // Account A: a session with two turns.
  const a = await agent("key.alpha")
  assert.equal(a.env.GROK_AUTH_PATH, join(accounts.dir("grok", "key.alpha"), "auth.json"))
  const { sessionId } = await a.connection.newSession({ cwd: project, mcpServers: [] })
  for (const word of ["first", "second"])
    assert.equal((await a.connection.prompt({ sessionId, prompt: [{ type: "text", text: `Remember the word ${word}.` }] })).stopReason, "end_turn")
  await close(a.child)
  const onA = new Set(model.bearers)
  assert.ok(onA.has(KEY_A) && !onA.has(KEY_B), `account A's turns ran on A's key alone (saw ${[...onA].map((bearer) => bearer.slice(0, 18)).join(", ")})`)

  // Account B: the same session loaded and answered in.
  const bearersBefore = model.bearers.length
  const heardBefore = model.heard.length
  const b = await agent("key.beta")
  await b.connection.loadSession({ sessionId, cwd: project, mcpServers: [] })
  const replayed = b.updates.flatMap(({ update }) => update.sessionUpdate === "user_message_chunk" && update.content.type === "text" ? [update.content.text] : []).join("\n")
  assert.match(replayed, /first/, "account B loads account A's session with its turns")
  assert.equal((await b.connection.prompt({ sessionId, prompt: [{ type: "text", text: "Remember the word third." }] })).stopReason, "end_turn")
  await close(b.child)
  const sent = model.heard.slice(heardBefore)
  const onB = new Set(model.bearers.slice(bearersBefore))
  assert.ok(sent.length > 0, "account B's turn reached the model")
  const turn = sent.find((text) => /Remember the word third/.test(text))!
  assert.ok(turn, "B's turn carried its own prompt")
  assert.match(turn, /Remember the word first/, "B's request carries A's first turn")
  assert.match(turn, /Noted second/, "and A's answers")
  const reasoning = /REASONING-ABOUT-FIRST/.test(turn)
  assert.ok(onB.has(KEY_B) && !onB.has(KEY_A), `every request after the switch ran on B's key (saw ${[...onB].map((bearer) => bearer.slice(0, 18)).join(", ")})`)
  console.log(JSON.stringify({
    harness: "grok", version, paths: [...new Set(model.requests.map((request) => request.path))],
    resumedUnderOtherAccount: true, carriesHistory: true, carriesReasoning: reasoning, bearerAfterSwitch: [...onB],
  }, null, 2))
  console.log(`Grok ${version}: a session started on one account loads under another (GROK_AUTH_PATH apart, ~/.grok shared) and its next turn sends the whole conversation${reasoning ? ", reasoning included," : " (its reasoning not resent)"} on the second account's key alone`)
} finally {
  for (const done of after.reverse()) await done()
  await removeScratch(root)
}
