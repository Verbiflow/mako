import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withHostClient } from "@mako/host/base/host-client"
import { AdmissionRefusedError } from "@mako/host/contracts/host-connection"
import { promptArgs, waitingOperations } from "@mako/host/conversations/move-messages"
import { LiveAssets, wholeField } from "@mako/host/conversations/live-assets"

/**
 * A call's field past the wire's preview limit goes out as its start and an
 * attachment holding all of it; `wholeField` reads it back whole from that
 * attachment, which is what `check-streams.ts` compares with the harness's
 * stream. A Devin `rg` of 65k characters once failed the check as "only the
 * stream" against Mako's preview.
 */

const root = mkdtempSync(join(tmpdir(), "mako-live-assets-"))
try {
  const assets = new LiveAssets(root)
  const output = Array.from({ length: 4_000 }, (_, line) => `src/file-${line}.ts:${line}: flag = ${line}`).join("\n")
  assert.ok(output.length > 64_000)
  const [sent] = assets.prepare({ kind: "tool", id: "call-1", title: "rg flag", status: "completed", input: "rg flag", output })
  assert.ok(sent?.kind === "tool" && sent.output !== undefined)
  assert.match(sent.output, /\[Preview shortened\. The complete output is attached as call-1-output\.txt\.\]$/u)
  const read = (path: string) => { try { return readFileSync(path, "utf8") } catch { return null } }
  assert.deepEqual(wholeField(sent.output, sent.attachments, read), { text: output, attachment: "call-1-output.txt" }, "the output reads back whole from its attachment")
  assert.deepEqual(wholeField("rg flag", sent.attachments, read), { text: "rg flag" }, "a field that wasn't shortened is as it was")
  assert.deepEqual(wholeField(sent.output, [], read), { text: sent.output }, "without its attachment the preview stays")
  rmSync(root, { recursive: true, force: true })
  assert.deepEqual(wholeField(sent.output, sent.attachments, read), { text: sent.output }, "with its file gone the preview stays")
  console.log("PASS: a shortened call field reads back whole from the attachment its preview names, and stays a preview without it")
} finally {
  rmSync(root, { recursive: true, force: true })
}

/**
 * A file an agent names is copied into Mako's store; one that is gone or can't be read is an attachment Mako
 * can't show, never a throw, which would read as a conversation Mako can't save and stop the agent's turn. A
 * prompt's attachment Mako can't read still refuses the prompt, saying why.
 */
const store = mkdtempSync(join(tmpdir(), "mako-live-assets-"))
try {
  const assets = new LiveAssets(join(store, "assets"))
  const input = { name: "keep.txt", mimeType: "text/plain", path: join(store, "keep.txt") }
  writeFileSync(input.path, "original")
  await assets.hold("queue", [input])
  const [retained] = assets.retainPrompt([input], "queue")
  assert.ok(retained?.path)
  const prompt = { id: "queue", text: "message", attachments: [retained], assets }
  await assert.rejects(promptArgs("c", { ...prompt, assets: undefined }), /unavailable/, "a snapshot alone grants no read")
  await assert.rejects(promptArgs("c", { ...prompt, attachments: [input] }), /unavailable/, "a stale file outside the store")
  await withHostClient("gateway:client:desktop", async () => {
    await assert.rejects(assets.hold("remote", [input]), AdmissionRefusedError)
    assert.throws(() => assets.retainPrompt([input]), AdmissionRefusedError)
    const data = Buffer.from("supplied").toString("base64")
    const [inline] = assets.retainPrompt([{ ...input, data }])
    assert.ok(inline?.path)
    assert.equal(inline.data, undefined)
    const [image] = assets.retainPrompt([{ name: "tiny.png", mimeType: "image/png", data }])
    assert.ok(image?.inlineImage && image.path && !image.data)
    assert.equal((await assets.forDriver([image])).files[0]?.data, data)
    assert.equal(image.data, undefined, "only the harness call has bytes")
    writeFileSync(image.path, "tampered")
    const changed = { files: [], unattached: ["tiny.png (its saved copy changed or is gone)"] }
    assert.deepEqual(await assets.forDriver([image]), changed, "a changed picture is left out and named, never sent")
    assert.deepEqual(await assets.forDriver([{ ...image, path: input.path }]), changed, "a path outside the store sends nothing")
    const old = { ...input, data }
    assert.deepEqual(await assets.forDriver([old]), { files: [old], unattached: [] }, "legacy inline rows need no file read")
    assert.equal(readFileSync(inline.path, "utf8"), "supplied")
  })
  const other = new LiveAssets(join(store, "other"))
  await assert.rejects(promptArgs("c", { ...prompt, assets: other }), /unavailable/, "another owner's retained path grants no access")
  const link = { ...input, path: join(store, "link.txt") }
  symlinkSync(input.path, link.path)
  await assets.hold("linked", [link])
  assert.throws(() => assets.retainPrompt([link], "linked"), AdmissionRefusedError)
  const [legacy] = assets.retainPrompt([input])
  assert.ok(legacy)
  await assert.rejects(promptArgs("c", { ...prompt, attachments: [legacy] }), /unavailable/, "a legacy path has no digest")
  writeFileSync(retained.path, "modified")
  await assert.rejects(promptArgs("c", prompt), /unavailable/, "a same-size replacement cannot change the admitted bytes")
  rmSync(retained.path)
  symlinkSync(input.path, retained.path)
  await assert.rejects(promptArgs("c", prompt), /unavailable/, "even a link to identical bytes is refused")
  const data = Buffer.alloc(900).toString("base64")
  const inline = { ...input, data, size: 1 }
  await promptArgs("c", { ...prompt, attachments: [inline] }, { budget: 2300 })
  await assert.rejects(promptArgs("c", { ...prompt, attachments: [inline, inline] }, { budget: 2300 }), /too large/, "base64 and metadata count together")
  const large = { ...input, data: Buffer.alloc(800 * 1024).toString("base64") }
  const narrow = { ...prompt, attachments: [large] }
  await promptArgs("c", narrow)
  await assert.rejects(promptArgs("c", { ...narrow, text: "🌊" }), /too large/, "the whole stored string can be wide")
  const pair = { ...narrow, attachments: [large, large] }
  await assert.rejects(promptArgs("c", pair), /too large/, "one cloud operation must fit")
  await promptArgs("c", pair, { device: true })
  const queued = { ...prompt, text: 'a "quote" and a wave 🌊', attachments: [inline] }
  const waiting = [{ conversationId: "c", prompts: [queued, { ...queued, id: "next" }] }]
  const encode = (id: string, args: unknown[]) => JSON.stringify({ id, args })
  const packed = await waitingOperations(waiting, encode, 4096)
  assert.equal(packed.operations.length, 2)
  assert.equal(packed.bytes, Buffer.byteLength(JSON.stringify(packed.operations)) - 1, "includes separators and escaping")
  await assert.rejects(waitingOperations(waiting, encode, packed.bytes - 1), /too large/, "two legal prompts exceed the shared budget")
  const image = join(store, "tide-report.png")
  writeFileSync(image, "png")
  const viewed = (path: string) => assets.prepare({ kind: "tool", id: "view-1", title: "View tide-report.png", status: "completed", output: "",
    attachments: [{ type: "attachment", name: "tide-report.png", mimeType: "image/png", source: { kind: "file", path } }] })
  const [copied] = viewed(image)
  const kept = copied?.kind === "tool" ? copied.attachments?.[0]?.source : undefined
  assert.ok(kept?.kind === "file" && kept.originalPath === image && readFileSync(kept.path, "utf8") === "png", "a readable file is copied into the store")
  for (const path of [join(store, "gone.png"), `file://${image}`]) {
    const [sent] = viewed(path)
    const source = sent?.kind === "tool" ? sent.attachments?.[0]?.source : undefined
    assert.deepEqual(source, { kind: "unavailable", reason: "tide-report.png could not be read (ENOENT)" }, `${path} is an attachment Mako can't show`)
  }
  assert.throws(() => assets.retainPrompt([{ name: "gone.png", mimeType: "image/png", path: join(store, "gone.png") }]), /gone\.png could not be read \(ENOENT\)/)
  console.log("PASS: a file the agent named that can't be read is an unavailable attachment, not a failure to save")
} finally {
  rmSync(store, { recursive: true, force: true })
}
