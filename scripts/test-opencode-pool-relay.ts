// The relay shared OpenCode servers' plugins ask: each request is bound to the folder the plugin names, and a session
// from another folder's conversation is refused (`packages/host/src/harnesses/opencode/relay.ts`).
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { buildWaitUrl } from "@mako/host/contracts/build-gate"
import type { JsonObject } from "@mako/host/contracts/json"
import { OpenCodeRelay } from "@mako/host/harnesses/opencode/relay"

const Listening = z.object({ port: z.number() })
const Answer = z.record(z.string(), z.json())

const root = await mkdtemp(join(tmpdir(), "mako-opencode-relay-"))
try {
  const folderA = join(root, "a")
  const folderB = join(root, "b")
  const rules = join(root, "CLAUDE.md")
  await writeFile(rules, "Use tabs.\n")

  // Each conversation's own gate, which answers with the token that reached it.
  const gated: Array<{ path: string; token: string; body: unknown }> = []
  const gate = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      gated.push({ path: request.url ?? "", token: request.headers.authorization ?? "", body: JSON.parse(Buffer.concat(chunks).toString()) })
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hookSpecificOutput: { additionalContext: `seen by ${request.headers.authorization}` } }))
    })
  })
  await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", resolve))
  const gateUrl = `http://127.0.0.1:${Listening.parse(gate.address()).port}/calls`

  // The server's sessions: A's root and its subagent, B's root, and a subagent of A's that sits in B's folder.
  const places = new Map<string, { directory: string; parentID?: string }>([
    ["ses_a", { directory: folderA }],
    ["ses_a_child", { directory: folderA, parentID: "ses_a" }],
    ["ses_a_grandchild", { directory: folderA, parentID: "ses_a_child" }],
    ["ses_b", { directory: folderB }],
    ["ses_a_child_in_b", { directory: folderB, parentID: "ses_a" }],
  ])
  const lookups: string[] = []
  const relay = new OpenCodeRelay()
  const host = await relay.open(async (id) => { lookups.push(id); return places.get(id) })
  const other = await relay.open(async () => undefined)
  assert.notEqual(host.token, other.token)
  assert.equal(host.url, other.url, "one listener serves every shared server")

  const post = async (path: string, body: JsonObject, token = host.token) => {
    const response = await fetch(`${host.url}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...token && { authorization: `Bearer ${token}` } },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: Answer.parse(await response.json()) }
  }

  // Authentication: only this server's token, never from a page.
  assert.equal((await post("/env", { folder: folderA }, "")).status, 401)
  assert.equal((await post("/env", { folder: folderA }, "not-the-token")).status, 401)
  // fetch won't send an origin of its own choosing; a page's request carries one.
  const fromPage = await new Promise<number>((resolve, reject) => {
    const sent = request(`${host.url}/env`, { method: "POST", headers: { authorization: `Bearer ${host.token}`, origin: "https://example.com" } }, (response) => {
      response.resume()
      resolve(response.statusCode ?? 0)
    })
    sent.on("error", reject)
    sent.end(JSON.stringify({ folder: folderA }))
  })
  assert.equal(fromPage, 401)

  // The plugin's hello, before or after the pool waits for it.
  const waited = host.hello(folderA, AbortSignal.timeout(5_000))
  assert.equal((await post("/hello", { folder: folderA, hooks: { shell: true, context: true, tool: true } })).status, 200)
  assert.deepEqual(await waited, { shell: true, context: true, tool: true })
  assert.deepEqual(await host.hello(folderA, AbortSignal.timeout(5_000)), { shell: true, context: true, tool: true })
  await assert.rejects(host.hello(folderB, AbortSignal.timeout(50)))

  // A folder that runs no conversation gets nothing.
  assert.equal((await post("/env", { folder: folderA })).status, 403)
  host.register(folderA, { env: { THREAD: "A" }, primer: "PRIMER-A", files: [rules], gate: { url: gateUrl, token: "GRANT-A" } })
  host.register(folderB, { env: { THREAD: "B" }, primer: "PRIMER-B", files: [], gate: { url: gateUrl, token: "GRANT-B" } })
  assert.throws(() => host.register(folderA, { env: {}, files: [] }), /already runs a conversation in that folder/)
  assert.deepEqual((await post("/env", { folder: folderA })).body, { env: { THREAD: "A" } })
  assert.deepEqual((await post("/env", { folder: folderB })).body, { env: { THREAD: "B" } })
  // Another server's token reaches only that server's folders.
  assert.equal((await post("/env", { folder: folderA }, other.token)).status, 403)

  // Before the conversation's session exists, no session is its own.
  assert.equal((await post("/context", { folder: folderA, session: "ses_a" })).status, 403)
  host.adopt(folderA, "ses_a")
  host.adopt(folderB, "ses_b")
  const context = await post("/context", { folder: folderA, session: "ses_a" })
  assert.equal(context.status, 200)
  assert.equal(context.body.text, `Instructions from: ${rules}\nUse tabs.\n\nPRIMER-A`)
  assert.equal((await post("/context", { folder: folderB, session: "ses_b" })).body.text, "PRIMER-B")

  // Subagents under the root, any depth, in its folder.
  assert.equal((await post("/context", { folder: folderA, session: "ses_a_grandchild" })).status, 200)
  assert.equal((await post("/context", { folder: folderA, session: "ses_a_child" })).status, 200)
  lookups.length = 0
  assert.equal((await post("/context", { folder: folderA, session: "ses_a_grandchild" })).status, 200)
  assert.deepEqual(lookups, [], "a session followed back once is known")

  // Refused: another folder's session claimed by this folder, this folder's claimed by another, one the server doesn't
  // know, and a subagent of A's that the server places in B's folder.
  for (const [folder, session] of [[folderA, "ses_b"], [folderB, "ses_a"], [folderB, "ses_a_child"], [folderA, "ses_unknown"], [folderA, "ses_a_child_in_b"], [folderB, "ses_a_child_in_b"]] as const) {
    assert.equal((await post("/context", { folder, session })).status, 403, `${session} as ${folder}`)
    assert.equal((await post("/pre", { folder, session, tool_name: "shell", tool_input: {} })).status, 403, `${session}'s call as ${folder}`)
  }

  // Calls go to the folder's own conversation's gate, with its own grant.
  const pre = await post("/pre", { folder: folderA, session: "ses_a_child", tool_name: "shell", tool_input: { command: "ls" } })
  assert.deepEqual(pre.body, { hookSpecificOutput: { additionalContext: "seen by Bearer GRANT-A" } })
  await post("/post", { folder: folderB, session: "ses_b", tool_name: "read", tool_input: { path: "x" } })
  // A shell's call, by either of its names, may be held for a build slot as its own server's plugin lets it; others not.
  await post("/pre", { folder: folderB, session: "ses_b", tool_name: "read", tool_input: { path: "x" } })
  await post("/pre", { folder: folderB, session: "ses_b", tool_name: "bash", tool_input: { command: "ls" } })
  assert.deepEqual(gated.map(({ path, token }) => [path, token]), [
    [`/calls/pre${buildWaitUrl("")}`, "Bearer GRANT-A"],
    ["/calls/post", "Bearer GRANT-B"],
    ["/calls/pre", "Bearer GRANT-B"],
    [`/calls/pre${buildWaitUrl("")}`, "Bearer GRANT-B"],
  ])
  assert.deepEqual(gated[0]!.body, { tool_name: "shell", tool_input: { command: "ls" } }, "the gate gets the call as a conversation's own plugin posts it")

  // A conversation without a gate: calls pass, as an ungated launch's do.
  const folderC = join(root, "c")
  places.set("ses_c", { directory: folderC })
  host.register(folderC, { env: {}, files: [] })
  host.adopt(folderC, "ses_c")
  assert.deepEqual((await post("/pre", { folder: folderC, session: "ses_c", tool_name: "shell", tool_input: {} })).body, {})

  // A configured gate that fails must be distinguishable from a successful check.
  gate.close()
  gate.closeAllConnections()
  assert.deepEqual((await post("/pre", { folder: folderA, session: "ses_a", tool_name: "shell", tool_input: {} })).body, { unavailable: true })

  // Once a conversation leaves its folder, nothing is answered for it, including its subagents' calls.
  host.release(folderA)
  assert.equal((await post("/env", { folder: folderA })).status, 403)
  assert.equal((await post("/pre", { folder: folderA, session: "ses_a_child", tool_name: "shell", tool_input: {} })).status, 403)
  assert.equal((await post("/env", { folder: folderB })).status, 200)

  // A closed server's token is refused; the listener ends with the last server.
  host.close()
  assert.equal((await post("/env", { folder: folderB })).status, 401)
  other.close()
  await assert.rejects(fetch(`${host.url}/env`, { method: "POST", signal: AbortSignal.timeout(2_000) }))

  // Malformed requests.
  const again = await relay.open(async () => undefined)
  const bad = await fetch(`${again.url}/env`, { method: "POST", headers: { authorization: `Bearer ${again.token}` }, body: "{" })
  assert.equal(bad.status, 400)
  assert.equal((await fetch(`${again.url}/env`, { headers: { authorization: `Bearer ${again.token}` } })).status, 404)
  again.close()
  console.log("opencode pool relay: ok")
} finally {
  await rm(root, { recursive: true, force: true })
}
