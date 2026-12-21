import assert from "node:assert/strict"
import { resolveObjectURL } from "node:buffer"
import { createHash, randomBytes } from "node:crypto"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withHostClient } from "@mako/host/base/host-client"
import { AdmissionRefusedError, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError } from "@mako/host/contracts/host-connection"
import { PROMPT_CHUNK, PROMPT_FILE_BYTES, type PromptUpload } from "@mako/host/contracts/prompt-attachments"
import type { PromptAttachment } from "@mako/host/contracts/providers-acp"
import { LiveAssets } from "@mako/host/conversations/live-assets"
import type { FilesTo } from "../src/web-client/held-files"

/**
 * The phone's half of a large file, against the host's own store: what a person picks is sent from the pick, a message
 * with it goes the moment it's there, an interruption costs only the pieces it lost, and what can't go says why in
 * words and can be tried again alone.
 */

// What a page has and Node hasn't.
class PageReader {
  result: string | null = null
  error: Error | null = null
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readAsDataURL(blob: Blob) {
    void blob.arrayBuffer().then((bytes) => {
      this.result = `data:;base64,${Buffer.from(bytes).toString("base64")}`
      this.onload?.()
    }, (error: Error) => {
      this.error = error
      this.onerror?.()
    })
  }
}
const kept = new Map<string, string>()
Object.assign(globalThis, {
  FileReader: PageReader,
  localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) },
})

const files = await import("../src/web-client/held-files")
const messages = await import("../src/web-client/held-messages")

const root = await mkdtemp(join(tmpdir(), "phone-files-"))
const phone = "gateway:web:phone"
const mac = { owner: { kind: "mac" as const, deviceId: "studio" }, name: "Studio" }
const machine = { owner: { kind: "cloud" as const, threadId: "t-1" }, name: "the cloud machine" }
const laptop = { owner: { kind: "mac" as const, deviceId: "laptop" }, name: "Laptop" }
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

const stores = new Map(["studio", "laptop", "t-1"].map((place) => [place, new LiveAssets(join(root, place))]))
const calls: { device: string; command: PromptUpload }[] = []
/** What stands between the phone and its computers, per call: throws what the connection or the host would. */
let meet: (command: PromptUpload, device: string) => void = () => undefined
const off = new Set<string>()
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }
/** Whether the files' own connection is open: each call opens it, as `Gateway.uploads` does, and `idle` lets it rest. */
let open = false
files.connectFiles({
  account: "a",
  async send(owner, command) {
    const device = owner.kind === "mac" ? owner.deviceId : owner.threadId
    open = true
    await new Promise((resolve) => setTimeout(resolve, 1))
    meet(command, device)
    calls.push({ device, command })
    // As a call crosses: JSON both ways.
    const crossed: PromptUpload = JSON.parse(JSON.stringify(command))
    return withHostClient(phone, () => stores.get(device)!.upload(crossed))
  },
  off: (owner) => owner.kind === "mac" && off.has(owner.deviceId),
  changed(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  idle: () => { open = false },
})

const sent: { conversation: string; id: string; text: string; attachments: PromptAttachment[] }[] = []
let answer: () => void = () => undefined
messages.connectMessages({
  account: "a",
  async prompt(conversation, id, text, attachments) {
    answer()
    sent.push({ conversation, id, text, attachments })
  },
  direct: async () => assert.fail("no Fin is messaged here"),
  toHarness: async () => true,
  listed: async () => undefined,
}, Promise.resolve())

const video = (size: number, name = "clip.mov") => {
  const bytes = randomBytes(size)
  return { bytes, file: new File([bytes], name, { type: "application/octet-stream" }), digest: sha(bytes) }
}
const standing = (id: string) => files.heldFile(id)?.standing
async function until(what: () => boolean | undefined, why: string): Promise<void> {
  const by = Date.now() + 8_000
  while (!what()) {
    if (Date.now() > by) assert.fail(`${why}: ${JSON.stringify([...files.filesAt(new Map(), "")])}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}
const parts = (digest: string) => calls.flatMap(({ command }) => (command.kind === "part" && command.digest === digest ? [command.offset] : []))
/** The file as the host holds it for the message that names it. */
async function received(device: string, attachment: PromptAttachment): Promise<string> {
  return withHostClient(phone, async () => {
    const key = crypto.randomUUID()
    const store = stores.get(device)!
    await store.hold(key, [attachment])
    const [kept] = store.retainPrompt([attachment], key)
    return sha(await readFile(kept!.path!))
  })
}
const hold = (id: string, text: string, ids: string[], to: FilesTo = mac) => messages.holdMessage({ id, conversation: "c", ...to, text, files: ids, how: { kind: "message" } })
const heldIds = () => { const state: string[] = []; for (const key of kept.keys()) if (key.startsWith("mako:web:held:")) for (const each of JSON.parse(kept.get(key)!)) state.push(each.id); return state }

try {
  // Small files stay inside the message; more than fits goes ahead.
  const small = await files.holdFile(new File(["hello"], "note.txt", { type: "text/plain" }), "draft")
  assert.equal(files.sentApart([small.id]), false)
  assert.deepEqual(await files.filesInside([small.id]), [{ name: "note.txt", mimeType: "text/plain", size: 5, data: Buffer.from("hello").toString("base64") }])
  files.releaseFiles([small.id])

  // Two at once, and a message that goes by itself once both are there, with their bytes exactly.
  const [one, two] = [video(5 * PROMPT_CHUNK + 9), video(3 * PROMPT_CHUNK, "notes.zip")]
  const ids = [(await files.holdFile(one.file, "draft")).id, (await files.holdFile(two.file, "draft")).id]
  assert.equal(files.sentApart(ids), true)
  files.sendFiles(ids, mac)
  hold("m1", "Watch these", ids)
  assert.deepEqual(heldIds(), ["m1"], "kept before anything else can happen")
  await until(() => sent.length === 1, "the message went")
  assert.deepEqual({ ...sent[0], attachments: undefined }, { conversation: "c", id: "m1", text: "Watch these", attachments: undefined })
  assert.deepEqual(sent[0]!.attachments.map(({ name, upload, data, path }) => ({ name, upload, data, path })), [{ name: "clip.mov", upload: one.digest, data: undefined, path: undefined }, { name: "notes.zip", upload: two.digest, data: undefined, path: undefined }])
  assert.deepEqual(await Promise.all(sent[0]!.attachments.map((each) => received("studio", each))), [one.digest, two.digest])
  await until(() => !heldIds().length && !files.heldFile(ids[0]!), "nothing is kept once it went")

  // The connection drops part way, and the host restarts: what arrived isn't sent again.
  const long = video(12 * PROMPT_CHUNK + 1)
  const longId = (await files.holdFile(long.file, "draft")).id
  let left = 5
  meet = (command) => { if (command.kind === "part" && left-- <= 0) throw new RuntimeDisconnectedError(true) }
  files.sendFiles([longId], mac)
  await until(() => standing(longId)?.kind === "waiting", "it waits for the connection")
  assert.deepEqual(standing(longId), { kind: "waiting", why: "unreached" })
  assert.equal(parts(long.digest).length, 5)
  stores.set("studio", new LiveAssets(join(root, "studio")))
  meet = () => undefined
  changed()
  await until(() => standing(longId)?.kind === "there", "it carries on by itself")
  assert.equal(new Set(parts(long.digest)).size, 13)
  assert.equal(parts(long.digest).length, 13, "no piece was sent twice")
  assert.equal(await received("studio", { name: "clip.mov", mimeType: "video/quicktime", size: long.file.size, upload: long.digest }), long.digest)

  // Its computer is off: file and message wait here, and go when it's back.
  off.add("studio")
  const late = video(4 * PROMPT_CHUNK)
  const lateId = (await files.holdFile(late.file, "draft")).id
  files.sendFiles([lateId], mac)
  hold("m2", "For later", [lateId])
  await until(() => standing(lateId)?.kind === "waiting", "it waits for the computer")
  assert.deepEqual(standing(lateId), { kind: "waiting", why: "off" })
  assert.equal(parts(late.digest).length, 0)
  let lost = 1
  answer = () => { if (lost-- > 0) throw new OwnerUnavailableError(true) }
  off.delete("studio")
  changed()
  await until(() => sent.some((each) => each.id === "m2"), "it goes once the computer is back, though its first answer was lost")
  assert.equal(sent.filter((each) => each.id === "m2").length, 1)
  answer = () => undefined

  // Out of reach for a moment, and never listed as off: nothing says it's back, so it's asked again within seconds.
  let blip = 1
  meet = (command) => { if (command.kind === "part" && blip-- > 0) throw new OwnerUnavailableError(true) }
  const brief = video(3 * PROMPT_CHUNK)
  const briefId = (await files.holdFile(brief.file, "draft")).id
  files.sendFiles([briefId], mac)
  await until(() => standing(briefId)?.kind === "there", "it carries on without the list's word")
  meet = () => undefined

  // A full disk is said as itself, and that file alone is tried again.
  const [full, fine] = [video(3 * PROMPT_CHUNK, "big.mov"), video(3 * PROMPT_CHUNK, "ok.mov")]
  const [fullId, fineId] = [(await files.holdFile(full.file, "draft")).id, (await files.holdFile(fine.file, "draft")).id]
  meet = (command) => { if (command.kind === "plan" && command.digest === full.digest) throw new AdmissionRefusedError("This computer needs more space for that file.") }
  files.sendFiles([fullId, fineId], mac)
  hold("m3", "Both", [fullId, fineId])
  await until(() => standing(fullId)?.kind === "failed" && standing(fineId)?.kind === "there", "one fails, the other arrives")
  assert.deepEqual(standing(fullId), { kind: "failed", why: "Studio has no room for big.mov. Free some space there, then try again.", again: true })
  assert.equal(sent.some((each) => each.id === "m3"), false, "the message waits for the person's word on it")
  meet = () => undefined
  const before = parts(fine.digest).length
  files.retryFile(fullId)
  await until(() => sent.some((each) => each.id === "m3"), "tried again, the message goes")
  assert.equal(parts(fine.digest).length, before, "the other wasn't sent again")

  // Failed, then taken out once nothing else is going: its computer is told, and the connection rests again after.
  const stuck = video(3 * PROMPT_CHUNK, "stuck.mov")
  const stuckId = (await files.holdFile(stuck.file, "draft")).id
  meet = (command) => { if (command.kind === "plan" && command.digest === stuck.digest) throw new AdmissionRefusedError("This computer needs more space for that file.") }
  files.sendFiles([stuckId], mac)
  await until(() => standing(stuckId)?.kind === "failed" && !open, "it fails, and nothing is going")
  meet = () => undefined
  files.releaseFiles([stuckId])
  await until(() => calls.some(({ command }) => command.kind === "drop" && command.digest === stuck.digest), "its computer is told")
  await until(() => !open, "the connection rests after the drop")

  // Taken out part way: its pieces go from the computer now, and the message goes without it.
  const [gone, stays] = [video(9 * PROMPT_CHUNK, "gone.mov"), video(2 * PROMPT_CHUNK, "stays.mov")]
  const [goneId, staysId] = [(await files.holdFile(gone.file, "draft")).id, (await files.holdFile(stays.file, "draft")).id]
  let through = 3
  meet = (command) => { if (command.kind === "part" && command.digest === gone.digest && through-- <= 0) throw new RuntimeDisconnectedError(true) }
  files.sendFiles([goneId, staysId], mac)
  hold("m4", "One of them", [goneId, staysId])
  await until(() => standing(goneId)?.kind === "waiting" && standing(staysId)?.kind === "there", "one is stuck")
  messages.dropHeldFile("m4", goneId)
  await until(() => sent.some((each) => each.id === "m4"), "it goes with what's left")
  assert.deepEqual(sent.find((each) => each.id === "m4")!.attachments.map((each) => each.name), ["stays.mov"])
  await until(() => calls.some(({ command }) => command.kind === "drop" && command.digest === gone.digest), "its computer is told")
  const everything = await readdir(join(root, "studio", ".uploads"), { recursive: true })
  assert.equal(everything.some((name) => name.includes(gone.digest)), false, "nothing of it is left there")
  meet = () => undefined

  // Refused, the message stays with why, is tried again under its ID, or taken back into the field with its files.
  const back = video(3 * PROMPT_CHUNK)
  const backId = (await files.holdFile(back.file, "draft")).id
  answer = () => { throw new AdmissionRefusedError("This Thread was archived.") }
  hold("m5", "Hello", [backId])
  await until(() => messages.heldRefusal("m5") !== undefined, "refused")
  assert.equal(messages.heldRefusal("m5"), "This Thread was archived.")
  const field: string[] = []
  const closed = messages.takesBack("draft", (words) => field.push(words))
  messages.takeBack("m5", "draft")
  closed()
  assert.deepEqual(field, ["Hello"])
  assert.equal(files.heldFile(backId)?.place, "draft")
  assert.deepEqual(heldIds(), [])
  answer = () => undefined

  // Another computer chosen: it goes there, and the first forgets what it had.
  const moved = video(6 * PROMPT_CHUNK)
  const movedId = (await files.holdFile(moved.file, "draft")).id
  let some = 2
  meet = (command, device) => { if (device === "studio" && command.kind === "part" && some-- <= 0) throw new RuntimeDisconnectedError(true) }
  files.sendFiles([movedId], mac)
  await until(() => standing(movedId)?.kind === "waiting", "part way to the first")
  files.sendFiles([movedId], laptop)
  await until(() => standing(movedId)?.kind === "there", "there on the second")
  assert.equal(await received("laptop", { name: "clip.mov", mimeType: "video/quicktime", size: moved.file.size, upload: moved.digest }), moved.digest)
  assert.ok(calls.some(({ device, command }) => device === "studio" && command.kind === "drop" && command.digest === moved.digest))
  meet = () => undefined

  // A computer whose Mako is older, one that takes less, and a file past every limit: each in plain words.
  const old = { owner: { kind: "mac" as const, deviceId: "old" }, name: "Old iMac" }
  const oldId = (await files.holdFile(video(3 * PROMPT_CHUNK).file, "draft")).id
  meet = (_command, device) => { if (device === "old") throw new Error('[{"code":"invalid_union","note":"No matching discriminator","path":[0,"kind"],"message":"Invalid input"}]') }
  files.sendFiles([oldId], old)
  await until(() => standing(oldId)?.kind === "failed", "the older one refuses")
  assert.deepEqual(standing(oldId), { kind: "failed", why: "Old iMac runs an older Mako that can't take a file this large. Update Mako there, then try again.", again: true })
  meet = () => undefined

  // A cloud machine asleep: the first calls wake it and are lost, and the file goes once it answers. Its Mako isn't the
  // person's to update.
  let waking = 2
  meet = (_command, device) => { if (device === "t-1" && waking-- > 0) throw new HostCallTimeoutError(true) }
  const up = video(3 * PROMPT_CHUNK)
  const upId = (await files.holdFile(up.file, "draft")).id
  files.sendFiles([upId], machine)
  hold("m6", "Up there", [upId], machine)
  await until(() => sent.some((each) => each.id === "m6"), "the message goes once the machine is awake")
  assert.equal(await received("t-1", { name: "clip.mov", mimeType: "video/quicktime", size: up.file.size, upload: up.digest }), up.digest)
  meet = (_command, device) => { if (device === "t-old") throw new Error("Only the person's own windows make this call") }
  const olderId = (await files.holdFile(video(3 * PROMPT_CHUNK).file, "draft")).id
  files.sendFiles([olderId], { ...machine, owner: { kind: "cloud", threadId: "t-old" } })
  await until(() => standing(olderId)?.kind === "failed", "the older machine refuses")
  assert.deepEqual(standing(olderId), { kind: "failed", why: "The cloud machine's Mako is too old to take a file this large. Use a computer for this one.", again: true })
  meet = () => undefined

  const huge = new File([], "film.mov", { type: "video/quicktime" })
  Object.defineProperty(huge, "size", { value: PROMPT_FILE_BYTES + 1024 ** 3 })
  await assert.rejects(files.holdFile(huge, "draft"), { message: "film.mov is 3 GB. A file can be up to 2 GB." })

  // A picture's address lasts as long as its file.
  const photo = await files.holdFile(new File([randomBytes(9)], "a.gif", { type: "image/gif" }), "draft")
  assert.ok(resolveObjectURL(photo.picture!))
  files.releaseFiles([photo.id])
  assert.equal(resolveObjectURL(photo.picture!), undefined)
  console.log("A phone's files: sent from the pick, resumed without repeats, held with their message, refused in words. PASS")
} finally {
  await rm(root, { recursive: true, force: true })
}
process.exit(0)
