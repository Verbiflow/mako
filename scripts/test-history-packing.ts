import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { test } from "node:test"
import { z } from "zod"
import { Payload, PROTOCOL_VERSION, type ClientSession, type Operation, type Reply } from "@mako/protocol"
import { LiveHistoryChunkSchema, LiveHistoryReadSchema, type LiveHistoryChunk, type LiveHistoryRead } from "../packages/host/src/contracts/live-history.js"
import { decodeRuntimeArgs } from "../packages/host/src/contracts/runtime.js"
import { gatewayHostCalls } from "../packages/host/src/transport/gateway-client.js"
import { dictionaries, HistoryBases, historyKey, packHistoryChunk, PackedHistoryError, sha256, unpackedRead } from "../packages/host/src/transport/history-packing.js"

// Words drawn from a fixed generator, so a page is as varied as a transcript and every run is the same.
let seed = 7
const word = () => {
  seed = (seed * 1103515245 + 12345) % 2 ** 31
  return ["the", "host", "reads", "a", "page", "of", "tool", "calls", "and", "answers", "with", "diff", "file", "test", "passes"][seed % 15]! + (seed % 97)
}
const entry = (index: number) => ({ type: "text", id: `entry-${index}`, at: 1_797_000_000_000 + index * 1_000, text: Array.from({ length: 300 }, word).join(" ") })
const entries = Array.from({ length: 120 }, (_, index) => entry(index))

/** A newest page of 64 entries ending at `end`, as an owner frames it. */
const page = (end: number, record = randomUUID()): LiveHistoryChunk => {
  const data = JSON.stringify({ blocks: entries.slice(end - 64, end) })
  return { record, offset: 0, total: data.length, data, next: null }
}

type Owner = { packs: boolean; bases: HistoryBases; reads: LiveHistoryRead[]; sent: number[]; frame(input: LiveHistoryRead): LiveHistoryChunk }

const CallInput = z.object({ args: z.array(z.union([z.object({ kind: z.literal("absent") }), z.object({ kind: z.literal("value"), value: z.unknown() })])) })
const HistoryCall = z.tuple([z.string(), LiveHistoryReadSchema])

/** A session as the host's account makes one: its calls answered by `answer`, its history bases its own. */
function session(answer: (operation: Operation) => Reply): ClientSession & { historyBases: HistoryBases } {
  return {
    call: async (operation) => answer(operation),
    subscribe: () => assert.fail("no subscriptions here"),
    watch: () => assert.fail("no media here"),
    historyBases: new HistoryBases(),
  }
}

/** A host session whose calls an owner in this process answers, as the gateway carries them: text both ways. */
function sessionTo(owner: Owner) {
  return session((operation) => {
      const [conversation, parsed] = HistoryCall.parse(decodeRuntimeArgs(CallInput.parse(operation.input.decode()).args))
      owner.reads.push(parsed)
      // An owner from before packing reads the request through its own schema, which drops the hint.
      const { input, pack } = owner.packs ? unpackedRead(parsed) : { input: unpackedRead(parsed).input, pack: undefined }
      const frame = owner.frame(input)
      const answer = pack ? packHistoryChunk(frame, input, pack, historyKey("gateway:desktop:reader", conversation, input), owner.bases) : frame
      const text = JSON.stringify(answer)
      owner.sent.push(Buffer.byteLength(text))
      return { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.encoded(text) }
  })
}

function owner(packs: boolean, frames: (input: LiveHistoryRead) => LiveHistoryChunk): Owner {
  return { packs, bases: new HistoryBases(undefined, 3), reads: [], sent: [], frame: frames }
}

const calls = (reached: ClientSession & { historyBases?: HistoryBases }) => gatewayHostCalls(reached, { runtimeId: `d-${randomUUID()}`, passive: true, actor: { kind: "client", client: "desktop", deviceId: randomUUID() } })

async function read(client: ReturnType<typeof calls>, conversation: string, input: LiveHistoryRead): Promise<LiveHistoryChunk> {
  const value = await client.call("mako:live-read", [conversation, input])(1)
  return LiveHistoryChunkSchema.parse(JSON.parse(value ?? "null"))
}

const head: LiveHistoryRead = { kind: "snapshot", passive: "peer" }

test("a busy Thread's next newest page crosses as what changed, and reads as the owner framed it", async () => {
  let end = 64
  const frames = new Map<number, LiveHistoryChunk>()
  const host = owner(true, () => {
    const frame = page(end)
    frames.set(end, frame)
    return frame
  })
  const client = calls(sessionTo(host))
  const first = await read(client, "c1", head)
  assert.deepEqual(first, frames.get(64))
  assert.equal(host.reads[0]!.kind === "snapshot" && host.reads[0]!.pack?.base, undefined, "nothing held yet, so no base is named")
  const plainBytes = Buffer.byteLength(JSON.stringify(frames.get(64)))
  assert.ok(host.sent[0]! < plainBytes / 2, `the first page is compressed (${host.sent[0]} of ${plainBytes})`)

  end = 67
  const second = await read(client, "c1", head)
  assert.deepEqual(second, frames.get(67))
  const asked = host.reads[1]!
  if (dictionaries) {
    assert.equal(asked.kind === "snapshot" && asked.pack?.base, sha256(Buffer.from(frames.get(64)!.data)))
    assert.ok(host.sent[1]! * 15 < plainBytes, `a page three entries on crosses as about those entries (${host.sent[1]} of ${plainBytes})`)
  }
})

test("a session without history bases (a browser's) asks plain", async () => {
  const frame = page(80)
  const host = owner(true, () => frame)
  const { historyBases: _bases, ...plain } = sessionTo(host)
  assert.deepEqual(await read(calls(plain), "c6", head), frame)
  assert.equal(host.reads[0]!.kind === "snapshot" && host.reads[0]!.pack, undefined)
})

test("an owner from before packing answers plain, and the reader takes it as it always did", async () => {
  const frame = page(80)
  const host = owner(false, () => frame)
  const client = calls(sessionTo(host))
  assert.deepEqual(await read(client, "c2", head), frame)
  assert.deepEqual(await read(client, "c2", head), frame)
  assert.equal(host.sent[1], Buffer.byteLength(JSON.stringify(frame)))
})

test("a reader from before packing asks without the hint, which the owner's handler answers with its frame as it is", () => {
  const { input, pack } = unpackedRead({ kind: "snapshot", passive: "peer" })
  assert.equal(pack, undefined)
  assert.deepEqual(input, { kind: "snapshot", passive: "peer" })
})

test("an owner that lost the reader's base (a restart) packs plain, and the reader still reads it", async () => {
  let end = 70
  const host = owner(true, () => page(end, "00000000-0000-4000-8000-000000000001"))
  const client = calls(sessionTo(host))
  await read(client, "c3", head)
  host.bases.clear()
  end = 72
  const after = await read(client, "c3", head)
  assert.equal(after.data, page(72).data)
})

test("a later part of a long answer is compressed without a base", async () => {
  const data = page(100).data
  const host = owner(true, (input) => ({ record: "r", offset: input.kind === "part" ? input.offset : 0, total: data.length, data, next: null }))
  const client = calls(sessionTo(host))
  const part = await read(client, "c4", { kind: "part", record: randomUUID(), offset: 5 })
  assert.equal(part.data, data)
  assert.equal(host.reads[0]!.kind === "part" && host.reads[0]!.pack?.base, undefined)
  assert.ok(host.sent[0]! < Buffer.byteLength(data) / 2)
})

test("a packed frame that doesn't match what its owner said is refused, never shown", async () => {
  const frame = page(64)
  const client = calls(session((operation) => {
    const packed = packHistoryChunk(frame, head, { zstd: 1 }, "k", new HistoryBases())
    assert.ok(packed.packed, "a page this size is packed")
    const text = JSON.stringify({ ...packed, packed: { sha: "0".repeat(64) } })
    return { v: PROTOCOL_VERSION, id: operation.id, ok: true, value: Payload.encoded(text) }
  }))
  await assert.rejects(read(client, "c5", head), PackedHistoryError)
})

test("small answers go as they are", () => {
  const frame: LiveHistoryChunk = { record: "r", offset: 0, data: "{\"kind\":\"unchanged\"}", next: null }
  assert.equal(packHistoryChunk(frame, head, { zstd: 1 }, "k", new HistoryBases()), frame)
})

test("bases are bounded by bytes and by reader", () => {
  const bases = new HistoryBases(64 * 1024, 2)
  const pages = [64, 70, 80, 90].map((end) => Buffer.from(page(end).data))
  pages.forEach((data, index) => bases.put("same", `sha${index}`, data))
  assert.equal(bases.get("same", "sha0"), undefined, "a reader's oldest page goes past its two")
  assert.ok(bases.get("same", "sha3")?.equals(pages[3]!))
  for (let index = 0; index < 40; index++) bases.put(`reader${index}`, "sha", pages[index % 4]!)
  assert.ok(bases.bytes <= 64 * 1024, `kept ${bases.bytes} bytes`)
  assert.equal(bases.get("reader0", "sha"), undefined, "the least recently used reader goes first")
})
