import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { accessModeId } from "@mako/host/contracts/access"
import { invokeRuntime } from "@mako/host/transport/connection"
import { oauthFixture } from "./fixtures/oauth-server.ts"
import { benchHostReady, startBenchHost } from "./lib/bench-host.ts"
import { makoToolCalls } from "./lib/mako-tool-calls.ts"
import { pinnedProof } from "./lib/pinned-proof.ts"
import { assertScratchEnvironment, seedScratchHome } from "./scratch-harness-home.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel, type ScriptedReply } from "./scripted-model.ts"
import { scriptedWindsurf } from "./scripted-windsurf.ts"

/**
 * An MCP server that signs in with OAuth, added by an agent through the `mcp` tool on Mako's own pinned build of each
 * harness that runs sealed: the host finds it answers 401 and marks it as signing in; the agent's card asks the person
 * to sign in (the agent can't start it); the person's button (`mako:mcp-list-sign-in`) opens "the browser", here a
 * shim for `open` that only records the page, which this proof then follows as a browser would against an
 * authorization server in this process that consents at once; a callback with a forged state, and the real one used
 * again, are refused and keep nothing; the agent hears only that the person signed in; and a new Thread's harness calls
 * the server's tool through Mako, the host setting the token. No token reaches the model, the list or a proposal.
 *
 *   npx tsgo -b packages/sessions packages/host && npx tsx --tsconfig tsconfig.scripts.json scripts/prove-mcp-oauth-live.ts --out <file> [--harnesses claude,codex,…] [--keep]
 */
const HARNESSES = ["claude", "codex", "grok", "opencode", "antigravity", "devin"]
const { values } = parseArgs({ options: { out: { type: "string" }, harnesses: { type: "string", default: HARNESSES.join(",") }, keep: { type: "boolean", default: false } } })
assert.ok(values.out, "Pass --out <file> for the evidence")
const out = resolve(values.out)
const harnesses = values.harnesses.split(",").filter(Boolean)
for (const harness of harnesses) assert.ok(HARNESSES.includes(harness), `${harness} has no sealed run here`)
const pinned = await pinnedProof(harnesses)
const MODES = new Map([["claude", "bypassPermissions"], ["devin", "bypass"]])
const SERVER = "signedin"
const MARK = "OAUTH-SIGNED-IN-OK"
const fixture = await oauthFixture(MARK)
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const AddressSchema = z.object({ port: z.number() })
const SignedSchema = z.object({ signedIn: z.boolean() }).loose()
const freePort = () => new Promise<number>((done) => {
  const probe = createServer().listen(0, "127.0.0.1", () => {
    const port = AddressSchema.parse(probe.address()).port
    probe.close(() => done(port))
  })
})
const SnapshotSchema = z.object({ requests: z.array(z.object({ status: z.string() }).loose()).default([]), control: z.object({ asks: z.array(z.object({ id: z.string(), want: z.object({ kind: z.string(), server: z.string().optional(), signIn: z.boolean().optional() }).loose() }).loose()).optional() }).loose().optional() }).loose()

interface Evidence {
  harness: string
  version: string
  ran: string[]
  /** The host found the server needs a sign-in, and the agent's card asked the person. */
  marked: boolean
  asked: boolean
  /** A callback with a forged state, and the real one used again: refused, and nothing kept. */
  forgedRefused: boolean
  reusedRefused: boolean
  signedIn: boolean
  told: boolean
  called: boolean
  tokenHidden: boolean
  ok: boolean
  error?: string
}
const evidence: Evidence[] = []

for (const harness of harnesses) {
  const folder = mkdtempSync(join(tmpdir(), `mako-mcp-oauth-${harness}-`))
  const heard: string[] = []
  let steps: NonNullable<ScriptedReply["call"]>[] = []
  const addMark = `OA-ADD-${harness}`
  const callMark = `OA-CALL-${harness}`
  const reply = (text: string): ScriptedReply => {
    heard.push(text)
    const first = (mark: string) => text.includes(mark) && !steps.length && !heard.slice(0, -1).some((each) => each.includes(mark))
    if (first(addMark)) steps = makoToolCalls(harness, "mcp", { action: "add", name: SERVER, scope: "you", url: fixture.url, why: "The person asked for it in every Thread.", clientKey: "oauth-add" }, "call_add")
    if (first(callMark)) steps = makoToolCalls(harness, "hello", {}, "call_hello", SERVER)
    const call = steps.shift()
    return call ? { call } : { text: "OK." }
  }
  const model = harness === "devin" ? await scriptedWindsurf({ reply, allowsMcp: true }) : await scriptedModel({ reply, answers: SCRIPTED_GETS, aside: "OAuth proof" })
  const row: Evidence = { harness, version: pinned.builds[harness]!.version, ran: [], marked: false, asked: false, forgedRefused: false, reusedRefused: false, signedIn: false, told: false, called: false, tokenHidden: false, ok: false }
  let host: ReturnType<typeof startBenchHost> | undefined
  const watch = pinned.watch()
  try {
    const home = seedScratchHome(folder, {})
    // "The browser": `open` on this host's PATH records the page it's given, and opens nothing on this Mac.
    const shims = join(folder, "shims")
    const opened = join(folder, "opened.txt")
    mkdirSync(shims, { recursive: true })
    writeFileSync(join(shims, "open"), `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(opened)}\n`)
    chmodSync(join(shims, "open"), 0o755)
    Object.assign(home.env, { PATH: `${shims}:${process.env.PATH}`, ...pinned.env })
    const project = join(folder, "project")
    await pointAt(harness, { root: folder, home: home.home, project, env: home.env, scrub: (text) => text }, model.url, home.env, `mcp-oauth-${harness}`)
    assertScratchEnvironment(home.env, `prove-mcp-oauth ${harness}`)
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
    const port = await freePort()
    host = startBenchHost({ dataRoot, env: { ...home.env, MAKO_SECRET_KEY_FILE: join(folder, "secret-key"), MAKO_CONVERSATION_MCP_PORT: String(port) } })
    await benchHostReady(host)
    const client = randomUUID()
    const call = (channel: string, ...args: unknown[]) => invokeRuntime(host!.socket, client, channel, args, 1, { timeoutMs: 300_000 })
    await call("mako:preference-set", "agents.addServers", true)
    const conversationId = randomUUID()
    const snapshot = async () => SnapshotSchema.parse(await call("mako:live-snapshot", conversationId))
    await call("mako:open-tab", { cwd: project })
    await call("mako:live-start", harness, project, { conversationId, modeId: MODES.get(harness) ?? accessModeId("full"), title: "OAuth proof", initialRequest: { id: randomUUID(), text: `Add my server. ${addMark}`, attachments: [] } })
    const listFile = join(dataRoot, "mcp-servers.json")
    for (const deadline = Date.now() + 240_000; Date.now() < deadline; await pause(500)) {
      const asks = (await snapshot()).control?.asks ?? []
      if (asks.some((ask) => ask.want.server === SERVER && ask.want.signIn)) break
    }
    row.marked = existsSync(listFile) && /"auth": "oauth"/.test(readFileSync(listFile, "utf8"))
    const ask = ((await snapshot()).control?.asks ?? []).find((each) => each.want.server === SERVER && each.want.signIn)
    row.asked = ask !== undefined
    const callback = `http://127.0.0.1:${port}/oauth/callback`
    // A forged state, before any sign-in: refused, and nothing kept.
    const forged = await fetch(`${callback}?state=forged-state&code=forged-code`)
    row.forgedRefused = forged.status === 400
    // The person's button: their browser opens on the authorization page, which consents and sends them back.
    const signing = call("mako:mcp-list-sign-in", SERVER)
    for (const deadline = Date.now() + 60_000; !existsSync(opened) && Date.now() < deadline; ) await pause(200)
    const page = readFileSync(opened, "utf8").trim().split("\n").at(-1)!
    const consent = await fetch(page, { redirect: "manual" })
    const back = consent.headers.get("location")!
    const landed = await fetch(back)
    const body = await landed.text()
    const signed = SignedSchema.parse(await signing)
    row.signedIn = landed.status === 200 && body.includes("Signed in, you can close this.") && signed.signedIn
    row.reusedRefused = (await fetch(back)).status === 400
    // The card's allow: the agent hears it was signed in, never a token.
    if (ask) await call("mako:agent-ask-answer", conversationId, ask.id, true)
    for (const deadline = Date.now() + 120_000; !heard.some((text) => text.includes(`Signed in to ${SERVER}`)) && Date.now() < deadline; ) await pause(500)
    row.told = heard.some((text) => text.includes(`Signed in to ${SERVER}`))
    await call("mako:live-close", conversationId).catch(() => undefined)
    // A new Thread's harness reaches the server through Mako, which sets the token.
    const next = randomUUID()
    await call("mako:live-start", harness, project, { conversationId: next, modeId: MODES.get(harness) ?? accessModeId("full"), title: "OAuth proof, the call", initialRequest: { id: randomUUID(), text: `Say hello through my server. ${callMark}`, attachments: [] } })
    for (const deadline = Date.now() + 240_000; !heard.some((text) => text.includes(MARK)) && Date.now() < deadline; ) await pause(500)
    row.called = heard.some((text) => text.includes(MARK))
    await call("mako:live-close", next).catch(() => undefined)
    const kept = [heard.join("\n"), existsSync(listFile) ? readFileSync(listFile, "utf8") : "", ...["mcp"].map((kind) => (existsSync(join(dataRoot, "proposals", `${kind}.json`)) ? readFileSync(join(dataRoot, "proposals", `${kind}.json`), "utf8") : ""))]
    row.tokenHidden = !fixture.issued.access.concat(fixture.issued.refresh).some((token) => kept.some((text) => text.includes(token)))
    row.ran = pinned.assertRanPinned(harness, await watch.stop())
    row.ok = row.marked && row.asked && row.forgedRefused && row.reusedRefused && row.signedIn && row.told && row.called && row.tokenHidden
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

await fixture.close()
mkdirSync(resolve(out, ".."), { recursive: true })
writeFileSync(out, `${JSON.stringify({ proof: "an MCP server that signs in with OAuth, added by an agent, signed in by the person, called from each harness through Mako", builds: pinned.folder, harnesses: evidence }, null, 2)}\n`)
for (const row of evidence)
  console.log(`${row.ok ? "PASS" : "FAIL"} ${row.harness} ${row.version} ran ${row.ran.join(", ") || "nothing seen"}: ${JSON.stringify({ marked: row.marked, asked: row.asked, forgedRefused: row.forgedRefused, reusedRefused: row.reusedRefused, signedIn: row.signedIn, told: row.told, called: row.called, tokenHidden: row.tokenHidden })}${row.error ? ` error ${row.error}` : ""}`)
if (!values.keep) await pinned.remove()
process.exit(evidence.length === harnesses.length && evidence.every((row) => row.ok) ? 0 : 1)
