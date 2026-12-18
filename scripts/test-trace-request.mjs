import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("./trace-request.mjs", import.meta.url))
const trace = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" })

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
