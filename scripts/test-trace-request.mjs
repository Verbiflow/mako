import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { withHostClient } from "@mako/host/base/host-client"
import { keepHostLog, openHostLog } from "@mako/host/base/host-log"
import { WorkspaceLog } from "@mako/host/base/workspace-log"
import { PageAttempt, ReadingDiagnostics } from "@mako/host/conversations/peer-reading-diagnostics"

const script = fileURLToPath(new URL("./trace-request.mjs", import.meta.url))
const trace = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" })

test("the trace understands the actual workspace and history decision logs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "decisions-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const log = openHostLog(join(dir, "host.log"))
  const stop = keepHostLog(log)
  const request = randomUUID()
  const job = { row: { busy: true } }
  const page = new PageAttempt(job, "head", 42)
  try {
    withHostClient("app", () => new WorkspaceLog().note("worktree-snapshot", "placement", "refused", "shared-place"), false, request)
    const diagnostics = new ReadingDiagnostics()
    diagnostics.dispatch(job, page, "head", { heads: 3, earlier: 1, missed: 0, renewed: 0, headsRead: 2 })
    Object.assign(page.stats, { previousPages: 2, pages: 1, entries: 80, revisionChanged: true, sameHead: true, complete: false })
    page.stored()
    diagnostics.finish(job, page)
  } finally {
    stop()
    await log.flush()
  }
  const workspace = trace(request, log.path)
  assert.equal(workspace.status, 0)
  assert.match(workspace.stdout, /op=worktree-snapshot stage=placement outcome=refused reason=shared-place/)
  const history = trace(page.correlationId, log.path)
  assert.equal(history.status, 0)
  assert.equal(history.stdout.trim().split("\n").length, 2)
  assert.match(history.stdout, /stage=dispatched page=head turn=head .*queueMs=42/)
  assert.match(history.stdout, /stage=stored outcome=saved page=head complete=false sameHead=true revisionChanged=true .*pages=1 entries=80 .*previousPages=2/)
  assert.doesNotMatch(history.stdout, /trace=|correlationId=/)
})

test("one correlation across two hosts and a relay excludes unrelated and free-form data", async t => {
  const dir = await mkdtemp(join(tmpdir(), "request-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const id = randomUUID()
  const other = randomUUID()
  const viewer = join(dir, "private-viewer.log")
  const owner = join(dir, "private-owner.log")
  const relay = join(dir, "private-relay.jsonl")
  const at = "2026-01-01T00:00:00."
  await writeFile(viewer, [
    `${at}009Z info  gateway-client operation op=host.live-read correlationId=${id} ms=9 outcome=ok`,
    `${at}000Z warn  gateway-client failed error="private correlationId=${id} reason=offline" correlationId=${other}`,
    `${at}000Z warn  gateway-client failed error="private correlationId=${id} reason=offline"`,
    `${at}000Z warn  gateway-client failed correlationId=${id}extra`,
  ].join("\n"))
  await writeFile(owner, `${at}005Z info  peer-reading private stage=received correlationId=${id} entries=80 path=/private`)
  await writeFile(relay, [
    `{"correlationId":"${id}"`,
    JSON.stringify({ at: at + "002Z", correlationId: id, stage: "dispatched", reason: "private", service: "mako-gateway", attempt: 1 }),
    JSON.stringify({ correlationId: id, stage: "private", msg: "private", op: "host.private",
      at: "private", attempt: [3], ms: -1, pages: false, entries: "12 private", elapsedMs: 4 }),
  ].join("\n"))
  const result = trace(id, viewer, relay, owner)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, "")
  assert.deepEqual(result.stdout.trim().split("\n"), [
    at + "002Z input=2 service=mako-gateway stage=dispatched attempt=1",
    at + "005Z input=3 level=info scope=peer-reading stage=received entries=80",
    at + "009Z input=1 level=info scope=gateway-client op=host.live-read outcome=ok ms=9",
    "undated input=2 elapsedMs=4",
  ])
  assert.equal(trace(randomUUID(), viewer).status, 1)
  const missing = trace(id, viewer, join(dir, "private-missing"))
  assert.equal(missing.status, 2)
  assert.doesNotMatch(missing.stderr, /private/)
  assert.equal(trace("private", viewer).status, 2)
  await writeFile(relay, (JSON.stringify({ correlationId: id }) + "\n").repeat(1002))
  const bounded = trace(id, relay)
  assert.equal(bounded.stdout.trim().split("\n").length, 1000)
  assert.match(bounded.stderr, /Omitted 2 /)
})
