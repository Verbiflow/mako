import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { z } from "zod"
import { encodeRecordPush, type PackedChunk, type RecordBundle } from "@mako/protocol/records"
import { RecordsStandIn } from "./lib/records-stand-in.ts"

/**
 * The records stand-in keeps each device's records apart, as the account does: one device's chunks and sessions are
 * not another's, so each device's uploads in a bench are its own. Without `marks` it doesn't read a chunk's bytes, and
 * still keeps what it's sent. `npx tsx --tsconfig tsconfig.scripts.json scripts/test-records-stand-in.ts`
 */

const chunk = (text: string): PackedChunk => {
  const body = new TextEncoder().encode(text)
  return { hash: createHash("sha256").update(body).digest("hex"), codec: 0, size: body.length, body }
}
const bundle = (nativeId: string, chunks: readonly PackedChunk[]): RecordBundle => ({
  harness: "codex",
  nativeId,
  layout: { home: "/Users/someone", roots: {}, paths: {} },
  marks: {},
  units: [{
    key: "file:s.jsonl", role: "file", path: "codex:sessions/s.jsonl", places: null,
    versions: [{ seq: 0, kind: "append", at: 0, size: 4, digest: null, tail: null, chunks: chunks.map((each) => each.hash).join(""), detail: null, writer: null, writerSource: null }],
  }],
})

const MissingSchema = z.object({ missing: z.array(z.string()) })
const ListedSchema = z.object({ sessions: z.array(z.object({ nativeId: z.string() }).loose()) })

async function check(marks: boolean): Promise<void> {
  const stand = new RecordsStandIn(0, 0, { marks })
  await stand.start()
  try {
    const first = stand.links("d-first").originals.base
    const second = stand.links("d-second").originals.base
    const said = chunk("a line mk7x")
    const push = (base: string) => fetch(`${base}/sessions/with-chunks`, { method: "POST", body: encodeRecordPush(bundle("s1", [said]), [said]) })
    const missing = async (base: string) => MissingSchema.parse(await (await fetch(`${base}/chunks/missing`, { method: "POST", body: JSON.stringify({ hashes: [said.hash] }) })).json())
    const listed = async (base: string) => ListedSchema.parse(await (await fetch(`${base}/sessions`)).json())

    assert.equal((await push(first)).status, 200)
    assert.deepEqual(await missing(second), { missing: [said.hash] }, "a chunk one device sent is not another's")
    assert.deepEqual(await listed(second), { sessions: [] }, "one device's sessions aren't listed for another")
    assert.equal(stand.units("originals", "s1", "d-second"), 0, "nor held for it")
    assert.equal(stand.units("originals", "s1", "d-first"), 1)

    assert.equal((await push(second)).status, 200)
    assert.equal(stand.units("originals", "s1", "d-second"), 1)
    assert.deepEqual(stand.tally("d-second").resent, { chunks: 0, bytes: 0 }, "the second device's chunk was new to its records")
    assert.equal((await push(first)).status, 200)
    assert.deepEqual(stand.tally("d-first").resent, { chunks: 1, bytes: said.body.length }, "the first device sent its own chunk again")
    assert.deepEqual(stand.pushes, { originals: 3, copies: 0 }, "pushes add up across devices")
    assert.deepEqual([stand.tally("d-first").pushes.originals, stand.tally("d-second").pushes.originals], [2, 1])
    assert.equal(stand.arrived.originals.has(7), marks, marks ? "it reads marks from the chunks" : "without marks it doesn't read the chunks")
  } finally {
    stand.server?.close()
  }
}

await check(true)
await check(false)
process.stdout.write("records stand-in: each device's records are its own; without marks it keeps them unread\n")
