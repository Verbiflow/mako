import "./lib/scratch-git.mjs"
/**
 * Whether a Devin session goes on under another of the person's Devin accounts (`npx tsx
 * scripts/prove-devin-account-switch.ts`, not in CI; `DEVIN_CLI_PATH=<a devin binary>`, Mako's pinned build).
 *
 * Mako keeps each Devin account as a data folder of its own (`XDG_DATA_HOME`) holding only its `credentials.toml`, every
 * other entry, `devin/cli/sessions.db` included, a link to the person's own (`createDevinAccountCapability.accountEnv`).
 * In a scratch HOME, against the scripted Windsurf server: two accounts, each a key of its own. A session started on
 * account A, its process closed, is loaded with `session/load` in a process launched under account B; B's next turn is
 * checked for A's turns, A's signed thinking, and B's key alone on every request after the switch. Nothing here reads
 * the person's own accounts.
 */
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION, type Client, type SessionNotification } from "@agentclientprotocol/sdk"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { acpReadable, acpWritable } from "@mako/host/harnesses/acp-stream"
import { acpClientCapabilities } from "@mako/host/harnesses/acp-source"
import { createDevinAcpSource } from "@mako/host/harnesses/devin/acp"
import { createDevinAccountCapability } from "@mako/host/harnesses/devin/accounts"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { removeScratch } from "./lib/scratch-processes.mjs"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

const KEY_A = "devin-account-a-key"
const KEY_B = "devin-account-b-key"
const cli = process.env.DEVIN_CLI_PATH
if (!cli) throw new Error("Set DEVIN_CLI_PATH to a devin binary (Mako's pinned build)")
const source = createDevinAcpSource(new NativeStores(false))

const root = realpathSync(mkdtempSync(join(tmpdir(), "devin-account-switch-")))
const after: (() => void | Promise<void>)[] = []
try {
  const home = join(root, "home")
  const project = join(root, "project")
  const data = join(home, ".local", "share")
  const config = join(home, ".config")
  mkdirSync(join(data, "devin"), { recursive: true })
  mkdirSync(join(config, "devin"), { recursive: true })
  mkdirSync(project, { recursive: true })
  execFileSync("git", ["init", "-q", project])
  // Devin checks its update manifest at startup unless told not to, as Mako's host image tells it.
  writeFileSync(join(config, "devin", "config.json"), JSON.stringify({ auto_update: false }))

  const keys: string[] = []
  const model = await scriptedWindsurf({
    reply: (heard) => {
      const word = [...heard.matchAll(/Remember the word (\w+)/g)].at(-1)?.[1] ?? "nothing"
      return { reasoning: `REASONING-ABOUT-${word.toUpperCase()}`, text: `Noted ${word}.` }
    },
    aside: "Title",
    seen: (message) => {
      const text = message.toString("latin1")
      keys.push(text.includes(KEY_A) ? KEY_A : text.includes(KEY_B) ? KEY_B : "neither")
    },
  })
  after.push(() => model.close())

  // Mako's own account folders and environment, as a host builds them.
  const accounts = new AccountRoot(join(root, "mako"))
  const capability = createDevinAccountCapability(accounts)
  const signIn = (name: string, key: string) => {
    const folder = join(accounts.dir("devin", name), "data", "devin")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "credentials.toml"), `windsurf_api_key = "${key}"\napi_server_url = "${model.url}"\n`, { mode: 0o600 })
  }
  signIn("alpha", KEY_A)
  signIn("beta", KEY_B)
  const base: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: home, TMPDIR: join(root, "tmp"), XDG_DATA_HOME: data, XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"), DEVIN_CLI_PATH: cli,
    DEVIN_API_URL: model.url, WINDSURF_WEBSITE_URL: model.url, DEVIN_WEBAPP_URL: model.url,
  }
  mkdirSync(join(root, "tmp"))
  const version = execFileSync(cli, ["--version"], { env: base, encoding: "utf8" }).trim()

  const agent = async (name: string) => {
    const env = await capability.accountEnv(name, base)
    const launch = await source.launch({ appPath: "/app", execPath: process.execPath, cwd: project, env, access: source.access?.default })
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
    await connection.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: acpClientCapabilities(source) })
    return { child, connection, updates, env }
  }
  const close = async (child: ReturnType<typeof spawn>) => {
    child.kill("SIGTERM")
    await new Promise((exited) => child.once("exit", exited))
  }

  // Account A: a session with two turns.
  const a = await agent("alpha")
  assert.equal(a.env.XDG_DATA_HOME, join(accounts.dir("devin", "alpha"), "data"))
  const { sessionId } = await a.connection.newSession({ cwd: project, mcpServers: [] })
  for (const word of ["first", "second"])
    assert.equal((await a.connection.prompt({ sessionId, prompt: [{ type: "text", text: `Remember the word ${word}.` }] })).stopReason, "end_turn")
  await close(a.child)
  const onA = new Set(keys)
  assert.ok(onA.has(KEY_A) && !onA.has(KEY_B), `account A's turns ran on A's key alone (saw ${[...onA].join(", ")})`)

  // Account B: the same session loaded from the one shared store, and answered in.
  const keysBefore = keys.length
  const heardBefore = model.heard.length
  const b = await agent("beta")
  await b.connection.loadSession({ sessionId, cwd: project, mcpServers: [] })
  assert.equal((await b.connection.prompt({ sessionId, prompt: [{ type: "text", text: "Remember the word third." }] })).stopReason, "end_turn")
  await close(b.child)
  const turn = model.heard.slice(heardBefore).find((heard) => /Remember the word third/.test(heard))
  const onB = new Set(keys.slice(keysBefore))
  assert.ok(turn, "B's turn reached the model")
  assert.match(turn, /Remember the word first/, "B's request carries A's first turn")
  assert.match(turn, /Noted second/, "and A's answers")
  const thinking = /REASONING-ABOUT-FIRST/.test(turn)
  assert.ok(onB.has(KEY_B) && !onB.has(KEY_A), `every request after the switch ran on B's key (saw ${[...onB].join(", ")})`)
  console.log(JSON.stringify({ harness: "devin", version, resumedUnderOtherAccount: true, carriesHistory: true, carriesSignedThinking: thinking, keysAfterSwitch: [...onB] }, null, 2))
  console.log(`Devin ${version}: a session started on one account loads under another (its own credentials.toml, sessions.db shared) and its next turn sends the whole conversation${thinking ? ", signed thinking included," : " (its thinking not resent)"} on the second account's key alone`)
} finally {
  for (const done of after.reverse()) await done()
  await removeScratch(root)
}
