import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { mkdtemp, open, readdir, rm, truncate, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { fileSha256 } from "@mako/host/base/file-hash"
import { hashPromptSource } from "@mako/host/base/prompt-file"
import { withHostClient } from "@mako/host/base/host-client"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { AdmissionRefusedError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { hostCallInput } from "@mako/host/contracts/host-operations"
import { INLINE_PROMPT_BYTES, PROMPT_CHUNK, PROMPT_FILE_BYTES } from "@mako/host/contracts/prompt-attachments"
import { encodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { PromptUploads } from "@mako/host/control/prompt-uploads"
import { LiveAssets, promptFingerprint } from "@mako/host/conversations/live-assets"
import { promptArgs } from "@mako/host/conversations/move-messages"
import { PARTS_IN_FLIGHT, type UploadCall } from "@mako/host/conversations/prompt-files"
import { remotePromptArgs } from "@mako/host/conversations/remote-prompt"
import { openConfined } from "@mako/host/workspaces/confined-read"
import { writeMessage } from "@mako/sessions/context-wire"

const root = await mkdtemp(join(tmpdir(), "prompt-upload-"))
const inputs = new HostCallInputs()
const client = "gateway:desktop:sender"
const name = "report.png"
const staged = await mkdtemp(join(root, "staged-"))
const path = join(staged, "abc-123-" + name)
const size = 21 * 1024 * 1024 + 19
const file = { name, path, size, mimeType: "image/png" }
const words = (path: string) => writeMessage({ body: "Inspect", items: [{ n: 1, kind: "file", attrs: { name, path }, body: "Saved at " + path }] })
const id = randomUUID()
const key = randomUUID()
const args = [id, key, words(path), [file]]
const owner = join(root, "device")
let assets = new LiveAssets(owner)
const offsets: number[] = []
let drop = true
let largest = 0
let peak = 0
const deliver: UploadCall = async (channel, args) => {
  const wire = hostCallInput(args, false).text
  largest = Math.max(largest, Buffer.byteLength(wire))
  assert.ok(!wire.includes(root) && largest < INLINE_PROMPT_BYTES)
  const [input] = inputs.of(channel).parse(args)
  const reply = await withHostClient(client, () => assets.upload(input))
  peak = Math.max(peak, process.memoryUsage.rss())
  if (input.kind === "part") {
    offsets.push(input.offset)
    if (drop) throw new RuntimeDisconnectedError(true)
  }
  return encodeRuntimeValue(reply)
}
const prepare = () => remotePromptArgs(inputs, "mako:live-prompt", args, staged, deliver)
try {
  const output = await open(path, "wx")
  try {
    // Distinct ranges catch a repeated first or last piece without allocating the whole file.
    for (let at = 0; at < size; at += PROMPT_CHUNK)
      await output.write(Buffer.alloc(Math.min(PROMPT_CHUNK, size - at), at / PROMPT_CHUNK))
  } finally { await output.close() }
  const hash = await fileSha256(path)
  const low = new PromptUploads(join(root, "low"), async () => ({ free: 1, block: 4096 }))
  const one = createHash("sha256").update("a").digest("hex")
  const plan = { kind: "plan" as const, digest: one, hashes: [one], size: 1 }
  await withHostClient(client, async () => {
    await assert.rejects(low.receive(plan), /more space/)
    await assert.rejects(assets.upload({ ...plan, size: PROMPT_FILE_BYTES + 1 }))
    assert.deepEqual((await readdir(root)).sort(), ["low", basename(staged)])
    const part = { kind: "part" as const, digest: one, offset: 0, data: "YQ==" }
    const finish = { kind: "finish" as const, digest: one }
    await assets.upload(plan)
    await assert.rejects(assets.upload({ kind: "part", digest: one, offset: 0, data: "Yg==" }), AdmissionRefusedError)
    await assert.rejects(assets.upload(finish), AdmissionRefusedError)
    // Distinct connections to the same owner may overlap or lose a reply after another connection finished.
    await Promise.all([assets.upload(plan), assets.upload(plan)])
    await Promise.all([assets.upload(part), assets.upload(part)])
    await Promise.all([assets.upload(finish), assets.upload(finish), assets.upload(part)])
    await assert.rejects(assets.upload({ ...part, data: "Yg==" }), AdmissionRefusedError)
  })
  await assert.rejects(withHostClient("gateway:runtime:machine", () => assets.upload(plan)), AdmissionRefusedError)
  await assert.rejects(prepare(), error => error instanceof RuntimeDisconnectedError && !error.unconfirmed)
  // The pieces already on their way when the first reply was lost each arrived; no new one started after it.
  const first = Array.from({ length: PARTS_IN_FLIGHT }, (_, index) => index * PROMPT_CHUNK)
  assert.deepEqual([...offsets].sort((a, b) => a - b), first)
  drop = false
  assets = new LiveAssets(owner)
  const baseline = process.memoryUsage.rss()
  peak = baseline
  const portable = await prepare()
  const [, , text, files] = inputs.of("mako:live-prompt").parse(portable)
  assert.equal(text, words("mako:attachment:1"))
  assert.ok(files && files[0]?.upload === hash && !files[0].data && !files[0].path)
  assert.ok(JSON.stringify(portable).length < 1024)
  const resumed = offsets.slice(PARTS_IN_FLIGHT)
  assert.equal(offsets.length, Math.ceil(size / PROMPT_CHUNK))
  assert.ok(!resumed.some(offset => first.includes(offset)), "the verified ranges survived the lost replies and receiver restart")
  console.log(JSON.stringify({ fileBytes: size, largestCallBytes: largest, parts: offsets.length, promptBytes: Buffer.byteLength(JSON.stringify(portable)), baselineRSS: baseline, peakSampledRSS: peak }))
  offsets.length = 0
  await withHostClient("gateway:desktop:another", async () => {
    await assets.hold(key, files)
    assert.throws(() => assets.retainPrompt(files, key), AdmissionRefusedError)
  })
  const retained = await withHostClient(client, async () => {
    await assets.hold(key, files)
    return assets.retainPrompt(files, key)
  })
  const saved = retained[0]?.path
  assert.ok(saved && !retained[0]?.upload && !retained[0]?.data)
  assert.equal(await fileSha256(saved), hash)
  assert.equal((await assets.forDriver(retained)).files[0]?.path, saved)
  const preview = await openConfined(saved, [], async () => async held => {
    const result = await assets.readRetained(retained[0]!, PROMPT_FILE_BYTES, held)
    return Buffer.isBuffer(result) ? result : undefined
  })
  assert.ok(preview)
  try { assert.equal(preview.bytes?.length, 2_000_000) } finally { await preview.handle.close() }
  assert.deepEqual(await prepare(), portable, "the retry has identical content")
  assert.deepEqual(offsets, [], "a repeated send verifies the finished upload without another payload")
  const change = { kind: "edit", text: words(saved), attachments: [retained[0], file] }
  const edit = await remotePromptArgs(inputs, "mako:live-edit-queued", [id, { requestId: key, expectedText: words(saved), change }], staged, deliver)
  const command = inputs.of("mako:live-edit-queued").parse(edit)[1]
  assert.ok(command.change.kind === "edit" && command.change.attachments)
  const edited = command.change.attachments
  await withHostClient(client, async () => {
    await assets.hold(key, edited, retained)
    assert.deepEqual(assets.retainPrompt(edited, key), [...retained, ...retained])
    await assert.rejects(assets.hold(key, edited, []), AdmissionRefusedError)
  })
  const steer = await remotePromptArgs(inputs, "mako:live-action", [id, { kind: "steer", id: randomUUID(), requestId: key, text: words(path), attachments: [file] }], staged, deliver)
  assert.ok(JSON.stringify(steer).includes(hash) && !JSON.stringify(steer).includes(root))
  const source = assets
  const prompt = { id: key, text: words(saved), attachments: retained, assets: source }
  for (const device of [false, true]) {
    assets = new LiveAssets(join(root, device ? "other-device" : "sandbox"))
    const moved = await promptArgs(id, prompt, { upload: deliver, device })
    const [, , message, arrived] = inputs.of("mako:live-prompt").parse(moved)
    assert.ok(arrived)
    assert.equal(promptFingerprint(message, arrived), promptFingerprint(text, files))
    await withHostClient(client, async () => {
      await assets.hold(key, arrived)
      const there = assets.retainPrompt(arrived, key)
      assert.equal(await fileSha256(there[0]!.path!), hash)
    })
  }
  // Two different Threads attach the same content. Each message has its own receipt, path and ID.
  const bytes = Buffer.alloc(800_000, 42)
  const shared = createHash("sha256").update(bytes).digest("hex")
  const paths = [join(staged, "abc-1-file.bin"), join(staged, "abc-2-file.bin")]
  for (const source of paths) await writeFile(source, bytes)
  for (const cold of [true, false]) {
    offsets.length = 0
    const requests = paths.map(path => ({ path, conversation: randomUUID(), request: randomUUID() }))
    const prepared = await Promise.all(requests.map(({ path, conversation, request }) =>
      remotePromptArgs(inputs, "mako:live-prompt", [conversation, request, "read", [
        { path, name: "file.bin", mimeType: "application/octet-stream", size: bytes.length },
      ]], staged, deliver)))
    // Pieces travel several at once, so they arrive in any order; each goes once.
    assert.deepEqual([...offsets].sort((a, b) => a - b), cold ? [0, PROMPT_CHUNK, 2 * PROMPT_CHUNK] : [])
    const results = await withHostClient(client, () => Promise.all(prepared.map(async (args, index) => {
      const [conversation, request, , files] = inputs.of("mako:live-prompt").parse(args)
      assert.equal(conversation, requests[index]!.conversation)
      assert.equal(request, requests[index]!.request)
      assert.ok(files && files[0]?.upload === shared)
      await assets.hold(request, files)
      const [kept] = assets.retainPrompt(files, request)
      assert.ok(kept?.path)
      return kept.path
    })))
    assert.equal(results[0], results[1])
    assert.equal(await fileSha256(results[0]!), shared)
  }
  console.log("PASS concurrent distinct Threads and staged paths, one cold payload, zero warm parts, both retained")
  await truncate(saved, 1)
  await assert.rejects(promptArgs(id, prompt, { upload: deliver }), AdmissionRefusedError)
  await writeFile(path, "changed")
  await assert.rejects(prepare(), AdmissionRefusedError)
  await truncate(path, PROMPT_FILE_BYTES + 1)
  file.size = PROMPT_FILE_BYTES + 1
  const sent = offsets.length
  await assert.rejects(prepare(), /too large/)
  assert.equal(offsets.length, sent, "an oversized source never sends a piece")
  console.log("PASS large prompt, lost range reply, restart, capacity, integrity, caller isolation, edit, steer, preview and both moves")

  // A file is hashed through one piece's room, read into again and again, never a new one a piece.
  const rooms = new Set<Buffer | undefined>()
  const whole = Buffer.from(Array.from({ length: PROMPT_CHUNK * 3 + 5 }, (_, at) => at % 251))
  const hashed = await hashPromptSource(async (offset, length, into) => {
    rooms.add(into)
    assert.ok(into && into.length >= length, "room enough for the piece")
    whole.copy(into, 0, offset, offset + length)
    return into.subarray(0, length)
  }, whole.length, { pieces: true })
  assert.equal(rooms.size, 1, "one room for every piece")
  assert.equal(hashed.digest, createHash("sha256").update(whole).digest("hex"), "and the file hashes as it is")
  assert.equal(hashed.hashes.length, 4)
  console.log("PASS hashing reads every piece into the same room")
} finally {
  await rm(root, { recursive: true, force: true })
}
