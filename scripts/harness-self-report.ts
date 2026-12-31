import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { basename, dirname, join } from "node:path"
import { createInterface } from "node:readline"
import { setTimeout as sleep } from "node:timers/promises"
import { promisify } from "node:util"
import { parseArgs } from "node:util"
import { VOCABULARIES, type HarnessConcepts } from "@mako/sessions/harnesses"
import { z } from "zod"
import type { JsonObject } from "@mako/host/contracts/json"
import { resolveExecutable } from "@mako/host/base/executable"
import { resolveOpenCodeInstallation } from "@mako/host/harnesses/opencode/installation"
import { resolveCodexExecutable } from "@mako/host/harnesses/codex/executable"
import { devinExecutable } from "@mako/host/harnesses/devin/executable"
import { claudeSdkBinary, codexBinary, inspectedBinary } from "./harness-binaries.ts"
import { pointNowhere } from "./scripted-harness-env.ts"
import { sandboxed } from "./harness-sandbox.ts"

/**
 * Records what a harness says about itself, names only, as the fixtures its
 * vocabulary is checked against (`scripts/test-harness-vocabulary.ts`).
 *
 *   npm run harness:self-report -- <harness>
 *
 * Every harness: the installed build (binary, or the SDK's bundle) is searched
 * for each instruction file name and hook event its concepts declare, and the
 * version, the count and the names it lacks are written to
 * `fixtures/native-vocabulary/<harness>-concepts.json`. No session starts and
 * nothing is read from the person's own files.
 *
 * Claude also: a print run on the light model, stopped at its `system/init`,
 * which Claude sends before calling the model; keeps the version, built-in
 * tool names, agent names and protocol capabilities, never a prompt, a path,
 * a skill or a credential.
 *
 * Every harness also: its own listing of its skills, its MCP servers or
 * both, run with a throwaway home and project holding one
 * probe in each folder and file its concepts declare it reads. Cursor's comes
 * from the request context its SDK agent sends a stand-in service.
 */

const run = promisify(execFile)
const { positionals } = parseArgs({ allowPositionals: true })
const harness = positionals[0]
const vocabulary = VOCABULARIES.find((entry) => entry.harness === harness)
if (!vocabulary) throw new Error(`usage: npm run harness:self-report -- <${VOCABULARIES.map((entry) => entry.harness).join("|")}>`)
const fixtures = new URL("./fixtures/native-vocabulary/", import.meta.url)

interface Build {
  version: string
  /** The files searched: the executable, or every module of an SDK. */
  files: string[]
}

async function executableBuild(executable: string | null, versionArgs = ["--version"]): Promise<Build> {
  if (!executable) throw new Error(`${harness} is not installed`)
  const { stdout } = await run(executable, versionArgs, { timeout: 20_000 })
  const version = /\d+(?:\.\d+)+/.exec(stdout)?.[0]
  if (!version) throw new Error(`${harness} printed no version: ${stdout.slice(0, 80)}`)
  return { version, files: [await inspectedBinary(executable)] }
}

async function cursorSdk(): Promise<Build> {
  const root = new URL("../node_modules/@cursor/sdk/", import.meta.url)
  const { version } = z.object({ version: z.string() }).parse(JSON.parse(await readFile(new URL("package.json", root), "utf8")))
  const esm = new URL("dist/esm/", root).pathname
  const files = (await readdir(esm, { recursive: true })).filter((name) => name.endsWith(".js")).map((name) => join(esm, name))
  return { version, files }
}

const builds = new Map<string, () => Promise<Build>>([
  // The build the Agent SDK bundles, which Mako runs, not a terminal `claude` that may be another build or none.
  ["claude", () => executableBuild(claudeSdkBinary())],
  ["codex", async () => executableBuild(await codexBinary())],
  ["cursor", cursorSdk],
  // The OpenCode Mako runs (`OPENCODE_BIN_PATH`, else its candidates), which a PATH lookup can miss.
  ["opencode", async () => executableBuild((await resolveOpenCodeInstallation(process.env)).command)],
  ["antigravity", () => executableBuild(resolveExecutable("agy", process.env))],
  ["grok", () => executableBuild(resolveExecutable("grok", process.env))],
  ["devin", () => executableBuild(devinExecutable())],
])

/** The literals a build must contain: instruction file names, and hook events unless they're composed at run time. */
function probedLiterals(concepts: HarnessConcepts): string[] {
  const files = concepts.instructions.files.map((file) => basename(file))
  const events = "events" in concepts.hooks && !concepts.hooks.composed ? concepts.hooks.events : []
  return [...new Set([...files, ...events])]
}

async function missingLiterals(build: Build, literals: string[]): Promise<string[]> {
  const left = new Set(literals)
  for (const file of build.files) {
    const bytes = await readFile(file)
    for (const literal of left) if (bytes.includes(literal)) left.delete(literal)
    if (!left.size) break
  }
  return [...left]
}

interface Sandbox {
  home: string
  project: string
  /** The harness's environment, its home moved into the sandbox. */
  env: NodeJS.ProcessEnv
}

/**
 * A harness's own listing of what it loads, run in a sandbox holding one
 * probe in each place its concepts declare: a skill in each skill folder, a
 * server in each MCP file. Returns the listing's text, which names the probes
 * it found.
 */
type Listing = (executable: string, sandbox: Sandbox) => Promise<string>

/** How a harness's own configuration names one MCP server, for the probe files. */
type McpProbeFormat = "mcpServers" | "opencode"

interface Listings {
  executable: () => Promise<string | null>
  skills?: Listing
  mcpConfig?: Listing
  mcpFormat?: McpProbeFormat
}

/** A listing command's output. Probe servers fail health checks, which some listings report through their exit code. */
const cliListing = (args: string[]): Listing => (executable, { project, env }) =>
  new Promise((resolve, reject) => execFile(executable, args, { cwd: project, env, timeout: 30_000 }, (error, stdout) =>
    stdout || !error ? resolve(stdout) : reject(error)))

const AppServerReply = z.object({ id: z.number() }).loose()
type AppServerReply = z.infer<typeof AppServerReply>
interface AppServerParams {
  clientInfo?: { name: string; version: string }
  cwds?: string[]
  forceReload?: boolean
}

async function codexSkillList(executable: string, { project, env }: Sandbox): Promise<string> {
  const child = spawn(executable, [...pointNowhere("codex").args, "app-server"], { cwd: project, env, stdio: ["pipe", "pipe", "ignore"] })
  const replies = new Map<number, (reply: AppServerReply) => void>()
  const lines = createInterface({ input: child.stdout })
  lines.on("line", (line) => {
    try {
      const reply = AppServerReply.parse(JSON.parse(line))
      replies.get(reply.id)?.(reply)
    } catch {
      // Notifications and other harness output.
    }
  })
  let next = 0
  const call = (method: string, params: AppServerParams) => new Promise<AppServerReply>((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => reject(new Error(`codex app-server did not answer ${method}`)), 20_000)
    replies.set(id, (value) => { clearTimeout(timer); resolve(value) })
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
  })
  try {
    await call("initialize", { clientInfo: { name: "mako-self-report", version: "0" } })
    child.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`)
    const reply = z.object({ result: z.object({ data: z.array(z.object({ skills: z.array(z.object({ name: z.string() }).loose()) }).loose()) }) })
      .parse(await call("skills/list", { cwds: [project], forceReload: true }))
    return reply.result.data.flatMap((entry) => entry.skills.map((skill) => skill.name)).join("\n")
  } finally {
    lines.close()
    child.kill()
  }
}

const AcpReply = z.object({ id: z.number().optional(), method: z.string().optional(), params: z.object({ update: z.object({ availableCommands: z.array(z.object({ name: z.string() }).loose()) }).loose() }).loose().optional() }).loose()

/**
 * Grok names every skill and command it loaded in ACP's
 * `available_commands_update`, which a new session sends with no model call.
 * It reads a project's folders only once the project is trusted
 * (`$GROK_HOME/trusted_folders.toml`), so the throwaway project is; its
 * model URLs point at a closed port and its key is a placeholder.
 */
async function grokSkillListing(executable: string, { home, project, env }: Sandbox): Promise<string> {
  const grokHome = join(home, ".grok")
  await mkdir(grokHome, { recursive: true })
  await writeFile(join(grokHome, "trusted_folders.toml"), `[folders.${JSON.stringify(project)}]\ntrusted = true\n`)
  const closed = "http://127.0.0.1:9/v1"
  const child = spawn(executable, ["agent", "--no-leader", "stdio"], {
    cwd: project,
    env: { ...env, GROK_HOME: grokHome, XAI_API_KEY: "mako-self-report", GROK_XAI_API_BASE_URL: closed, GROK_CLI_CHAT_PROXY_BASE_URL: closed, GROK_MODELS_BASE_URL: closed },
    stdio: ["pipe", "pipe", "ignore"],
  })
  const names = new Set<string>()
  const replies = new Map<number, () => void>()
  const lines = createInterface({ input: child.stdout })
  lines.on("line", (line) => {
    try {
      const message = AcpReply.parse(JSON.parse(line))
      for (const command of message.params?.update.availableCommands ?? []) names.add(command.name)
      if (message.id !== undefined && !message.method) replies.get(message.id)?.()
    } catch {
      // Other notifications and harness output.
    }
  })
  let next = 0
  const call = (method: string, params: JsonObject) => new Promise<void>((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => reject(new Error(`grok did not answer ${method}`)), 20_000)
    replies.set(id, () => { clearTimeout(timer); resolve() })
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
  })
  try {
    await call("initialize", { protocolVersion: 1, clientCapabilities: {} })
    await call("session/new", { cwd: project, mcpServers: [] })
    // The list comes after the session, and again as each folder loads; it is whole once two reads agree.
    let previous = -1
    for (const deadline = Date.now() + 20_000; Date.now() < deadline && names.size !== previous; await sleep(2_000)) previous = names.size
    return [...names].join("\n")
  } finally {
    lines.close()
    child.kill()
  }
}

/**
 * OpenCode answers its listings from a server. Its background service owns
 * one fixed port per machine, so the listing starts a private server on a
 * free port with a throwaway password, and asks until two answers agree:
 * skills register after the server's plugins activate, not when it listens.
 */
const openCodeListing = (path: string): Listing => async (executable, { project, env }) => {
  const serverEnv = { ...env, OPENCODE_SERVER_PASSWORD: randomUUID() }
  const server = spawn(executable, ["serve", "--port", "0"], { cwd: project, env: serverEnv, stdio: ["ignore", "pipe", "pipe"], detached: true })
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("opencode serve did not report its address")), 20_000)
      const read = (chunk: Buffer) => {
        const address = /server listening on (http:\/\/\S+)/.exec(chunk.toString())?.[1]
        if (address) { clearTimeout(timer); resolve(address) }
      }
      server.stdout.on("data", read)
      server.stderr.on("data", read)
      server.once("exit", () => {
        clearTimeout(timer)
        reject(new Error("opencode serve exited before listening"))
      })
    })
    let previous = ""
    for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(1_500)) {
      const { stdout } = await run(executable, ["api", "--server", url, "GET", path], { cwd: project, env: serverEnv, timeout: 20_000 })
      if (stdout.includes("mako-probe-") && stdout === previous) return stdout
      previous = stdout
    }
    return previous
  } finally {
    if (server.pid) stopOpenCodeGroup(server.pid)
  }
}

function stopOpenCodeGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM")
  } catch (error) {
    // An early exit already removed the group. Keep the failure that explains why.
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
  }
}

/** A protobuf length-delimited field. */
function protoField(no: number, bytes: Buffer): Buffer {
  const length: number[] = []
  for (let left = bytes.length; ; left >>>= 7) {
    if (left < 128) { length.push(left); break }
    length.push((left & 127) | 128)
  }
  return Buffer.concat([Buffer.from([(no << 3) | 2]), Buffer.from(length), bytes])
}

/** A Connect stream frame: flags, then the length, then the message. */
function connectFrame(flags: number, body: Buffer): Buffer {
  const head = Buffer.alloc(5)
  head[0] = flags
  head.writeUInt32BE(body.length, 1)
  return Buffer.concat([head, body])
}

/**
 * Cursor's SDK sends what its local agent loaded, each skill and MCP server
 * by name, when its service asks for the request context. The listing runs
 * the agent Mako runs (`cursor-request-context-child.ts`) in the sandbox
 * against a stand-in service on a local port (`CURSOR_BACKEND_URL`, which
 * every SDK client honours): it takes any key, asks once for the context and
 * refuses the rest, so no account or model is used and nothing leaves the
 * machine. The answer comes back hex-encoded in a `BidiAppend`.
 */
async function cursorRequestContext(executable: string, { project, env, home }: Sandbox): Promise<string> {
  // AgentServerMessage.exec_server_message (2): ExecServerMessage { id (1): 1, exec_id (15): "probe", request_context_args (10): {} }.
  const ask = protoField(2, Buffer.concat([Buffer.from([0x08, 0x01]), protoField(15, Buffer.from("probe")), protoField(10, Buffer.alloc(0))]))
  let answered: (text: string) => void = () => undefined
  const answer = new Promise<string>((resolve) => { answered = resolve })
  const streams = new Set<ServerResponse>()
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const json = (status: number, body: JsonObject) => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(body))
      }
      switch (request.url) {
        case "/auth/exchange_user_api_key":
          return json(200, { accessToken: "mako-self-report" })
        case "/v1/models":
          return json(200, { items: [{ id: "composer-2.5", displayName: "Composer" }] })
        case "/aiserver.v1.AiService/AvailableModels":
          // Since 1.6.0 creating an agent checks its model against this catalog and fails on any refusal of the key, so
          // the stand-in names the one model it offers. AvailableModelsResponse: models (2) [{ name (1), supports_agent
          // (5) }], use_model_parameters (11).
          response.writeHead(200, { "content-type": "application/proto" })
          return response.end(Buffer.concat([
            protoField(2, Buffer.concat([protoField(1, Buffer.from("composer-2.5")), Buffer.from([0x28, 0x01])])),
            Buffer.from([0x58, 0x01]),
          ]))
        case "/agent.v1.AgentService/RunSSE":
          streams.add(response)
          response.writeHead(200, { "content-type": "application/connect+proto" })
          response.write(connectFrame(0, ask))
          return
        case "/aiserver.v1.BidiService/BidiAppend": {
          const body = Buffer.concat(chunks).toString("latin1")
          const decoded = (body.match(/(?:[0-9a-f]{2}){16,}/g) ?? []).map((hex) => Buffer.from(hex, "hex").toString("latin1")).join("\n")
          if (decoded.includes("mako-probe-")) answered(decoded)
          response.writeHead(200, { "content-type": "application/proto" })
          return response.end()
        }
        default:
          return json(401, { code: "unauthenticated", message: "Mako's self-report answers only the request context" })
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  // SAFETY: a server listening on a TCP port reports its address as an AddressInfo.
  const { port } = server.address() as AddressInfo
  const child = spawn(executable, ["--import", "tsx", join(import.meta.dirname, "cursor-request-context-child.ts")], {
    cwd: process.cwd(),
    env: { ...env, CURSOR_API_KEY: "", CURSOR_BACKEND_URL: `http://127.0.0.1:${port}`, MAKO_PROBE_PROJECT: project, MAKO_PROBE_STATE: join(home, ".mako-cursor-state") },
    stdio: ["ignore", "ignore", "ignore"],
  })
  try {
    return await Promise.race([
      answer,
      once(child, "exit").then(() => { throw new Error("Cursor's agent exited before sending its request context") }),
      sleep(60_000).then(() => { throw new Error("Cursor's agent sent no request context within 60s") }),
    ])
  } finally {
    child.kill()
    for (const stream of streams) stream.destroy()
    server.close()
  }
}

/**
 * How each harness says where it reads: its own listing where one answers
 * without an account or a model call, else the table in the code it runs.
 */
const listings = new Map<string, Listings>([
  ["claude", { executable: async () => claudeSdkBinary(), mcpConfig: cliListing(["mcp", "list"]) }],
  ["cursor", { executable: async () => process.execPath, skills: cursorRequestContext, mcpConfig: cursorRequestContext }],
  ["codex", { executable: () => resolveCodexExecutable(), skills: codexSkillList }],
  ["opencode", { executable: async () => (await resolveOpenCodeInstallation(process.env)).command, skills: openCodeListing("/api/skill"), mcpConfig: openCodeListing("/api/mcp"), mcpFormat: "opencode" }],
  ["grok", { executable: async () => resolveExecutable("grok", process.env), skills: grokSkillListing, mcpConfig: cliListing(["mcp", "doctor"]) }],
  ["devin", { executable: async () => devinExecutable(), skills: cliListing(["skills", "list"]), mcpConfig: cliListing(["mcp", "list"]) }],
])

function probePath(sandbox: Sandbox, path: string): string {
  return path.startsWith("~/") ? join(sandbox.home, path.slice(2)) : join(sandbox.project, path)
}

/** One probe per declared place, named so no name is a prefix of another. */
async function placeProbes(kind: "skills" | "mcpConfig", places: readonly string[], sandbox: Sandbox, format: McpProbeFormat): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  const files = new Map<string, string[]>()
  for (const [index, place] of places.entries()) {
    const name = `mako-probe-${String.fromCharCode(97 + index)}`
    names.set(name, place)
    if (kind === "skills") {
      const dir = join(probePath(sandbox, place), name)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Mako's probe of ${place}\n---\nProbe.\n`)
    } else {
      files.set(probePath(sandbox, place), [...files.get(probePath(sandbox, place)) ?? [], name])
    }
  }
  for (const [file, servers] of files) {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, file.endsWith(".toml")
      ? servers.map((name) => `[mcp_servers.${name}]\ncommand = "true"\n`).join("\n")
      : format === "opencode"
        ? JSON.stringify({ mcp: Object.fromEntries(servers.map((name) => [name, { type: "local", command: ["true"] }])) })
        : JSON.stringify({ mcpServers: Object.fromEntries(servers.map((name) => [name, { command: "true", args: [] }])) }))
  }
  return names
}

/** What the harness itself lists of the places its concepts declare, from a throwaway home and project. */
async function listed(kind: "skills" | "mcpConfig", places: readonly string[], listing: Listing, executable: string, format: McpProbeFormat = "mcpServers"): Promise<Places> {
  return sandboxed(`mako-self-report-${kind}`, harness!, async (sandbox) => {
    const names = await placeProbes(kind, places, sandbox, format)
    Object.assign(sandbox.env, pointNowhere(harness!).env)
    const text = await listing(executable, sandbox)
    const found = [...names].filter(([name]) => text.includes(name)).map(([, place]) => place)
    return { via: "its own listing", listed: found, missing: places.filter((place) => !found.includes(place)) }
  })
}

interface Places {
  /** What answered: the harness's own listing. */
  via: string
  listed: string[]
  missing: string[]
}

interface ListedPlaces {
  skills?: Places
  mcpConfig?: Places
}

async function listedPlaces(concepts: HarnessConcepts): Promise<ListedPlaces> {
  const places: ListedPlaces = {}
  const harnessListings = listings.get(harness!)
  if (!harnessListings) return places
  const executable = await harnessListings.executable()
  if (!executable) throw new Error(`${harness} is not installed`)
  if (harnessListings.skills) places.skills = await listed("skills", concepts.skills, harnessListings.skills, executable)
  if (harnessListings.mcpConfig) places.mcpConfig = await listed("mcpConfig", concepts.mcpConfig, harnessListings.mcpConfig, executable, harnessListings.mcpFormat)
  return places
}

async function claudeInit(): Promise<void> {
  const Init = z.object({
    type: z.literal("system"),
    subtype: z.literal("init"),
    claude_code_version: z.string(),
    tools: z.array(z.string()),
    agents: z.array(z.string()).optional(),
    capabilities: z.array(z.string()).optional(),
  }).loose()
  // Sealed: no sign-in, so `init` is all it sends, and nothing of this shell's,
  // whose `MAKO_SESSION_ID` once made the run a Fin of the Thread that ran the bump.
  const init = await sandboxed("mako-self-report-init", "claude", async ({ project, env }) => {
    const child = spawn(claudeSdkBinary(), ["-p", "--output-format", "stream-json", "--verbose", "--model", "haiku", "Reply with the single word ok."], {
      cwd: project,
      env: { ...env, ANTHROPIC_BASE_URL: "http://127.0.0.1:9" },
      stdio: ["ignore", "pipe", "ignore"],
    })
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        let value: unknown
        try {
          value = JSON.parse(line)
        } catch {
          continue
        }
        const parsed = Init.safeParse(value)
        if (parsed.success) return parsed.data
      }
      return undefined
    } finally {
      child.kill()
    }
  })
  if (!init) throw new Error("Claude exited before reporting system/init")
  const report = {
    harness,
    version: init.claude_code_version,
    on: new Date().toISOString().slice(0, 10),
    via: "the Agent SDK's claude -p --output-format stream-json, stopped at system/init",
    tools: init.tools.filter((tool) => !tool.startsWith("mcp__")).sort(),
    agents: init.agents ?? [],
    capabilities: init.capabilities ?? [],
  }
  await writeFile(new URL(`${harness}-init.json`, fixtures), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`${harness} ${report.version}: ${report.tools.length} built-in tools, written to scripts/fixtures/native-vocabulary/${harness}-init.json`)
}

const build = await builds.get(harness)!()
const literals = probedLiterals(vocabulary.concepts)
const report = {
  harness,
  version: build.version,
  on: new Date().toISOString().slice(0, 10),
  searched: build.files.length === 1 ? basename(build.files[0]!) : `${build.files.length} SDK modules`,
  probed: literals.length,
  missing: await missingLiterals(build, literals),
  ...await listedPlaces(vocabulary.concepts),
}
await writeFile(new URL(`${harness}-concepts.json`, fixtures), `${JSON.stringify(report, null, 2)}\n`)
console.log(`${harness} ${report.version}: ${report.probed - report.missing.length} of ${report.probed} declared names found${report.missing.length ? `; missing ${report.missing.join(", ")}` : ""}`)
for (const kind of ["skills", "mcpConfig"] as const) {
  const places = report[kind]
  if (places) console.log(`${harness} ${kind}: lists ${places.listed.length} of ${places.listed.length + places.missing.length} declared${places.missing.length ? `; not ${places.missing.join(", ")}` : ""}`)
}
if (harness === "claude") await claudeInit()
