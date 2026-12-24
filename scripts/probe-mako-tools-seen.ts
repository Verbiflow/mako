import "./lib/scratch-git.mjs"
// What a model reads about Mako's tools on a plain Thread's first turn, on each harness's real build as Mako's own
// live driver launches it: the `mako` server with every tool a top-level Thread is offered (`makoRegistrars`),
// `mako-computer`, Mako's blocks in the harness's slot or in Mako's note
// ahead of the person's message, as the host writes it (`makoNote`). Each harness runs Mako's pinned build in a
// sealed home against a scripted model (no account; nothing leaves this machine). Devin lists a server's tools only
// when its model asks, so its model asks once (`mcp_list_tools`) and the request after that is read too.
//
//   npm run harness:tools-seen -- [harness ...] [--keep <dir>]     run each harness, keeping its model requests
//   npm run harness:tools-seen -- [harness ...] --read <dir>       read kept requests again
//
// Prints, per harness: each Mako tool as the model met it (offered with its description, named only, or never named,
// as where a harness loads tools by search), whether the server's instructions and Mako's routes reached it whole,
// and any description cut short. Cursor's model sits behind Cursor's service, so it has no sealed run here.
//
// A harness that lists every tool at once within a budget (agy) runs with the person's own servers beside Mako's, about
// 60 KB of listings past what fits (`PERSON_SERVERS`, from another harness's file, as Mako hands them on): it must still
// offer every Mako tool, the small server that fits, and reach a server that doesn't through `more_tools` and
// `call_tool`, whose answer must reach its model (`tools/tool-overflow.ts`).
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import type { JsonValue } from "@mako/host/contracts/json"
import { controlLine, controlNote } from "@mako/host/base/control-launch"
import { ORCHESTRATION_INSTRUCTIONS } from "@mako/host/contracts/agent-tools"
import { MAKO_SERVER_INSTRUCTIONS, POLICY, ROUTES_LEAD } from "@mako/host/contracts/primer"
import { MERGED_TOOLS } from "@mako/host/contracts/merged-tools"
import { AppKeySchema, type ThreadEnvironment } from "@mako/host/contracts/thread-environments"
import { makoNote } from "@mako/host/conversations/mako-note"
import { startConversationMcp, type MakoTools } from "@mako/host/tools/conversation-mcp"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed, type Sandbox } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"
import { makoRegistrars } from "./lib/mako-tool-list.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import type { McpServerRecord } from "@mako/host/contracts/mcp-skills-integrations"

/** Harnesses that list every MCP tool to their model at once, with no search to find one left out: each must offer all of Mako's. */
const LISTS_ALL = new Set(["antigravity"])

const args = process.argv.slice(2)
const keepAt = args.indexOf("--keep")
const keep = keepAt === -1 ? undefined : args[keepAt + 1]
const readAt = args.indexOf("--read")
const read = readAt === -1 ? undefined : args[readAt + 1]
const named = args.filter((arg, index) => !arg.startsWith("--") && (keepAt === -1 || index !== keepAt + 1) && (readAt === -1 || index !== readAt + 1))
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"] as const
const harnesses = named.length ? named : [...HARNESSES]
const pinned = await pinnedProof(read ? [] : harnesses)

const registrars = makoRegistrars("thread", { fullAccess: true })
/** Every tool and description the `mako` server lists, read from its own registrations. */
const listed = new Map<string, string>()
const recording: MakoTools = (server: McpServer) => {
  type Register = (name: string, config: { description?: string }, handler: never) => ReturnType<McpServer["registerTool"]>
  // SAFETY: every registrar calls `registerTool(name, config, handler)`, which this signature names; nothing else is read.
  const register = server.registerTool.bind(server) as Register
  const recorded: Register = (name, config, handler) => {
    // A merged tool's old name answers a call but is never listed (`hideMergedTools`): no model is offered it.
    if (!MERGED_TOOLS.has(name)) listed.set(name, config.description ?? "")
    return register(name, config, handler)
  }
  // SAFETY: `recorded` passes every registration on to the server's own, unchanged.
  server.registerTool = recorded as McpServer["registerTool"]
}
const servers = await startConversationMcp({ authorizeAgent: () => {} }, async () => ({ content: [] }), [recording, ...registrars])

/** The person's servers for a harness in `LISTS_ALL`: four of 10 tools of about 1.5 KB each, and one small one that fits. */
const PERSON_SERVERS = [["tracker", 10, 1500], ["wiki", 10, 1500], ["warehouse", 10, 1500], ["calendar", 10, 1500], ["notes", 2, 400]] as const
const LARGE_SERVER = join(import.meta.dirname, "fixtures", "mcp-proxy", "large-server.mjs")
/** The kept server's tool the model calls through `call_tool`, and what its answer says. */
const KEPT_CALL = { server: "wiki", tool: "wiki_tool_3", arguments: { id: "probe-1" } }
const KEPT_ANSWER = `CALLED wiki wiki_tool_3 {"id":"probe-1"}`
/** As another harness's file holds them, which Mako hands every other harness it launches (`projectedMcpServers`). */
const personServers = (): McpServerRecord[] => PERSON_SERVERS.map(([name, tools, bytes]) => ({
  id: name, name, transport: "stdio", command: process.execPath, args: [LARGE_SERVER, name, String(tools), String(bytes)], envNames: [], headerNames: [], portable: true,
  origins: [{ provider: "claude", account: "default", scope: "user", provenance: "~/.claude.json", enabled: true }],
}))

interface Seen {
  harness: string
  version?: string
  bodies: string[]
}

async function capture(harness: string, sandbox: Sandbox): Promise<Seen> {
  const driver = drivers.get(harness)!
  const bodies: string[] = []
  listed.clear()
  const person = LISTS_ALL.has(harness)
  // With the person's servers, its model finds a kept server's tool and runs it, as Mako's tools for it say to.
  const steps: NonNullable<ScriptedReply["call"]>[] = harness === "devin" ? [{ id: "call_list", name: "mcp_list_tools", arguments: { server_name: "mako" } }]
    : person ? [
      { id: "call_more", name: "mcp_mako_more_tools", arguments: { words: KEPT_CALL.tool, toolSummary: "Find a tool" } },
      { id: "call_kept", name: "mcp_mako_call_tool", arguments: { ...KEPT_CALL, toolSummary: "Run a tool" } },
    ] : []
  const next = (body: string): ScriptedReply => {
    bodies.push(body)
    if (keep) void writeFile(join(keep, `${harness}-${bodies.length}.json`), sandbox.scrub(body))
    const call = steps.shift()
    return call ? { call } : { text: "Done." }
  }
  const env = await pinned.launchEnv(harness, { ...sandbox.env, ...pinned.env })
  let close: () => Promise<void>
  if (harness === "devin") {
    const model = await scriptedWindsurf({ reply: next, allowsMcp: true })
    await pointAt(harness, sandbox, model.url, env, "tools-seen")
    close = model.close
  } else {
    const model = await scriptedModel({ reply: next, ...harness !== "antigravity" && { answers: SCRIPTED_GETS } })
    await pointAt(harness, sandbox, model.url, env, "tools-seen")
    if (harness === "codex") env.CODEX_HOME = join(sandbox.home, ".codex")
    close = model.close
  }
  const id = randomUUID()
  const grant = servers.mint(id, id)
  const threadEnvironment: ThreadEnvironment = {
    app: AppKeySchema.parse("folder-0000000000000001"),
    host: "127.0.0.1", port: 45_000, ports: 10, dataDir: join(sandbox.root, "data"), threadDataDir: join(sandbox.root, "thread"),
    recipe: { kind: "ready", processes: [{ name: "web", port: 45_000 }], checks: ["quick"] },
  }
  // Mako's note ahead of the person's message, as the host writes it for this harness on a first turn.
  const control = controlLine({ bin: "/Applications/Mako.app/Contents/Resources", command: "/Applications/Mako.app/Contents/Resources/mako-control", sessionFile: join(sandbox.root, "control-session") })
  const note = await makoNote({ cloudMachine: false, launchedWith: () => threadEnvironment, controlLine: () => control, ownSlot: () => Boolean(driver.makoInstructions), layer: () => driver.layer, notices: () => [] })("b", id, { role: "thread" })
  const lines = Object.values(note.standing).filter((line): line is string => line !== undefined)
  let version: string | undefined
  try {
    const session = await driver.start(sandbox.project, admitted(harness, {
      conversationId: id, modeId: "access:full", conversationTools: grant, threadEnvironment, primer: true,
      nativeRouting: () => ({ role: "thread" as const }),
      emit: (event) => {
        if (event.type === "live-session" && event.session.executionContext?.runtime?.kind === "reported") version = event.session.executionContext.runtime.version
        if (event.type !== "live-permission") return
        const option = event.request.options?.find((candidate) => /allow/i.test(`${candidate.kind} ${candidate.optionId}`)) ?? event.request.options?.[0]
        if (option) void Promise.resolve(driver.permission(id, event.request.id, { kind: "choice", optionId: option.optionId }, { assertCurrent() {}, report() {} })).catch(() => {})
      },
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), servers: person ? personServers() : [], providers: [] }),
    }, { env }))
    const runtime = session.executionContext?.runtime
    if (runtime?.kind === "reported") version = runtime.version
    await driver.prompt(id, [controlNote(lines), "What's in this folder?"].filter(Boolean).join("\n\n"), [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })
    const deadline = Date.now() + 120_000
    const wanted = harness === "devin" ? 2 : person ? 3 : 1
    while (Date.now() < deadline && bodies.length < wanted) await delay(100)
    await delay(500)
  } finally {
    await Promise.resolve(driver.close(id)).catch(() => {})
    // A shared server outlives its last conversation for a while (OpenCode's pool lingers 30 s for the next one), in
    // this sandbox's folder: it ends now, with the sandbox it runs in, rather than with the whole sweep.
    driver.stop?.()
    await close()
    servers.revoke(id, id)
  }
  return { harness, ...version && { version }, bodies }
}

const Json = z.json()
const JsonText = z.string()
const JsonList = z.array(z.json())
const JsonRecord = z.record(z.string(), z.json())

/** A JSON text inside a string, read as JSON; undefined for any other text. */
function innerJson(text: string): JsonValue | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined
  try {
    return Json.parse(JSON.parse(text))
  } catch {
    return undefined
  }
}

/** Every string of a JSON value, keys too, and of JSON inside those strings. */
function strings(value: JsonValue, out: string[]): void {
  const text = JsonText.safeParse(value)
  if (text.success) {
    out.push(text.data)
    const inner = innerJson(text.data)
    if (inner !== undefined) strings(inner, out)
    return
  }
  const list = JsonList.safeParse(value)
  if (list.success) return list.data.forEach((each) => strings(each, out))
  const record = JsonRecord.safeParse(value)
  if (record.success) for (const [key, each] of Object.entries(record.data)) {
    out.push(key)
    strings(each, out)
  }
}

/** A request's words as the model reads them: every string in its JSON (and JSON inside those), whitespace squashed. */
function plain(body: string): string {
  const out: string[] = []
  const json = innerJson(body)
  if (json !== undefined) strings(json, out)
  else {
    // Frames or protobuf around JSON: unescape the JSON strings inside, a layer at a time.
    let text = body
    for (let layer = 0; layer < 3; layer++) text = text.replaceAll("\\\\", "\u0000").replaceAll("\\n", "\n").replaceAll("\\\"", "\"").replaceAll("\\t", " ").replaceAll("\u0000", "\\")
    out.push(text)
  }
  return squash(out.join("\n"))
}
const squash = (text: string) => text.replace(/\s+/g, " ")
/** How far into `text` a request's words carry it whole, in characters, by 80-character probes from the start. */
function reach(words: string, text: string): number {
  const flat = squash(text)
  let at = 0
  while (at < flat.length && words.includes(flat.slice(at, at + 80))) at += 80
  return Math.min(at, flat.length)
}
/** A tool named in the words: as each harness prefixes it (`mcp__mako__`, `mako__`, `mcp_mako_`, `tools.mako.`), or a bare name with an underscore. */
function mentions(words: string, name: string): boolean {
  const prefixed = new RegExp(`(?:mako(?:__|_|\\.)|\`)${name}(?![A-Za-z0-9_])`)
  const bare = new RegExp(`(?:^|[^A-Za-z0-9_])${name}(?![A-Za-z0-9_])`)
  return prefixed.test(words) || (name.includes("_") && bare.test(words))
}

const missed: string[] = []

/** What one harness's requests carried of Mako's tools and words. */
function analyse(bodies: readonly string[], harness?: string): string[] {
  const words = bodies.map(plain).join(" ")
  const tools = [...listed.entries()]
  const offered = tools.filter(([name, description]) => mentions(words, name) && words.includes(squash(description).slice(0, 80)))
  const namedOnly = tools.filter(([name]) => mentions(words, name) && !offered.some(([each]) => each === name))
  const absent = tools.filter(([name]) => !mentions(words, name))
  const cut = offered.filter(([, description]) => reach(words, description) < squash(description).length)
  if (harness && LISTS_ALL.has(harness) && offered.length < tools.length) missed.push(`${harness} never offered ${tools.filter(([name]) => !offered.some(([each]) => each === name)).map(([name]) => name).join(", ")}`)
  const person = harness !== undefined && LISTS_ALL.has(harness)
  // The person's servers in its first request, by the tools it was offered (`mcp_<server>_<tool>`), and the kept call's answer after.
  const first = plain(bodies[0] ?? "")
  const theirs = PERSON_SERVERS.map(([name]) => [name, new RegExp(`mcp_${name}_${name}_tool_\\d+`).test(first)] as const)
  const answered = bodies.slice(1).some((body) => plain(body).includes(KEPT_ANSWER))
  if (person && !answered) missed.push(`${harness}'s model never read ${KEPT_CALL.server} ${KEPT_CALL.tool}'s answer through call_tool`)
  if (person && !theirs.some(([, offeredHere]) => offeredHere)) missed.push(`${harness} was offered none of the person's servers, though one fits`)
  return [
    ...person ? [
      `- the person's servers offered: ${theirs.filter(([, offeredHere]) => offeredHere).map(([name]) => name).join(", ") || "none"}; behind more_tools: ${theirs.filter(([, offeredHere]) => !offeredHere).map(([name]) => name).join(", ") || "none"}`,
      `- ${KEPT_CALL.server} ${KEPT_CALL.tool} through call_tool: ${answered ? "its answer reached the model" : "no answer reached the model"}`,
    ] : [],
    `- offered with their descriptions (${offered.length}/${tools.length}): ${offered.map(([name]) => name).join(", ") || "none"}`,
    `- named only (${namedOnly.length}): ${namedOnly.map(([name]) => name).join(", ") || "none"}`,
    `- never named (${absent.length}): ${absent.map(([name]) => name).join(", ") || "none"}`,
    `- descriptions cut short: ${cut.map(([name, description]) => `${name} ${reach(words, description)}/${squash(description).length}`).join(", ") || "none"}`,
    `- server instructions: ${reach(words, MAKO_SERVER_INSTRUCTIONS)}/${squash(MAKO_SERVER_INSTRUCTIONS).length} characters reached whole from the start; orchestration ${reach(words, ORCHESTRATION_INSTRUCTIONS)}/${squash(ORCHESTRATION_INSTRUCTIONS).length}`,
    `- primer routes: ${words.includes(squash(ROUTES_LEAD).slice(0, 80)) ? "yes" : "no"}, policy: ${words.includes(squash(POLICY).slice(0, 80)) ? "yes" : "no"}, mako-computer js: ${/mako-computer(?:__|_|\.)js\b|js tool on (the )?mako-computer/.test(words) ? "yes" : "no"}`,
  ]
}

if (read) {
  // Kept requests from an earlier run, read again: `<harness>-<n>.json` in the folder.
  const { readdir, readFile } = await import("node:fs/promises")
  await servers.mint("listing", "listing").makoServer?.()
  const files = (await readdir(read)).filter((file) => /^[a-z]+-\d+\.json$/.test(file)).sort()
  for (const harness of harnesses) {
    const mine = files.filter((file) => file.startsWith(`${harness}-`))
    if (!mine.length) continue
    console.log([`## ${harness}: ${mine.length} requests`, ...analyse(await Promise.all(mine.map((file) => readFile(join(read, file), "utf8"))))].join("\n"))
  }
  servers.close()
  await pinned.remove()
  process.exit(0)
}

const drivers = sealedDrivers()
const rows: string[] = []
try {
  for (const harness of harnesses) {
    const driver = drivers.get(harness)
    if (!driver?.available(process.cwd())) {
      console.log(`SKIP ${harness}: not installed here`)
      continue
    }
    if (keep) await mkdir(keep, { recursive: true })
    const watch = pinned.watch()
    const seen = await sandboxed("mako-tools-seen", harness, (sandbox) => capture(harness, sandbox))
    const ran = pinned.assertRanPinned(harness, await watch.stop())
    rows.push([`## ${harness} ${seen.version ?? pinned.builds[harness]?.version ?? ""} (${ran.join(", ")}): ${seen.bodies.length} requests read, first ${seen.bodies[0]?.length ?? 0} bytes`, ...analyse(seen.bodies, harness)].join("\n"))
    console.log(rows.at(-1))
  }
} finally {
  servers.close()
  for (const driver of drivers.values()) await driver.stop?.()
  await pinned.remove()
}
for (const miss of missed) console.log(`FAIL ${miss}`)
assert.deepEqual(missed, [], "every harness that lists its tools at once offered all of Mako's")
