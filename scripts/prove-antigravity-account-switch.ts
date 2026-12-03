// Several Antigravity accounts on one conversation store, proven on the real agy against the scripted Gemini endpoint in
// a scratch home: no Google account and no real key is used.
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/prove-antigravity-account-switch.ts [--agy <agy>] [--keep]
//
// Without `--agy` (or `MAKO_AGY`), Mako's pinned build for this machine is downloaded into the scratch folder, checked
// against its sha256. Each account is made and launched through Mako's own Antigravity accounts (`antigravityAccounts`)
// and launch (`antigravityAcp.launch`). What it proves:
//
// 1. A conversation started on saved key A is opened with `session/load` on saved key B, each in its own app data dir
//    whose conversations link the one store: B's next model request carries A's turn, sent with B's key alone.
// 2. It goes on again under the default account (a key in the terminal's environment, in Mako's folder for keys).
// 3. A Google sign-in kept beside the default (`prepareAccountLogin`) runs agy's own Google sign-in for its own app
//    data dir, which is linked to the same store before it signs in (the sign-in itself isn't completed here).
// 4. Each account its own store, nothing linked, as before: `session/load` on B finds nothing. Why the switch used to
//    start a new session.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, request as httpRequest } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"
import { z } from "zod"
import { memorySecrets } from "@mako/host/base/secrets"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { antigravityAcp } from "@mako/host/harnesses/antigravity/acp"
import { AGY_SHARED_ENTRIES } from "@mako/host/harnesses/antigravity/account-directory"
import { antigravityAccounts } from "@mako/host/harnesses/antigravity/accounts"
import { PinnedBuilds } from "@mako/host/harnesses/pinned-builds"
import { AGY_CLI_DATA, AGY_KEY_DATA, agyConversationPath, agyDataDirectory, agySignInDirectory } from "@mako/sessions"
import type { JsonObject } from "@mako/host/contracts/json"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { agy: { type: "string" }, keep: { type: "boolean", default: false } } })
const root = await mkdtemp(join(tmpdir(), "mako agy accounts "))
const KEY_A = "mako-proof-key-a"
const KEY_B = "mako-proof-key-b"
const KEY_D = "mako-proof-key-default"
const WORD = "PELICAN-4471"

async function agyBuild(): Promise<{ executable: string; builds?: string }> {
  const named = values.agy ?? process.env.MAKO_AGY
  if (named) return { executable: named, ...existsSync(join(dirname(named), "build.json")) && { builds: dirname(dirname(dirname(named))) } }
  const builds = new PinnedBuilds({ root: join(root, "builds") })
  // A download of the archive the manifest names into the scratch folder, held to its sha256: no installer runs.
  const harness = "antigravity"
  const placed = await builds.install(harness)
  console.log(`  Mako's pinned agy ${placed.version} for this machine: ${placed.executable}`)
  return { executable: placed.executable, builds: builds.root }
}

const Response = z.object({ id: z.number(), result: z.unknown().optional(), error: z.object({ message: z.string() }).loose().optional() }).loose()
const Request = z.object({ id: z.union([z.number(), z.string()]), method: z.string() }).loose()

/** One `agy acp` process, driven over ACP as Mako drives it. */
async function agyAcp(agy: string, env: NodeJS.ProcessEnv, cwd: string) {
  const launch = await antigravityAcp.launch({ appPath: process.cwd(), execPath: process.execPath, cwd, env, routesCalls: false, dataRoot: join(root, "mako data") })
  assert.ok(launch, "the launch")
  const child = spawn(agy, launch.args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
  let stderr = ""
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8_000) })
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  let next = 0
  const send = (message: JsonObject) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
  createInterface({ input: child.stdout }).on("line", (line) => {
    let message: unknown
    try { message = JSON.parse(line) } catch { return }
    const request = Request.safeParse(message).data
    // SAFETY: a parsed JSON-RPC request is an object: `Request` took it as one.
    if (request && !("result" in (message as object))) return void send({ id: request.id, error: { code: -32601, message: "This proof answers no request" } })
    const response = Response.safeParse(message).data
    const waiting = response && pending.get(response.id)
    if (!waiting || !response) return
    pending.delete(response.id)
    if (response.error) waiting.reject(new Error(response.error.message))
    else waiting.resolve(response.result)
  })
  const call = (method: string, params: JsonObject) => {
    const id = ++next
    const waiting = Promise.withResolvers<unknown>()
    pending.set(id, waiting)
    send({ id, method, params })
    const timer = setTimeout(() => waiting.reject(new Error(`${method} unanswered after 120 s; agy said: ${stderr.slice(-2_000)}`)), 120_000)
    return waiting.promise.finally(() => clearTimeout(timer))
  }
  await call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  if (launch.authenticateWith) await call("authenticate", { methodId: launch.authenticateWith })
  return {
    args: launch.args,
    call,
    async close() {
      child.stdin.end()
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = new Promise((resolve) => child.once("exit", resolve))
      child.kill()
      await exited
    },
  }
}

try {
  const { executable: agy, builds } = await agyBuild()
  const home = join(root, "home")
  const project = join(root, "project")
  await mkdir(home, { recursive: true })
  await mkdir(project, { recursive: true })

  // Every request agy sends the model, with the key it sent it with (`x-goog-api-key`), through a recording proxy.
  const heard: { key: string; body: string }[] = []
  const model = await scriptedModel({
    reply: (body): ScriptedReply => /what was the word/i.test(body) ? { text: `The word was ${WORD}.` } : { reasoning: "The person gave me a word to keep.", text: "Noted." },
    aside: "A title",
  })
  const proxy = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk))
    incoming.on("end", () => {
      const body = Buffer.concat(chunks)
      const key = String(incoming.headers["x-goog-api-key"] ?? new URL(incoming.url ?? "/", "http://proxy").searchParams.get("key") ?? "")
      if (incoming.method === "POST") heard.push({ key, body: body.toString("utf8") })
      const forward = httpRequest(new URL(incoming.url ?? "/", model.url), { method: incoming.method, headers: incoming.headers }, (answer) => {
        outgoing.writeHead(answer.statusCode ?? 500, answer.headers)
        answer.pipe(outgoing)
      })
      forward.end(body)
    })
  })
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
  // SAFETY: a server listening on a TCP port reports an `AddressInfo`.
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`

  const base: NodeJS.ProcessEnv = {
    PATH: `${dirname(agy)}${delimiter}/usr/bin${delimiter}/bin`, AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"), GOOGLE_GEMINI_BASE_URL: url,
    ...builds && { MAKO_HARNESS_BUILDS: builds },
  }
  const gemini = join(home, ".gemini")
  const store = (id: string) => join(gemini, AGY_CLI_DATA, "conversations", `${id}.db`)
  // Mako's own accounts, in the scratch home: two saved keys, and the default on a key in the environment.
  const saved = { HOME: process.env.HOME, PATH: process.env.PATH }
  Object.assign(process.env, { HOME: home, PATH: base.PATH })
  const accounts = antigravityAccounts(new AccountRoot(join(root, "mako", "accounts")), memorySecrets())
  const KEY_ACCOUNT_A = "key.00000000-0000-4000-8000-00000000000a"
  const KEY_ACCOUNT_B = "key.00000000-0000-4000-8000-00000000000b"
  await accounts.addApiKey!(KEY_ACCOUNT_A, KEY_A)
  await accounts.addApiKey!(KEY_ACCOUNT_B, KEY_B)
  // A saved key's launch drops any endpoint from the environment (it's scoped to Google's): the stand-in goes back on
  // after, as the person's own setup would point agy at it.
  const standIn = async (env: Promise<NodeJS.ProcessEnv>) => ({ ...await env, GOOGLE_GEMINI_BASE_URL: url })
  const A = await standIn(accounts.accountEnv(KEY_ACCOUNT_A, { ...base }))
  const B = await standIn(accounts.accountEnv(KEY_ACCOUNT_B, { ...base }))
  const D = await standIn(accounts.accountEnv("default", { ...base, GEMINI_API_KEY: KEY_D }))
  const keys = (from: number) => [...new Set(heard.slice(from).map((each) => each.key))]
  const asks = (from: number) => heard.slice(from).some((each) => each.body.includes(WORD) && /what was the word/i.test(each.body))

  // ── 1. Started on A, opened and continued on B.
  const first = await agyAcp(agy, A, project)
  assert.deepEqual(first.args.slice(-2), ["--app-data-dir", agyDataDirectory(A)], "a saved key runs in its own app data dir")
  const { sessionId } = z.object({ sessionId: z.string() }).parse(await first.call("session/new", { cwd: project, mcpServers: [] }))
  await first.call("session/prompt", { sessionId, prompt: [{ type: "text", text: `Keep this word for later: ${WORD}` }] })
  await first.close()
  assert.ok(existsSync(store(sessionId)), "A's conversation was written into the one store")
  assert.equal(agyConversationPath(A, sessionId), store(sessionId), "Mako reads A's conversation there")
  assert.equal(agyConversationPath(B, sessionId), store(sessionId), "and B's launch finds it at the same place")
  for (const entry of AGY_SHARED_ENTRIES) assert.ok(lstatSync(join(gemini, agyDataDirectory(A), entry)).isSymbolicLink(), `A's ${entry} is the store's`)
  assert.deepEqual(keys(0), [KEY_A], "A's turn went with A's key")
  const beforeB = heard.length
  const second = await agyAcp(agy, B, project)
  await second.call("session/load", { sessionId, cwd: project, mcpServers: [] })
  await second.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "What was the word?" }] })
  await second.close()
  assert.deepEqual(keys(beforeB), [KEY_B], "B's turn went with B's key alone")
  assert.ok(asks(beforeB), "B's request carried A's turn: the same conversation went on")
  console.log(`  1. started on key A, went on under key B: B's ${heard.length - beforeB} model request(s) carried A's turn, each with B's key only`)

  // ── 2. Again under the default account, on the terminal's key, in Mako's folder for keys.
  const beforeD = heard.length
  const third = await agyAcp(agy, D, project)
  assert.deepEqual(third.args.slice(-2), ["--app-data-dir", AGY_KEY_DATA])
  await third.call("session/load", { sessionId, cwd: project, mcpServers: [] })
  await third.call("session/prompt", { sessionId, prompt: [{ type: "text", text: "What was the word?" }] })
  await third.close()
  assert.deepEqual(keys(beforeD), [KEY_D], "the default's turn went with its own key")
  assert.ok(asks(beforeD), "and carried the conversation")
  console.log("  2. and on again under the default account's key")

  // ── 3. A Google sign-in kept beside the default: agy's own sign-in, for its own folder on the same store. A stand-in
  // `open` takes the page agy opens, and nothing is pasted back, so no account signs in.
  const opener = join(root, "opener")
  await mkdir(opener, { recursive: true })
  const opened = join(opener, "opened")
  await writeFile(join(opener, "open"), `#!/bin/sh\necho "$@" >> "${opened}"\n`, { mode: 0o755 })
  process.env.PATH = `${opener}${delimiter}${base.PATH}`
  const login = await accounts.prepareAccountLogin!({ name: "work", renew: false })
  assert.ok(login.kind === "command")
  assert.ok(lstatSync(join(gemini, agySignInDirectory("work"), "conversations")).isSymbolicLink(), "its folder links the store before it signs in")
  const signIn = spawnSync(login.executable, login.args, { env: { ...login.env, PATH: process.env.PATH }, input: "", encoding: "utf8", timeout: 60_000 })
  const said = `${signIn.stdout}${signIn.stderr}`
  assert.match(said, /accounts\.google\.com\/o\/oauth2/, `agy ran Google's sign-in; it said: ${said.slice(-500)}`)
  // agy hands its page to `open` as well, unless its input has already ended, as it has here.
  if (existsSync(opened)) assert.match(readFileSync(opened, "utf8"), /accounts\.google\.com/, "the page it opened is Google's")
  assert.ok(!existsSync(join(gemini, agySignInDirectory("work"), "antigravity-oauth-token")), "nothing pasted back, nothing signed in")
  console.log(`  3. a Google sign-in for its own folder: agy started Google's sign-in and asked for its code (${login.args.join(" ")})`)
  Object.assign(process.env, saved)

  // ── 4. As before: each key its own store, nothing linked. B can't open A's conversation.
  const apart = (key: string, id: string): NodeJS.ProcessEnv => ({ ...base, GEMINI_API_KEY: key, MAKO_AGY_DATA_DIRECTORY: `mako-antigravity-key.${id}` })
  const C = apart(KEY_A, "00000000-0000-4000-8000-00000000000c")
  const E = apart(KEY_B, "00000000-0000-4000-8000-00000000000e")
  const fourth = await agyAcp(agy, C, project)
  const alone = z.object({ sessionId: z.string() }).parse(await fourth.call("session/new", { cwd: project, mcpServers: [] })).sessionId
  await fourth.call("session/prompt", { sessionId: alone, prompt: [{ type: "text", text: `Keep this word for later: ${WORD}` }] })
  await fourth.close()
  const fifth = await agyAcp(agy, E, project)
  const refused = await fifth.call("session/load", { sessionId: alone, cwd: project, mcpServers: [] }).then(() => undefined, (error: Error) => error.message)
  await fifth.close()
  assert.ok(refused, "a key with a store of its own can't open another's conversation")
  console.log(`  4. apart, as before: session/load under the other key said "${refused}"`)

  proxy.close()
  await model.close()
  console.log("PASS: Antigravity's accounts share one conversation store, and a conversation goes on under another account")
} finally {
  if (!values.keep && existsSync(root)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  else console.log(`  kept ${root}`)
}
