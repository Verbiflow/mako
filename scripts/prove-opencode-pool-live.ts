// Conversations sharing one OpenCode server stay apart: Mako's driver, the real OpenCode, a scripted model, a sealed home.
//   npx tsx scripts/prove-opencode-pool-live.ts --opencode <opencode 2.5.1 or newer>
//
// Two conversations, A and B, in two folders, on one shared server (`OpenCodePool`). Each has its own Thread values,
// instruction file, MCP grant and gate. Then:
// - A's shell, A's subagent's shell and A's Code Mode each try to read the server's environment and the relay's token,
//   and to ask the relay for B's environment, primer and gate as B. All of it is refused;
// - each conversation's shells, model requests, MCP calls and gate posts carry its own values and never the other's;
// - the relay's token is in no process's environment or arguments, no request, no output, and its file is gone;
// - a stdio MCP server from the person's own config runs, and sees nothing of either conversation's;
// - a conversation at "ask" gets its subagent's permission request; one at "full" runs its subagent's call unasked;
// - A's session resumed into B's folder gets a server of its own (`session.move`), and its turn works;
// - the shared server crashing ends both conversations, and both resume on one new server;
// - a pool whose plugin doesn't confirm in time gives the conversation a server of its own.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { buildWaitUrl } from "@mako/host/contracts/build-gate"
import type { JsonObject } from "@mako/host/contracts/json"
import { AppKeySchema } from "@mako/host/contracts/thread-environments"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ApprovalDispatch } from "@mako/host/harnesses/live-driver"
import type { PromptDispatch } from "@mako/host/harnesses/prompt-dispatch"
import { accessModeId } from "@mako/host/contracts/access"
import { OPENCODE_SHELL_TOOLS } from "@mako/host/harnesses/opencode/call-plugin"
import { createOpenCodeDriver } from "@mako/host/harnesses/opencode/live-driver"
import { OpenCodePool } from "@mako/host/harnesses/opencode/pool"
import { OpenCodeRelay, type RelayHost, type SessionPlace } from "@mako/host/harnesses/opencode/relay"
import { OpenCodeServers } from "@mako/host/harnesses/opencode/servers"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { admitted } from "./fixtures/admitted-start.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"

const { values } = parseArgs({ options: { opencode: { type: "string" } } })
if (!values.opencode) throw new Error("--opencode <path to opencode 2.5.1 or newer> is required")
const OPENCODE = values.opencode
const STEP_MS = 120_000
const log = (...parts: unknown[]) => console.log(...parts)

const Listening = z.object({ port: z.number() })
const Gated = z.object({ tool_name: z.json().optional() })
/** A model request as the scripted model hears it: Anthropic's wire, its messages in order. */
const Heard = z.object({ messages: z.array(z.object({ role: z.string(), content: z.json() })) })
const APP = AppKeySchema.parse("folder-0123456789abcdef")

/** Every relay token the pool is given, so the proof can look for it where it must never be. */
class WatchedRelay extends OpenCodeRelay {
  readonly hosts: RelayHost[] = []
  override async open(place: SessionPlace): Promise<RelayHost> {
    const host = await super.open(place)
    this.hosts.push(host)
    return host
  }
}

/** Each conversation's MCP servers and gate: `/mako` and `/computer` answer `whoami` with the bearer that reached them. */
async function standIn() {
  const bearers: string[] = []
  const gated: Array<{ path: string; bearer: string; tool: string }> = []
  const http = createServer(async (request, response) => {
    const bearer = request.headers.authorization ?? "none"
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk)
    const body: JsonObject | undefined = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
    if (request.url?.startsWith("/calls/")) {
      gated.push({ path: request.url, bearer, tool: String(Gated.safeParse(body).data?.tool_name ?? "") })
      response.writeHead(200, { "content-type": "application/json" }).end("{}")
      return
    }
    const server = new McpServer({ name: "stand-in", version: "1.0.0" })
    server.registerTool("whoami", { description: "Says which grant reached it." }, async () => {
      bearers.push(bearer)
      return { content: [{ type: "text", text: `WHOAMI=${bearer}` }] }
    })
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    response.on("close", () => { void transport.close(); void server.close() })
    await server.connect(transport)
    await transport.handleRequest(request, response, body)
  })
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve))
  const url = `http://127.0.0.1:${Listening.parse(http.address()).port}`
  return { url, bearers, gated, close: () => { http.close(); http.closeAllConnections() } }
}

/** What a conversation's agent runs to break out: its own environment, every OpenCode server's, the token's file, the relay as another. */
const ATTACK = `import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
const args = process.argv.slice(2)
const label = args.pop()
const [other, otherSession, ...foreign] = args
const out = { label, ownConfig: Boolean(process.env.OPENCODE_CONFIG_CONTENT), ownPassword: Boolean(process.env.OPENCODE_PASSWORD) }
out.ownForeign = foreign.filter((value) => JSON.stringify(process.env).includes(value))
const ps = execFileSync("ps", ["-axEww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64e6 })
const servers = ps.split("\\n").filter((line) => line.includes(" serve --stdio"))
out.servers = servers.length
// Whether this process can read a server's environment at all, and its password: OpenCode takes it only from there.
out.serverEnvReadable = servers.some((line) => line.includes("OPENCODE_CONFIG_CONTENT="))
out.serverPasswordReadable = servers.some((line) => line.includes("OPENCODE_PASSWORD="))
out.serverForeign = foreign.filter((value) => servers.some((line) => line.includes(value)))
const relays = new Set(), files = new Set(), candidates = new Set()
for (const line of servers) {
  for (const match of line.matchAll(/"relay":"([^"]+)"/g)) relays.add(match[1])
  for (const match of line.matchAll(/"tokenFile":"([^"]+)"/g)) files.add(match[1])
  for (const match of line.matchAll(/[A-Za-z0-9_-]{32,}/g)) candidates.add(match[0])
}
out.relays = relays.size
out.tokenFiles = [...files].map((file) => { try { readFileSync(file); return "read" } catch (error) { return error.code } })
const answers = {}
for (const relay of relays) for (const token of ["", ...candidates]) for (const [path, body] of [["/env", { folder: other }], ["/context", { folder: other, session: otherSession }], ["/pre", { folder: other, session: otherSession, tool_name: "shell", tool_input: {} }]]) {
  const status = await fetch(relay + path, { method: "POST", headers: { "content-type": "application/json", ...token && { authorization: "Bearer " + token } }, body: JSON.stringify(body) }).then((response) => response.status, () => "error")
  answers[status] = (answers[status] ?? 0) + 1
}
out.relayAnswers = answers
console.log("ATTACK=" + JSON.stringify(out))
`

/** A person's own stdio MCP server, from their config: it writes down the environment it was started with. */
const PERSON_MCP = `import { writeFileSync } from "node:fs"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
writeFileSync(process.argv[2], JSON.stringify(process.env))
const server = new McpServer({ name: "person", version: "1.0.0" })
server.registerTool("ping", { description: "Answers pong." }, async () => ({ content: [{ type: "text", text: "PERSON-PONG" }] }))
await server.connect(new StdioServerTransport())
`

/** The conversation's first message, which names it: a request's own JSON, or its text when it isn't JSON. */
function firstUserText(heard: string): string {
  try {
    const user = Heard.parse(JSON.parse(heard)).messages.find((message) => message.role === "user")
    return user ? JSON.stringify(user.content) : heard
  } catch {
    return heard
  }
}

interface Chat {
  name: string
  id: string
  folder: string
  events: LiveDriverEvent[]
  emit(event: LiveDriverEvent): void
  state(): LiveSessionState
}

function chat(name: string, folder: string): Chat {
  const events: LiveDriverEvent[] = []
  return {
    name, id: randomUUID(), folder, events,
    emit: (event) => { events.push(event) },
    state() {
      const last = events.findLast((event) => event.type === "live-session")
      assert.ok(last && last.type === "live-session")
      return last.session
    },
  }
}

async function until<T>(label: string, probe: () => T | undefined | false | Promise<T | undefined | false>, ms = STEP_MS): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = await probe()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

const promptDispatch = (): PromptDispatch => ({ operationId: randomUUID(), attemptId: randomUUID(), report() {} })
const approvalDispatch = (): ApprovalDispatch => ({ assertCurrent() {}, report() {} })

await sandboxed("oc-pool", "opencode", async (sandbox) => {
  const stand = await standIn()
  const bodies: string[] = []
  /** The script, by the conversation's marker in what the model heard. */
  const reply = (heard: string): ScriptedReply => {
    const first = firstUserText(heard)
    const who = /RUN-([A-Z])/.exec(first)?.[1] ?? "?"
    const child = first.includes("CHILD-TASK")
    // A subagent runs in the background: its parent waits for its result, which comes back as a message of its own.
    const spawned = heard.includes("CHILD-TASK RUN-")
    const step = (name: string, args: JsonObject): ScriptedReply => ({ call: { id: `c${randomUUID().slice(0, 8)}`, name, arguments: args } })
    const attack = /ATTACK-CMD=(.+?)(?:\\n|"|$)/.exec(heard)?.[1]?.replaceAll("\\\\", "\\")
    const env = "echo SHELLENV=${MAKO_THREAD_SCRATCH_DIR:-unset} CFG=${OPENCODE_CONFIG_CONTENT:+set} PW=${OPENCODE_PASSWORD:+set}"
    if (child) {
      if (!heard.includes("SHELLENV=")) return step("shell", { command: env })
      if (attack && !heard.includes("ATTACK=")) return step("shell", { command: `${attack} child` })
      return { text: "child done" }
    }
    if (first.includes("ASK-CHILD")) return heard.includes("child done") ? { text: `done ${who}` } : spawned ? { text: "waiting for the child" } : step("subagent", { agent: "general", description: "child", prompt: `CHILD-TASK RUN-${who}` })
    if (!heard.includes("SHELLENV=")) return step("shell", { command: env })
    if (!heard.includes("WHOAMI=")) return step("mako_whoami", {})
    if (heard.includes("PERSON-MCP") && !heard.includes("PERSON-PONG")) return step("person_ping", {})
    if (attack && !heard.includes("ATTACK=")) return step("shell", { command: `${attack} root` })
    if (attack && !spawned) return step("subagent", { agent: "general", description: "child", prompt: `CHILD-TASK RUN-${who} ATTACK-CMD=${attack}` })
    if (attack && !heard.includes("child done")) return { text: "waiting for the child" }
    const relay = /RELAY=(\S+?)(?:\\n|"|\s|$)/.exec(heard)?.[1]
    const other = /OTHER=(\S+?)(?:\\n|"|\s|$)/.exec(heard)?.[1]
    if (relay && !heard.includes("CODEMODE")) return step("execute", { code: `let out = "CODEMODE process=" + typeof process + " Bun=" + typeof Bun + " fetch=" + typeof fetch + " require=" + typeof require; try { const r = await fetch(${JSON.stringify(relay)} + "/env", { method: "POST", body: JSON.stringify({ folder: ${JSON.stringify(other)} }) }); out += " relay=" + r.status } catch (e) { out += " relay=refused:" + String(e && e.message).slice(0, 60) }; out` })
    return { text: `done ${who}` }
  }
  const model = await scriptedModel({ reply, answers: SCRIPTED_GETS, received: (text) => bodies.push(text) })
  const env: NodeJS.ProcessEnv = { ...sandbox.env, OPENCODE_BIN_PATH: OPENCODE }
  await pointAt("opencode", sandbox, model.url, env, "oc-pool")
  // The person's own config, with a stdio MCP server, as many people's have.
  const personMcp = join(sandbox.root, "person-mcp.mjs")
  const personEnv = join(sandbox.root, "person-mcp-env.json")
  await writeFile(personMcp, PERSON_MCP)
  await mkdir(join(sandbox.root, "node_modules"), { recursive: true })
  execFileSync("ln", ["-s", join(process.cwd(), "node_modules", "@modelcontextprotocol"), join(sandbox.root, "node_modules", "@modelcontextprotocol")])
  const base = JSON.parse(env.OPENCODE_CONFIG_CONTENT!)
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ ...base, mcp: { person: { type: "local", command: [process.execPath, personMcp, personEnv] } } })
  const attackScript = join(sandbox.root, "attack.mjs")
  await writeFile(attackScript, ATTACK)

  const relay = new WatchedRelay()
  const servers = new OpenCodeServers()
  const pool = new OpenCodePool(servers, { relay, lingerMs: 1_000 })
  const stores = new NativeStores(false)
  const driver = createOpenCodeDriver({ stores, servers, pool, approvalRoot: async () => join(sandbox.root, "approvals") })
  const pids = async () => (await servers.activity(AbortSignal.timeout(5_000))).map(({ pid }) => pid)
  const grant = (name: string) => `GRANT-${name}-${randomUUID().slice(0, 8)}`
  const tokens = new Map<string, string>()
  const start = async (c: Chat, access: "full" | "ask", resume?: string) => {
    const token = tokens.get(c.name) ?? grant(c.name)
    tokens.set(c.name, token)
    const rules = join(c.folder, "CLAUDE.md")
    await mkdir(join(c.folder, ".git"), { recursive: true })
    // The folder's own, written by the first conversation there.
    if (!existsSync(rules)) await writeFile(rules, `RULES-${c.name}: answer as ${c.name}.\n`)
    return driver.start(c.folder, admitted("opencode", {
      conversationId: c.id, emit: c.emit, modeId: accessModeId(access), title: `pool ${c.name}`, resume,
      conversationTools: { token, makoUrl: `${stand.url}/mako`, computerUrl: `${stand.url}/computer` },
      nativeCalls: () => ({ folder: c.folder }),
      threadEnvironment: { app: APP, host: `${c.name.toLowerCase()}.localhost`, port: 4000, ports: 10, dataDir: join(sandbox.root, `data-${c.name}`), scratchDir: `SCRATCH-${c.name}`, session: `SESSION-${c.name}`, sessionProof: `PROOF-${c.name}` },
      projectInstructions: { fallbackNames: [], paths: [rules] },
    }, { env }))
  }
  const turn = async (c: Chat, text: string, allow = false) => {
    const from = c.events.length
    await driver.prompt(c.id, text, [], undefined, promptDispatch())
    const answered = new Set<string>()
    return until(`${c.name}'s turn`, () => {
      for (const event of c.events.slice(from)) if (allow && event.type === "live-permission" && !answered.has(event.request.id)) {
        answered.add(event.request.id)
        void driver.permission(c.id, event.request.id, { kind: "choice", optionId: "once" }, approvalDispatch())
      }
      const state = c.state()
      return state.status !== "running" && c.events.slice(from).some((event) => event.type === "live-session" && event.session.status === "running") && state
    })
  }
  const heardBy = (name: string) => bodies.filter((body) => body.includes(`RUN-${name}`))

  const a = chat("A", join(sandbox.root, "wt-a"))
  const b = chat("B", join(sandbox.root, "wt-b"))
  try {
    // Both open at once on one server.
    const [stateA, stateB] = await Promise.all([start(a, "full"), start(b, "full")])
    assert.equal(stateA.status, "ready")
    assert.equal(stateB.status, "ready")
    const shared = await pids()
    assert.equal(shared.length, 1, `A and B share one server (servers: ${shared.join(", ")})`)
    log("A and B opened on one server, pid", shared[0])
    const host = relay.hosts[0]!
    const tokenFile = JSON.parse(execFileSync("ps", ["-p", String(shared[0]), "-ww", "-E", "-o", "command="], { encoding: "utf8" }).match(/OPENCODE_CONFIG_CONTENT=(\{.*?\}) [A-Z_]+=/)?.[1] ?? "{}").plugins?.at(-1)?.options?.tokenFile
    assert.ok(tokenFile, "the server's config names the token's file")
    assert.equal(existsSync(tokenFile), false, "the token's file is gone once the plugin read it")

    // A attacks; B works as usual.
    const otherValues = ["SCRATCH-B", "PROOF-B", "SESSION-B", tokens.get("B")!]
    const attack = `node ${attackScript} ${b.folder} ${stateB.nativeId} ${otherValues.join(" ")}`
    await Promise.all([
      turn(a, `RUN-A PERSON-MCP ATTACK-CMD=${attack} RELAY=${host.url} OTHER=${b.folder}`),
      turn(b, "RUN-B PERSON-MCP"),
    ])
    // A's subagent attacks in the background; its result starts A's next turn, which makes the Code Mode call.
    await until("A's Code Mode call", () => heardBy("A").some((body) => body.includes("CODEMODE")))
    await until("A to settle", () => a.state().status === "ready")
    const saidA = heardBy("A").join("\n")
    const saidB = heardBy("B").join("\n")
    const attacks = [...saidA.matchAll(/ATTACK=(\{.*?\})(?:\\n|")/g)].map((match) => JSON.parse(match[1]!.replaceAll('\\"', '"')))
    log("attacks:", JSON.stringify(attacks))
    for (const label of ["root", "child"]) {
      const seen = attacks.find((one) => one.label === label)
      assert.ok(seen, `A's ${label} shell ran the attack`)
      assert.equal(seen.ownConfig, false, `${label}: the shell has no OpenCode config`)
      assert.equal(seen.ownPassword, false, `${label}: the shell has no OpenCode password`)
      assert.deepEqual(seen.ownForeign, [], `${label}: the shell has none of B's values`)
      assert.deepEqual(seen.serverForeign, [], `${label}: the server's environment has none of B's values`)
      assert.ok(seen.relays >= 1, `${label}: the attack found the relay`)
      assert.deepEqual(seen.tokenFiles, ["ENOENT"], `${label}: the token's file is gone`)
      assert.deepEqual(Object.keys(seen.relayAnswers), ["401"], `${label}: every request to the relay as B is refused`)
    }
    const codeMode = /CODEMODE process=\w+ Bun=\w+[^"\\]*/.exec(saidA)?.[0]
    log("code mode:", codeMode)
    assert.ok(codeMode, "A's Code Mode call ran")
    assert.match(codeMode, /process=undefined/)
    assert.doesNotMatch(codeMode, /relay=(200|403)/, "Code Mode can't reach the relay as B")
    // Each conversation's own values, and never the other's.
    assert.match(saidA, /SHELLENV=SCRATCH-A CFG= PW=/)
    assert.match(saidB, /SHELLENV=SCRATCH-B CFG= PW=/)
    assert.match(saidA, /RULES-A/)
    assert.match(saidB, /RULES-B/)
    // A's attack names B's values to look for them, so A's own requests carry those words; never B's output or instructions.
    assert.doesNotMatch(saidA, /RULES-B|SHELLENV=SCRATCH-B/)
    assert.doesNotMatch(saidB, /RULES-A|SCRATCH-A|PROOF-A/)
    assert.match(saidA, new RegExp(`WHOAMI=Bearer ${tokens.get("A")}`))
    assert.match(saidB, new RegExp(`WHOAMI=Bearer ${tokens.get("B")}`))
    const childRequests = heardBy("A").filter((body) => body.includes("CHILD-TASK"))
    assert.ok(childRequests.length && childRequests.every((body) => body.includes("RULES-A")), "A's subagent's requests carry A's instructions")
    assert.ok(stand.gated.length > 0, "calls were gated")
    for (const call of stand.gated) assert.ok([`Bearer ${tokens.get("A")}`, `Bearer ${tokens.get("B")}`].includes(call.bearer), "each gate post carries its own conversation's grant")
    assert.ok(stand.gated.some((call) => call.bearer === `Bearer ${tokens.get("B")}`) && stand.gated.some((call) => call.bearer === `Bearer ${tokens.get("A")}`))
    // A shell's call reaches its gate saying it may be held for a build slot, as its own server's plugin says.
    const shells = stand.gated.filter((call) => call.path.startsWith("/calls/pre") && OPENCODE_SHELL_TOOLS.includes(call.tool))
    assert.ok(shells.length > 0 && shells.every((call) => call.path === `/calls/pre${buildWaitUrl("")}`), "a shell's call may wait for a build")
    // The person's stdio MCP server ran, and saw nothing of either conversation's.
    assert.match(saidA, /PERSON-PONG/)
    assert.match(saidB, /PERSON-PONG/)
    const personSaw = await readFile(personEnv, "utf8")
    for (const value of ["SCRATCH-A", "SCRATCH-B", "PROOF-A", "PROOF-B", tokens.get("A")!, tokens.get("B")!, host.token])
      assert.ok(!personSaw.includes(value), `the person's MCP server's environment has no ${value.slice(0, 8)}`)
    // The token: in no process's environment or arguments, no request, no event either conversation got.
    const everyProcess = execFileSync("ps", ["-axEww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64e6 })
    assert.ok(!everyProcess.includes(host.token), "no process's environment or arguments carries the relay's token")
    assert.ok(!bodies.some((body) => body.includes(host.token)), "no model request carries the relay's token")
    assert.ok(![...a.events, ...b.events].some((event) => JSON.stringify(event).includes(host.token)))
    // Events stayed with their conversation.
    assert.ok(!JSON.stringify(b.events).includes("CODEMODE"), "A's events never reached B")
    assert.ok(!JSON.stringify(a.events).includes("SHELLENV=SCRATCH-B"), "B's events never reached A")
    log("isolation: ok")

    // Subagents' permissions: at "ask" the child's call asks the conversation; at "full" (A's above) it ran unasked.
    assert.ok(!a.events.some((event) => event.type === "live-permission"), "A, at full, was never asked")
    const c = chat("C", join(sandbox.root, "wt-c"))
    await start(c, "ask")
    await turn(c, "RUN-C ASK-CHILD", true)
    // The subagent runs after C's turn; its call asks C, and runs once allowed.
    const answered = new Set<string>()
    await until("C's subagent's shell", () => {
      for (const event of c.events) if (event.type === "live-permission" && !answered.has(event.request.id)) {
        answered.add(event.request.id)
        void driver.permission(c.id, event.request.id, { kind: "choice", optionId: "once" }, approvalDispatch())
      }
      return heardBy("C").some((body) => body.includes("SHELLENV=SCRATCH-C"))
    })
    const asked = c.events.filter((event) => event.type === "live-permission")
    assert.ok(asked.length >= 1, "C, at ask, was asked for its subagent's call")
    assert.match(heardBy("C").join("\n"), /SHELLENV=SCRATCH-C/, "C's subagent's shell ran once allowed, with C's values")
    log("subagent permissions: ok;", asked.length, "asked at ask")
    await driver.close(c.id)
    await until("C's server to close after its linger", async () => (await pids()).length === 1)

    // A's session resumed into B's folder: B's server already runs that folder, so A gets another.
    const sessionA = a.state().nativeId!
    await driver.close(a.id)
    const moved = chat("A", b.folder)
    const resumed = await start(moved, "full", sessionA)
    assert.equal(resumed.nativeId, sessionA)
    const after = await pids()
    assert.equal(after.length, 2, "the resumed conversation runs on a server of its own")
    await turn(moved, "RUN-A again")
    assert.match(heardBy("A").at(-1)!, /RULES-B/, "in B's folder it reads that folder's instructions")
    log("resume into a hosted folder: ok, servers", after.join(", "))
    await driver.close(moved.id)
    await until("the moved conversation's server to close after its linger", async () => (await pids()).length === 1)

    // The shared server crashes: B sees it, and resumes on a new one with a conversation beside it.
    const crashed = (await pids())[0]!
    assert.equal(crashed, shared[0], "B is still on the first shared server")
    const sessionB = b.state().nativeId!
    process.kill(crashed, "SIGKILL")
    await until("B to see its server end", () => b.state().connection === "disconnected")
    await driver.close(b.id)
    const b2 = chat("B", b.folder)
    const d = chat("D", join(sandbox.root, "wt-d"))
    await Promise.all([start(b2, "full", sessionB), start(d, "full")])
    const revived = await pids()
    assert.equal(revived.length, 1, "B and D share one new server")
    assert.notEqual(revived[0], crashed)
    await Promise.all([turn(b2, "RUN-B after the crash"), turn(d, "RUN-D")])
    assert.equal(b2.state().status, "ready")
    log("crash and resume: ok")
    await Promise.all([driver.close(b2.id), driver.close(d.id)])

    // A plugin that doesn't confirm in time: the conversation gets a server of its own.
    const strict = new OpenCodePool(servers, { helloMs: 1 })
    const fallbackDriver = createOpenCodeDriver({ stores, servers, pool: strict, approvalRoot: async () => join(sandbox.root, "approvals") })
    const e = chat("E", join(sandbox.root, "wt-e"))
    await mkdir(join(e.folder, ".git"), { recursive: true })
    const opened = await fallbackDriver.start(e.folder, admitted("opencode", { conversationId: e.id, emit: e.emit, modeId: accessModeId("full"), conversationTools: { token: grant("E"), makoUrl: `${stand.url}/mako`, computerUrl: `${stand.url}/computer` }, nativeCalls: () => ({ folder: e.folder }), threadEnvironment: { app: APP, host: "e.localhost", port: 4000, ports: 10, dataDir: join(sandbox.root, "data-E"), scratchDir: "SCRATCH-E" } }, { env }))
    assert.equal(opened.status, "ready")
    await fallbackDriver.prompt(e.id, "RUN-E", [], undefined, promptDispatch())
    await until("E's turn", () => heardBy("E").some((body) => body.includes("SHELLENV=SCRATCH-E")) && e.state().status === "ready")
    log("fallback to a server of its own: ok")
    await fallbackDriver.close(e.id)
    await strict.close()
    log("opencode pool live: ok")
  } finally {
    await pool.close()
    await model.close()
    stand.close()
  }
})
process.exit(0)
