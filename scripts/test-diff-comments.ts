import "./lib/scratch-git.mjs"
import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { z } from "zod"
import { conversationCallId } from "@mako/host/contracts/conversation-calls"
import { gatewayAllows } from "@mako/host/contracts/gateway-allowed"
import { hostCallReplay } from "@mako/host/contracts/host-call-policy"
import type { DiffComment, DiffCommentOwner } from "@mako/host/contracts/diff-comments"
import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import { DiffComments, declareDiffCommentMethods, diffCommentTools, registerDiffCommentTools } from "@mako/host/git/diff-comments"
import { withHostClient } from "@mako/host/base/host-client"
import { startConversationMcp } from "@mako/host/tools/conversation-mcp"

/*
 * Diff comments both ways (`git/diff-comments.ts`): the host's store per conversation and folder, a window's writes
 * settled by their ids, a window's old notes adopted once, the routing to the host running a conversation, and the
 * `diff_comments` tool an agent lists, adds and resolves with, on a real repository through the `mako` server.
 */

const ContentSchema = z.array(z.object({ text: z.string() }))
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "mako-diff-comments-")))
const repo = join(scratch, "repo")
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" })
execFileSync("git", ["init", "-q", "-b", "main", repo])
git("config", "user.email", "test@example.com")
git("config", "user.name", "Test")
writeFileSync(join(repo, "a.ts"), "one\ntwo\nthree\n")
writeFileSync(join(repo, "same.ts"), "untouched\n")
git("add", ".")
git("commit", "-q", "-m", "start")
writeFileSync(join(repo, "a.ts"), "one\nTWO\nthree\nfour\n")

const events: HostEvent[] = []
let clock = 1_000
const root = join(scratch, "data", "diff-comments")
const store = new DiffComments({ root, emit: (event) => events.push(event), now: () => clock++ })
const anchor = { workspace: repo, path: "a.ts", line: 2, side: "additions" as const, code: "TWO" }

try {
  // A window's add is settled by its id: a repeat after a lost answer is the comment already kept.
  const owner = { conversation: "conv-1" }
  let listed = await store.write(owner, { op: "add", id: "w1", anchor, body: " Why upper case? " })
  assert.equal(listed.length, 1)
  assert.equal(listed[0]!.body, "Why upper case?", "kept trimmed")
  assert.deepEqual(listed[0]!.by, { kind: "person" })
  listed = await store.write(owner, { op: "add", id: "w1", anchor, body: "something else" })
  assert.equal(listed.length, 1, "the same id adds nothing")
  assert.equal(listed[0]!.body, "Why upper case?")
  assert.deepEqual(events.at(-1), { type: "diff-comments-changed", owner }, "windows hear of a change")
  const told = events.length
  await store.write(owner, { op: "add", id: "w1", anchor, body: "again" })
  assert.equal(events.length, told, "nothing written, nothing said")

  // A late receipt removes just the versions delivered, including after a restart and an edit back to the same body.
  const batch = { conversation: "batch" }
  const notes = ["a", "b", "c"].map(id => ({ id, body: "Original" }))
  for (const note of notes) await store.write(batch, { op: "add", ...note, anchor })
  await store.write(batch, { op: "edit", id: "b", body: "Revised" })
  await store.write(batch, { op: "edit", id: "b", body: "Original" })
  const reopened = new DiffComments({ root })
  const keptBatch = await reopened.write(batch, { op: "delivered", notes })
  assert.deepEqual(keptBatch.map(note => note.id), ["b"])
  assert.ok(keptBatch[0]?.editId)
  await reopened.write(batch, { op: "reply", id: "b", reply: { id: "reply", body: "Keep this discussion" } })
  assert.equal((await reopened.write(batch, { op: "delivered", notes: keptBatch })).length, 1)

  // The file is one per conversation, read again by a store that held nothing.
  const fresh = new DiffComments({ root })
  assert.equal((await fresh.list(owner))[0]!.id, "w1")
  assert.deepEqual(await fresh.list({ conversation: "other" }), [], "another conversation's are its own")

  // Resolve and reopen; a resolve of a resolved comment changes nothing but a new reply.
  listed = await store.write(owner, { op: "resolve", id: "w1", reply: { id: "r1", body: "Done" } })
  assert.ok(listed[0]!.resolved)
  assert.equal(listed[0]!.replies?.length, 1)
  listed = await store.write(owner, { op: "resolve", id: "w1", reply: { id: "r1", body: "Done" } })
  assert.equal(listed[0]!.replies?.length, 1, "a repeated reply is the same reply")
  listed = await store.write(owner, { op: "reopen", id: "w1" })
  assert.equal(listed[0]!.resolved, undefined)
  await assert.rejects(store.write(owner, { op: "edit", id: "missing", body: "x" }), /No comment missing/)
  await assert.rejects(store.write(owner, { op: "edit", id: "w1", body: "   " }), /needs words/)

  // A record that doesn't read is left out; the rest stay.
  const file = join(root, "c-conv-1.json")
  const kept = JSON.parse(readFileSync(file, "utf8"))
  kept.comments.push({ id: "broken" })
  writeFileSync(file, JSON.stringify(kept))
  assert.deepEqual((await new DiffComments({ root }).list(owner)).map((comment) => comment.id), ["w1"])

  // A window's old notes are adopted into the folder's list once, under their ids, however often they're handed over.
  const folder = { folder: repo }
  const old = [{ id: "c1", workspace: repo, path: "a.ts", line: 1, side: "additions" as const, body: "old note" }]
  await store.write(folder, { op: "adopt", comments: old })
  listed = await store.write(folder, { op: "adopt", comments: old })
  assert.equal(listed.length, 1, "a second window's adopt adds nothing")
  listed = await store.write(folder, { op: "remove", ids: ["c1"] })
  assert.equal(listed.length, 0)

  // Routing: a conversation's calls go to the host running it; a folder's stay here, and never through the gateway.
  assert.equal(conversationCallId("mako:diff-comments", [owner]), "conv-1")
  assert.equal(conversationCallId("mako:diff-comment-write", [owner, { op: "remove", ids: [] }]), "conv-1")
  assert.equal(conversationCallId("mako:diff-comments", [folder]), undefined)
  assert.ok(gatewayAllows("mako:diff-comments", "gateway:browser"))
  assert.equal(hostCallReplay("mako:diff-comments"), "read")
  assert.equal(hostCallReplay("mako:diff-comment-write"), "replay")
  let read: ((owner: DiffCommentOwner) => Promise<DiffComment[]>) | undefined
  const table = { handle: (channel: string, handler: (owner: DiffCommentOwner) => Promise<DiffComment[]>) => { if (channel === "mako:diff-comments") read = handler } }
  // SAFETY: a method table is `handle` to whoever declares on it; `mako:diff-comments` takes an owner and answers its comments.
  declareDiffCommentMethods(table as never, store)
  assert.ok(read, "declared")
  const reading = read
  await assert.rejects(withHostClient("gateway:browser", () => reading(folder)), /on its own device/)
  await assert.rejects(reading({ folder: "relative" }), /absolute path/)
  assert.equal((await withHostClient("gateway:browser", () => reading(owner))).length, 1, "a conversation's through the gateway")

  // The tool, through the `mako` server, as an agent calls it.
  const tools = diffCommentTools({
    comments: store,
    git: new Git(),
    cwd: () => repo,
    harness: () => "codex",
    place: async () => ({ folder: repo, repositories: [{ name: "repo", root: repo, startedFrom: null }] }),
  })
  const grants = await startConversationMcp({ authorizeAgent: () => {} }, async () => ({ content: [] }), [(server, id) => registerDiffCommentTools(server, tools, id)])
  const agent = new Client({ name: "diff-comments-test", version: "0" })
  try {
    const grant = grants.mint("binding", "conv-1")
    await agent.connect(new StreamableHTTPClientTransport(new URL(grant.makoUrl!), { requestInit: { headers: { Authorization: `Bearer ${grant.token}` } } }))
    const tool = (await agent.listTools()).tools.find((each) => each.name === "diff_comments")
    assert.ok(tool, "listed on the mako server")
    const call = async (args: Record<string, string | number>) => {
      const result = await agent.callTool({ name: "diff_comments", arguments: args })
      return { error: result.isError === true, text: ContentSchema.parse(result.content)[0]!.text }
    }
    let answer = await call({ action: "list" })
    assert.match(answer.text, /^1 open, 0 resolved\./)
    assert.match(answer.text, /\[w1\] a\.ts:2 · the person\n  > TWO\nWhy upper case\?/)

    answer = await call({ action: "add", path: "a.ts", line: 4, body: "New line needs a test." })
    assert.equal(answer.error, false, answer.text)
    const added = (await store.list({ conversation: "conv-1" })).find((comment) => comment.body === "New line needs a test.")!
    assert.deepEqual(added.by, { kind: "agent", harness: "codex" })
    assert.equal(added.code, "four", "the line's code is read from the checkout")
    assert.equal(added.workspace, repo)

    answer = await call({ action: "add", path: join(repo, "a.ts"), line: 2, side: "deletions", body: "Was lower case." })
    assert.equal(answer.error, false, answer.text)
    assert.equal((await store.list({ conversation: "conv-1" })).find((comment) => comment.side === "deletions")!.code, "two", "a removed line is read from HEAD")

    answer = await call({ action: "add", path: "same.ts", line: 1, body: "x" })
    assert.ok(answer.error && /has no changes in this checkout/.test(answer.text), "a file outside the diff is refused")
    answer = await call({ action: "add", path: "a.ts", line: 9, body: "x" })
    assert.ok(answer.error && /has 4 lines/.test(answer.text), "a line past the end is refused")
    answer = await call({ action: "add", path: "../elsewhere.ts", line: 1, body: "x" })
    assert.ok(answer.error && /isn't in this Thread's repository/.test(answer.text))
    answer = await call({ action: "add", path: "a.ts" })
    assert.ok(answer.error && /needs path, line and body/.test(answer.text))

    answer = await call({ action: "resolve", id: "w1", reply: "Kept upper case: it's a constant." })
    assert.equal(answer.error, false, answer.text)
    const resolved = (await store.list({ conversation: "conv-1" })).find((comment) => comment.id === "w1")!
    assert.deepEqual(resolved.resolved?.by, { kind: "agent", harness: "codex" })
    assert.equal(resolved.replies?.at(-1)?.body, "Kept upper case: it's a constant.")
    answer = await call({ action: "list" })
    assert.match(answer.text, /^2 open, 1 resolved\./)
    assert.ok(answer.text.indexOf("[w1]") > answer.text.indexOf("New line needs a test."), "open first")
    assert.match(answer.text, /resolved by codex/)
    answer = await call({ action: "resolve", id: "nope" })
    assert.ok(answer.error && /No comment nope/.test(answer.text))
  } finally {
    await agent.close()
    grants.close()
  }
  console.log("diff comments: store, routing, adoption and the diff_comments tool hold")
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
