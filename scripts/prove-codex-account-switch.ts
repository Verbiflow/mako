import assert from "node:assert/strict"
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { createServer } from "node:http"
import { existsSync, lstatSync } from "node:fs"
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { AccountRoot } from "@mako/host/harnesses/accounts-common"
import { codexAccountCapability } from "@mako/host/harnesses/codex/accounts"
import { CODEX_CLIENT_CAPABILITIES, codexInteractiveConfig } from "@mako/host/harnesses/codex/settings"
import type { DiscoveryProcesses } from "@mako/host/harnesses/discovery-process"
import { rpcPeer, sandboxed, stop } from "./harness-sandbox.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

/**
 * Whether a Codex thread goes on under another of the person's ChatGPT accounts, natively, on the build Mako ships
 * (`CODEX_EXECUTABLE`, its pinned copy). Two accounts are captured the way Mako keeps them (`codexAccountCapability`:
 * each its own `CODEX_HOME`, its `auth.json` private, every other entry linked to the person's `~/.codex`), each
 * signed in with made-up ChatGPT tokens of its own account id, against the scripted model. A thread starts on alpha
 * and answers with reasoning sealed for it (`encrypted_content`, which Codex keeps since it doesn't store responses);
 * then beta resumes it in an app-server of its own, and its next turn is read off the wire: which account's token it
 * carries, whether alpha's sealed reasoning goes with it, and whether it names alpha's response.
 *
 * Each case runs in a fresh scratch home, with the person's `~/.codex` either new (no `state_5.sqlite` yet) or one a
 * default-account Codex has already used:
 *
 *   held      alpha's app-server still holds the thread when beta resumes it
 *   released  alpha unsubscribes first and Mako waits for `thread/closed`
 *
 *   CODEX_EXECUTABLE=<codex> npx tsx --tsconfig tsconfig.app.json scripts/prove-codex-account-switch.ts [fresh|used] [held|released]
 *   CODEX_EXECUTABLE=<codex> PROCESSES=3 npx tsx --tsconfig tsconfig.app.json scripts/prove-codex-account-switch.ts refresh
 *
 * No account is used: the tokens are made up and every request goes to the stand-in.
 *
 * What it showed on 0.173.0 (2026-12-03), every case:
 *   - Beta's app-server resumes alpha's thread and runs its turn on beta's own token. Its request carries the whole
 *     conversation, alpha's reasoning item with its sealed `encrypted_content` among it; the `previous_response_id`
 *     it names is its own connection's warm-up, not alpha's. Nothing on the client refuses another account's sealed
 *     reasoning; whether OpenAI's service takes it is the service's to say, and a refusal hands the conversation
 *     over with its history (`transcript-rejected`).
 *   - While alpha's process has the thread loaded, beta's resume is refused: "thread … already has an active writer"
 *     (Codex's one writer per thread, a file lock in `thread-writer-locks`). `thread/unsubscribe` alone leaves it
 *     loaded for Codex's default minute; launched with `thread_unload_delay_secs=0`, as Mako launches it, the thread
 *     unloads at once, `thread/closed` comes, and beta resumes. Before the writer locks were shared, an account
 *     whose home was new kept its own lock folder, and both accounts wrote one rollout at once.
 *   - With the databases shared, an account keeps nothing of Codex's own but its sign-in, config and scratch.
 *
 *   refresh   Three processes on one account, its token inside the refresh window, each starting a turn at once:
 *             three refreshes, each with the newest refresh token (1, 2, 3), never one sent twice. Codex
 *             serializes refreshes across processes on one home.
 */

const executable = process.env.CODEX_EXECUTABLE
if (!executable) throw new Error("Set CODEX_EXECUTABLE to the Codex build to prove (Mako's pinned copy)")
const args = process.argv.slice(2)
const homes = args.filter((arg) => arg === "fresh" || arg === "used")
const holds = args.filter((arg) => arg === "held" || arg === "released")

const jwt = (claims: JsonObject) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`
/** A ChatGPT sign-in of its own account, as `codex login` writes it to a file store. */
function chatGptAuth(account: string, email: string): string {
  const auth = { chatgpt_account_id: account, chatgpt_plan_type: "pro", chatgpt_user_id: `user-${account}` }
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600
  return JSON.stringify({
    OPENAI_API_KEY: null,
    tokens: {
      id_token: jwt({ email, "https://api.openai.com/auth": auth, exp }),
      access_token: jwt({ "https://api.openai.com/auth": auth, "https://api.openai.com/profile": { email }, exp }),
      refresh_token: `refresh-${account}`,
      account_id: account,
    },
    last_refresh: new Date().toISOString(),
  })
}

const Thread = z.object({ thread: z.object({ id: z.string(), path: z.string().nullish() }).loose() }).loose()
// SAFETY: capture and the launch environment start no discovery process; nothing here reads this.
const NoDiscovery = {} as DiscoveryProcesses

interface AppServer {
  child: ChildProcessWithoutNullStreams
  peer: ReturnType<typeof rpcPeer>
  /** Every notification's method, in order. */
  heard: string[]
  /** Resolves at the next `turn/completed`, with its turn's status and error words if it failed. */
  turnEnd(): Promise<{ status: string; error?: string }>
  closed(threadId: string, ms: number): Promise<boolean>
}

const TurnCompleted = z.object({ turn: z.object({ status: z.string(), error: z.object({ message: z.string() }).loose().nullish() }).loose() }).loose()
const ThreadClosed = z.object({ threadId: z.string() }).loose()
const RequestInput = z.object({ input: z.array(z.object({ type: z.string().optional(), role: z.string().optional() }).loose()) }).loose()
const Listening = z.object({ port: z.number() })
const StoredAuth = z.object({ tokens: z.object({ refresh_token: z.string().optional() }).loose().optional() }).loose()
/** The made-up access token's own count, which says which refresh it came from. */
const Issued = z.object({ n: z.number().optional() }).loose()

/** `app-server` as Mako launches it (`CODEX_APP_SERVER_ARGS`), or bare, as builds before Mako set the unload delay did. */
const LAUNCH = process.env.BARE === "1" ? ["app-server"] : ["app-server", "-c", "thread_unload_delay_secs=0"]

async function appServer(env: NodeJS.ProcessEnv, cwd: string): Promise<AppServer> {
  const child = spawn(executable!, LAUNCH, { cwd, env, stdio: ["pipe", "pipe", "pipe"] })
  const heard: string[] = []
  const ends: ((end: { status: string; error?: string }) => void)[] = []
  const closes = new Map<string, () => void>()
  const peer = rpcPeer(child, {
    jsonrpc: false,
    timeoutMs: 60_000,
    refusal: "the proof answers nothing",
    received(message) {
      heard.push(message.method!)
      if (message.method === "turn/completed") {
        const turn = TurnCompleted.safeParse(message.params).data?.turn
        ends.shift()?.({ status: turn?.status ?? "unknown", ...(turn?.error?.message && { error: turn.error.message }) })
      }
      if (message.method === "thread/closed") {
        const id = ThreadClosed.safeParse(message.params).data?.threadId
        if (id) closes.get(id)?.()
      }
    },
    answer: (message) => (message.method?.endsWith("requestApproval") ? { decision: "accept" } : undefined),
  })
  await peer.call("initialize", { clientInfo: { name: "mako-account-switch-proof", version: "0" }, capabilities: CODEX_CLIENT_CAPABILITIES })
  peer.notify("initialized")
  return {
    child, peer, heard,
    turnEnd: () => new Promise((resolve) => ends.push(resolve)),
    closed: (threadId, ms) => new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms)
      closes.set(threadId, () => { clearTimeout(timer); resolve(true) })
    }),
  }
}

async function turn(server: AppServer, threadId: string, text: string): Promise<{ status: string; error?: string }> {
  const ended = server.turnEnd()
  await server.peer.call("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }] })
  return ended
}

const SEALED = "SEALED-FOR-ALPHA-7f3a"

interface Finding {
  home: string
  hold: string
  stateShared: string
  resumed: string
  betaTurn?: string
  betaBearer?: string
  carriesSealed?: boolean
  namesPreviousResponse?: boolean
  /** What beta's first request carried of the conversation: its input items' types, in order. */
  betaInput?: string[]
  /** Entries alpha's Codex home keeps as its own rather than linked to `~/.codex`. */
  alphaOwn?: string[]
  transport?: string
  alphaAfter?: string
}

async function prove(home: "fresh" | "used", hold: "held" | "released"): Promise<Finding> {
  return sandboxed("mako-codex-switch", "codex", async (sandbox) => {
    const finding: Finding = { home, hold, stateShared: "", resumed: "" }
    const steps: ScriptedReply[] = [
      { reasoning: "Alpha thinks it over.", sealed: SEALED, text: "Alpha's answer." },
      { reasoning: "Beta goes on.", text: "Beta's answer." },
    ]
    let step = 0
    const raw: string[] = []
    const model = await scriptedModel({ reply: () => steps[step++], aside: "Notes", received: (text) => raw.push(text) })
    const before = process.env.HOME
    // Mako reads the person's Codex home through `homedir()`, which is the scratch home for this run.
    process.env.HOME = sandbox.home
    const servers: AppServer[] = []
    try {
      const real = join(sandbox.home, ".codex")
      await mkdir(real, { recursive: true })
      await writeFile(join(real, "config.toml"), `chatgpt_base_url = "${model.url}/backend-api"\nopenai_base_url = "${model.url}/v1"\ncli_auth_credentials_store = "file"\n\n[features]\nplugins = false\n`)
      const base: NodeJS.ProcessEnv = { ...sandbox.env, CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${model.url}/oauth/token` }
      if (home === "used") {
        // The person's own Codex has run here before: its state database is in `~/.codex`.
        await writeFile(join(real, "auth.json"), chatGptAuth("acct-default", "default@example.invalid"), { mode: 0o600 })
        const own = await appServer({ ...base, CODEX_HOME: real }, sandbox.project)
        await own.peer.call("thread/start", { cwd: sandbox.project, model: "gpt-5.5", config: codexInteractiveConfig() })
        own.peer.close()
        await stop(own.child)
      }
      const root = new AccountRoot(join(sandbox.root, "mako"))
      const accounts = codexAccountCapability(root, NoDiscovery)
      for (const [name, account] of [["alpha", "acct-alpha"], ["beta", "acct-beta"]] as const) {
        await writeFile(join(real, "auth.json"), chatGptAuth(account, `${name}@example.invalid`), { mode: 0o600 })
        await accounts.captureAccount!(name)
      }
      await rm(join(real, "auth.json"))
      const envA = await accounts.accountEnv("alpha", base)
      const alpha = await appServer(envA, sandbox.project)
      servers.push(alpha)
      const started = Thread.parse(await alpha.peer.call("thread/start", { cwd: sandbox.project, model: "gpt-5.5", config: codexInteractiveConfig() }))
      const threadId = started.thread.id
      const first = await turn(alpha, threadId, "Start on alpha.")
      assert.equal(first.status, "completed", `alpha's turn: ${first.error ?? first.status}`)
      const alphaBearer = model.bearers.at(-1)
      const stateDb = join(envA.CODEX_HOME!, "state_5.sqlite")
      finding.stateShared = !existsSync(stateDb) ? "alpha has no state_5.sqlite" : lstatSync(stateDb).isSymbolicLink() ? "linked to ~/.codex" : "alpha's own (not shared)"
      if (hold === "released") {
        const closed = alpha.closed(threadId, 10_000)
        await alpha.peer.call("thread/unsubscribe", { threadId })
        finding.alphaAfter = (await closed) ? "thread/closed heard after unsubscribe" : "no thread/closed within 10 s"
      }
      const rawBefore = raw.length
      // The switch: beta's app-server, launched as Mako launches an account (`accountEnv`), resumes the thread.
      const envB = await accounts.accountEnv("beta", base)
      const beta = await appServer(envB, sandbox.project)
      servers.push(beta)
      try {
        await beta.peer.call("thread/resume", { threadId, cwd: sandbox.project })
        finding.resumed = "resumed"
      } catch (error) {
        finding.resumed = `refused: ${error instanceof Error ? error.message : String(error)}`
        return finding
      }
      const second = await turn(beta, threadId, "Go on as beta.")
      finding.betaTurn = second.status + (second.error ? `: ${second.error}` : "")
      // Beta's own request for its turn: the last that carried the conversation's tools.
      const sent = raw.slice(rawBefore).filter((text) => text.includes("\"tools\"")).at(-1) ?? ""
      const input = RequestInput.safeParse(JSON.parse(sent || "{}")).data?.input
      finding.betaInput = input?.map((item) => item.role ? `${item.type ?? "message"}:${item.role}` : item.type ?? "?")
      const bearer = model.bearers.at(-1)
      finding.betaBearer = bearer === alphaBearer ? "alpha's token" : bearer && /acct-beta/.test(Buffer.from(bearer.split(".")[1] ?? "", "base64url").toString()) ? "beta's token" : "another token"
      finding.carriesSealed = sent.includes(SEALED)
      finding.namesPreviousResponse = /"previous_response_id"\s*:\s*"resp_/.test(sent)
      finding.transport = model.requests.filter((request) => request.conversation).at(-1)?.path
      if (hold === "held") {
        // Alpha still holds the thread: one more turn there shows whether it's still its to run.
        const again = await turn(alpha, threadId, "Alpha again.").catch((error: Error) => ({ status: "refused", error: error.message }))
        finding.alphaAfter = again.status + (again.error ? `: ${again.error}` : "")
      }
      finding.alphaOwn = (await readdir(envA.CODEX_HOME!, { withFileTypes: true })).filter((entry) => !entry.isSymbolicLink()).map((entry) => entry.name).sort()
      const rollout = started.thread.path ? await readFile(started.thread.path, "utf8").catch(() => "") : ""
      if (rollout) finding.stateShared += `; one rollout holds both turns: ${rollout.includes("Alpha's answer.") && rollout.includes("Beta's answer.")}`
      return finding
    } finally {
      for (const server of servers) {
        server.peer.close()
        await stop(server.child)
      }
      await model.close()
      process.env.HOME = before
    }
  })
}

/**
 * Two of Mako's Codex processes on one account at once, its access token inside Codex's refresh window, each starting a
 * turn at the same moment: how many refreshes reach the token endpoint with the same single-use refresh token, what
 * the one that lost hears, and what the account's `auth.json` holds after. The endpoint rotates as the provider does:
 * a refresh token used once more is refused (`refresh_token_reused`).
 */
async function proveRefresh(processes: number): Promise<JsonObject> {
  return sandboxed("mako-codex-refresh", "codex", async (sandbox) => {
    const model = await scriptedModel({ reply: () => ({ text: "Done." }), aside: "Notes" })
    const used = new Set<string>()
    const refreshes: { token: string; outcome: string }[] = []
    let issued = 1
    const tokens = createServer((request, response) => {
      let body = ""
      request.on("data", (chunk: Buffer) => (body += chunk))
      request.on("end", () => void (async () => {
        const token = /"refresh_token"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? new URLSearchParams(body).get("refresh_token") ?? ""
        // The provider takes its time, as a real token exchange does: wide enough for a second process to ask too.
        await new Promise((resolve) => setTimeout(resolve, 400))
        if (used.has(token)) {
          refreshes.push({ token, outcome: "refused: reused" })
          response.writeHead(401, { "content-type": "application/json" })
          return void response.end(JSON.stringify({ error: { code: "refresh_token_reused", message: "Your refresh token has already been used to generate a new access token." } }))
        }
        used.add(token)
        refreshes.push({ token, outcome: "refreshed" })
        issued++
        const exp = Math.floor(Date.now() / 1000) + 3600
        const auth = { chatgpt_account_id: "acct-alpha", chatgpt_plan_type: "pro" }
        response.writeHead(200, { "content-type": "application/json" })
        response.end(JSON.stringify({ id_token: jwt({ email: "alpha@example.invalid", "https://api.openai.com/auth": auth, exp }), access_token: jwt({ "https://api.openai.com/auth": auth, exp, n: issued }), refresh_token: `refresh-alpha-${issued}` }))
      })())
    })
    await new Promise<void>((resolve) => tokens.listen(0, "127.0.0.1", resolve))
    const port = Listening.parse(tokens.address()).port
    const before = process.env.HOME
    process.env.HOME = sandbox.home
    const servers: AppServer[] = []
    try {
      const real = join(sandbox.home, ".codex")
      await mkdir(real, { recursive: true })
      await writeFile(join(real, "config.toml"), `chatgpt_base_url = "${model.url}/backend-api"\ncli_auth_credentials_store = "file"\n\n[features]\nplugins = false\n`)
      // Its access token lapses in two minutes: inside Codex's five-minute window, so the next request refreshes first.
      const exp = Math.floor(Date.now() / 1000) + 120
      const auth = { chatgpt_account_id: "acct-alpha", chatgpt_plan_type: "pro" }
      await writeFile(join(real, "auth.json"), JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: jwt({ email: "alpha@example.invalid", "https://api.openai.com/auth": auth, exp }), access_token: jwt({ "https://api.openai.com/auth": auth, exp, n: 1 }), refresh_token: "refresh-alpha-1", account_id: "acct-alpha" }, last_refresh: new Date().toISOString() }), { mode: 0o600 })
      const accounts = codexAccountCapability(new AccountRoot(join(sandbox.root, "mako")), NoDiscovery)
      await accounts.captureAccount!("alpha")
      await rm(join(real, "auth.json"))
      const env = await accounts.accountEnv("alpha", { ...sandbox.env, CODEX_REFRESH_TOKEN_URL_OVERRIDE: `http://127.0.0.1:${port}/oauth/token` })
      for (let index = 0; index < processes; index++) servers.push(await appServer(env, sandbox.project))
      const threads = await Promise.all(servers.map(async (server) => Thread.parse(await server.peer.call("thread/start", { cwd: sandbox.project, model: "gpt-5.5", config: codexInteractiveConfig() })).thread.id))
      const turns = await Promise.all(servers.map((server, index) => turn(server, threads[index]!, `Turn ${index + 1}.`)))
      const stored = StoredAuth.parse(JSON.parse(await readFile(join(env.CODEX_HOME!, "auth.json"), "utf8")))
      // A later turn in each, past the refresh: whether the one that lost still runs.
      const after = await Promise.all(servers.map((server, index) => turn(server, threads[index]!, "Again.")))
      return {
        processes,
        refreshes,
        sameTokenSentTwice: refreshes.filter((refresh) => refresh.token === "refresh-alpha-1").length > 1,
        turns: turns.map((end) => end.status + (end.error ? `: ${end.error}` : "")),
        storedRefreshToken: stored.tokens?.refresh_token ?? null,
        laterTurns: after.map((end) => end.status + (end.error ? `: ${end.error}` : "")),
        bearers: [...new Set(model.bearers.map((bearer) => Issued.safeParse(JSON.parse(Buffer.from(bearer.split(".")[1] ?? "", "base64url").toString() || "{}")).data?.n ?? null))],
      }
    } finally {
      for (const server of servers) {
        server.peer.close()
        await stop(server.child)
      }
      await model.close()
      await new Promise<void>((resolve) => tokens.close(() => resolve()))
      process.env.HOME = before
    }
  })
}

if (args.includes("refresh")) {
  console.log(JSON.stringify(await proveRefresh(Number(process.env.PROCESSES ?? 3)), null, 2))
  process.exit(0)
}

const results: Finding[] = []
const Home = z.enum(["fresh", "used"])
const Hold = z.enum(["held", "released"])
for (const home of homes.length ? homes.map((home) => Home.parse(home)) : Home.options)
  for (const hold of holds.length ? holds.map((hold) => Hold.parse(hold)) : Hold.options)
    results.push(await prove(home, hold))
for (const result of results) console.log(JSON.stringify(result, null, 2))
