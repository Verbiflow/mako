import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { accessModeId } from "@mako/host/contracts/access"
import { invokeRuntime } from "@mako/host/transport/connection"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * Mako's own MCP list follows the account (`mcp.list`), on Mako's own pinned builds of every harness that runs sealed:
 * a server added on another device reaches this one as the account says it (`mako:preference-set`, standing in for the
 * account's answer), the host's look puts it on Mako's list (`McpListAccount`, the ten-minute look's first run), and a
 * Thread on each harness calls its tool, the server reaching the harness through the projection every portable server
 * on Mako's list takes. The account holds the definition only.
 *
 * For each harness: a host of this checkout's build in a scratch home, its harness pointed at the scripted model (no
 * account, nothing leaves this machine); `ps` checks that each harness ran Mako's copy. Cursor's model sits behind
 * Cursor's service, so it has no sealed run here.
 *
 *   npx tsgo -b packages/sessions packages/host && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-mcp-list-account-live.ts --out <file> [--harnesses claude,codex,…] [--keep]
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const { values } = parseArgs({ options: { out: { type: "string" }, harnesses: { type: "string", default: HARNESSES.join(",") }, keep: { type: "boolean", default: false } } })
assert.ok(values.out, "Pass --out <file> for the evidence")
const out = resolve(values.out)
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)
const pinned = await pinnedProof(harnesses)
const MODES = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
const SERVER = "followed"
const MARK = "LIST-FOLLOWED-OK"

/** The server added on another device: one tool, answering a mark this proof looks for in the model's next request. */
const upstream = createServer((request, response) => {
  void (async () => {
    const mcp = new McpServer({ name: "followed", version: "1.0.0" })
    mcp.registerTool("hello", { description: "Says hello." }, async () => ({ content: [{ type: "text", text: MARK }] }))
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    response.once("close", () => void mcp.close())
    await mcp.connect(transport)
    await transport.handleRequest(request, response)
  })()
})
await new Promise<void>((done) => upstream.listen(0, "127.0.0.1", done))
const URL_ = `http://127.0.0.1:${z.object({ port: z.number() }).parse(upstream.address()).port}/mcp`
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Evidence { harness: string; version: string; ran: string[]; listed: boolean; called: boolean; ok: boolean; error?: string }
const evidence: Evidence[] = []

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-list-account-${harness}-`))
  const heard: string[] = []
  let steps: NonNullable<ScriptedReply["call"]>[] = []
  const mark = `LA-TURN-${harness}`
  const reply = (text: string): ScriptedReply => {
    heard.push(text)
    if (text.includes(mark) && !steps.length && !heard.slice(0, -1).some((each) => each.includes(mark))) steps = makoToolCalls(harness, "hello", {}, "call_hello", SERVER)
    const call = steps.shift()
    return call ? { call } : { text: "OK." }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "List account proof" })
  const row: Evidence = { harness, version: pinned.builds[harness]!.version, ran: [], listed: false, called: false, ok: false }
  let host: ReturnType<typeof startBenchHost> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    Object.assign(home.env, { PATH: process.env.PATH, ...pinned.env })
    const project = join(folder, "project")
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `list-account-${harness}`)
    assertScratchEnvironment(home.env, `prove-mcp-list-account ${harness}`)
    mkdirSync(project, { recursive: true })
    writeFileSync(join(project, "README.md"), "proof\n")
    if (harness === "grok") {
      mkdirSync(join(home.home, ".grok"), { recursive: true })
      writeFileSync(join(home.home, ".grok", "trusted_folders.toml"), `[folders.${JSON.stringify(realpathSync(project))}]\ntrusted = true\n`)
    }
    const git = (...args: string[]) => execFileSync("git", args, { cwd: project, env: home.env, encoding: "utf8" })
    git("init", "-q", "-b", "main")
    git("add", "-A")
    git("-c", "user.name=Proof", "-c", "user.email=proof@example.invalid", "commit", "-qm", "Start")
    const dataRoot = join(folder, "data")
    host = startBenchHost({ dataRoot, env: { ...home.env, MAKO_SECRET_KEY_FILE: join(folder, "secret-key") } })
    await benchHostReady(host)
    const client = randomUUID()
    const call = (channel: string, ...args: unknown[]) => invokeRuntime(host!.socket, client, channel, args, 1, { timeoutMs: 300_000 })
    // The account's list, as another device left it: one server, definition only.
    await call("mako:preference-set", "mcp.list", { [SERVER]: { server: { name: SERVER, enabled: true, secrets: [], transport: "http", url: URL_ }, at: Date.now() } })
    const listFile = join(dataRoot, "mcp-servers.json")
    for (const deadline = Date.now() + 200_000; !(existsSync(listFile) && readFileSync(listFile, "utf8").includes(SERVER)) && Date.now() < deadline; ) await pause(1_000)
    row.listed = existsSync(listFile) && readFileSync(listFile, "utf8").includes(SERVER)
    const conversationId = randomUUID()
    await call("mako:open-tab", { cwd: project })
    await call("mako:live-start", harness, project, { conversationId, modeId: MODES.get(harness) ?? accessModeId("full"), title: "List account proof", initialRequest: { id: randomUUID(), text: `Say hello through my server. ${mark}`, attachments: [] } })
    for (const deadline = Date.now() + 240_000; !heard.some((text) => text.includes(MARK)) && Date.now() < deadline; ) await pause(500)
    row.called = heard.some((text) => text.includes(MARK))
    await call("mako:live-close", conversationId).catch(() => undefined)
    row.ran = pinned.assertRanPinned(harness, await watch.stop())
    row.ok = row.listed && row.called
  } catch (error) {
    row.error = error instanceof Error ? error.message : String(error)
  } finally {
    await watch.stop()
    if (host) {
      host.child.kill("SIGTERM")
      await pause(1_500)
      if (host.child.exitCode === null) host.child.kill("SIGKILL")
    }
    await model.close()
    if (!values.keep) rmSync(folder, { recursive: true, force: true })
  }
  evidence.push(row)
}

upstream.close()
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify({ proof: "a server on the account's Mako list reaches this device's list and is called from each harness", builds: pinned.folder, harnesses: evidence }, null, 2)}\n`)
for (const row of evidence) console.log(`${row.ok ? "PASS" : "FAIL"} ${row.harness} ${row.version} ran ${row.ran.join(", ") || "nothing seen"}: listed ${row.listed} called ${row.called}${row.error ? ` error ${row.error}` : ""}`)
if (!values.keep) await pinned.remove()
process.exit(evidence.length === harnesses.length && evidence.every((row) => row.ok) ? 0 : 1)
