import assert from "node:assert/strict"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { appendFile, mkdtemp, readFile, readdir, rm, stat, utimes } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { personalDevice, withHostClient } from "@mako/host/base/host-client"
import { HostCallInputs } from "@mako/host/contracts/host-call-inputs"
import { AdmissionRefusedError } from "@mako/host/contracts/host-connection"
import { hostCallInput } from "@mako/host/contracts/host-operations"
import { PROMPT_CHUNK, PROMPT_FILE_BYTES, PromptUploadSchema, type PromptUpload } from "@mako/host/contracts/prompt-attachments"
import { PromptUploads } from "@mako/host/control/prompt-uploads"
import { LiveAssets } from "@mako/host/conversations/live-assets"

/**
 * A phone sends a file to the computer that will read it, in pieces, through the calls a desktop already used.
 *
 * - A signed-in browser or phone may, as a desktop may; a machine, an API key's script and a caller on this computer
 *   may not, and one device can neither add to, use, nor delete what another sent.
 * - No call names a place: a path in one is refused, and the file's name only ever becomes a safe one in the store.
 * - A host says the most a file may be, which an older one refuses to; a cancelled file's pieces go at once; one left
 *   half sent goes after a day, even if this host never takes another; a full disk is said as itself.
 */

const root = await mkdtemp(join(tmpdir(), "phone-upload-"))
const inputs = new HostCallInputs()
const phone = "gateway:web:phone"
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const bytes = randomBytes(3 * PROMPT_CHUNK + 17)
const digest = sha(bytes)
const pieces = Array.from({ length: 4 }, (_, index) => bytes.subarray(index * PROMPT_CHUNK, (index + 1) * PROMPT_CHUNK))
const plan: PromptUpload = { kind: "plan", digest, size: bytes.length, hashes: pieces.map(sha) }
const part = (index: number): PromptUpload => ({ kind: "part", digest, offset: index * PROMPT_CHUNK, data: pieces[index]!.toString("base64") })
const finish: PromptUpload = { kind: "finish", digest }
const missing = (answer: Awaited<ReturnType<LiveAssets["upload"]>>) => ("missing" in answer ? answer.missing : undefined)

try {
  for (const [client, allowed] of [
    [phone, true], ["gateway:desktop:mac", true], ["gateway:web:", false], ["gateway:desktop:", false], ["gateway:runtime:m-1.g1", false],
    ["gateway:runtime:gateway:web:x", false], ["gateway:script:key", false], ["web", false], ["app", false], ["x gateway:web:phone", false],
  ] as const) assert.equal(personalDevice(client), allowed, client)

  const store = join(root, "store")
  let assets = new LiveAssets(store)
  const send = (input: PromptUpload, client = phone) => withHostClient(client, () => assets.upload(input))

  // Who may, and what a call can say.
  assert.deepEqual(await send({ kind: "limits" }), { bytes: PROMPT_FILE_BYTES })
  for (const client of ["gateway:runtime:m-1.g1", "gateway:script:key", "app", "gateway:web:"])
    for (const input of [{ kind: "limits" } as const, plan, part(0), finish, { kind: "drop", digest } as const])
      await assert.rejects(send(input, client), AdmissionRefusedError, `${client} ${input.kind}`)
  assert.equal(existsSync(join(store, ".uploads")), false, "a refused caller writes nothing")
  for (const input of [{ ...plan, path: "/tmp/x" }, { ...finish, name: "../x" }, { ...plan, digest: "../../etc/passwd" }, { ...part(0), offset: -1 },
    { ...plan, size: PROMPT_FILE_BYTES + 1 }, { kind: "drop", digest: ".." }])
    assert.equal(PromptUploadSchema.safeParse(input).success, false)
  // The largest file's plan is still one ordinary call.
  const largest = { kind: "plan" as const, digest, size: PROMPT_FILE_BYTES, hashes: Array.from({ length: Math.ceil(PROMPT_FILE_BYTES / PROMPT_CHUNK) }, () => digest) }
  assert.deepEqual(PromptUploadSchema.parse(inputs.of("mako:prompt-upload").parse([largest])[0]), largest)
  const planned = Buffer.byteLength(hostCallInput([largest], false).text)
  assert.ok(planned < 600 * 1024, `a plan at the limit is ${planned} bytes`)

  // Interrupted, then a new host: only what never arrived is asked for.
  assert.deepEqual(await send(plan), { missing: [0, 1, 2, 3].map((index) => index * PROMPT_CHUNK) })
  await Promise.all([send(part(2)), send(part(0))])
  assets = new LiveAssets(store)
  assert.deepEqual(await send(plan), { missing: [PROMPT_CHUNK, 3 * PROMPT_CHUNK] })

  // Another phone knows the hash. It has a file of its own, and neither finishes, reads nor deletes this one.
  const other = "gateway:web:other"
  await assert.rejects(send(finish, other), AdmissionRefusedError)
  await assert.rejects(send(part(1), other), AdmissionRefusedError)
  await send({ kind: "drop", digest }, other)
  assert.deepEqual(missing(await send(plan)), [PROMPT_CHUNK, 3 * PROMPT_CHUNK], "another device's cancel takes nothing of this one's")
  await assert.rejects(send(finish), AdmissionRefusedError, "a file with pieces missing isn't finished")
  await send(part(1))
  await send(part(3))
  assert.deepEqual(await send(finish), { ready: digest })
  const attached = { name: "../../holiday clip.mov", mimeType: "video/quicktime", size: bytes.length, upload: digest }
  const keep = (client: string, key = randomUUID()) => withHostClient(client, async () => {
    await assets.hold(key, [attached])
    return assets.retainPrompt([attached], key)[0]!
  })
  for (const client of [other, "gateway:desktop:phone"]) await assert.rejects(keep(client), AdmissionRefusedError, `${client} can't attach it`)
  await assert.rejects(keep("gateway:runtime:m-1.g1"), /cannot be used here/)
  await assert.rejects(withHostClient(phone, () => assets.hold("k", [{ name: "x", mimeType: "text/plain", path: "/etc/hosts" }])), /Attach the file from this device/)
  const kept = await keep(phone)
  assert.equal(dirname(kept.path!), store, "it's kept in this host's own store")
  assert.equal(basename(kept.path!), `${digest}-.._.._holiday_clip.mov`)
  assert.ok((await readFile(kept.path!)).equals(bytes), "its bytes are the ones the phone read")
  if (process.platform !== "win32") assert.equal((await stat(kept.path!)).mode & 0o077, 0, "only this user reads it")

  // Cancelled after it finished: another message may name it. The next message still finds it.
  assert.deepEqual(await send({ kind: "drop", digest }), { dropped: digest })
  assert.equal((await keep(phone)).path, kept.path)
  // A file changed on disk since is hashed again, never trusted by its name.
  await appendFile(kept.path!, "x")
  await assert.rejects(keep(phone), AdmissionRefusedError)
  await rm(kept.path!)
  await rm(join(store, ".uploads"), { recursive: true })

  // Cancelled half way: its pieces are gone at once, a piece still on its way is refused, and it can start again.
  assets = new LiveAssets(store)
  await send(plan)
  await send(part(0))
  await send({ kind: "drop", digest })
  assert.deepEqual(await readdir(join(store, ".uploads")), [])
  await assert.rejects(send(part(1)), AdmissionRefusedError)
  assert.equal(missing(await send(plan))?.length, 4)

  // Left half way: gone after a day, once a host starts, with no other upload to prompt it.
  await send(part(0))
  const [left] = await readdir(join(store, ".uploads"))
  assets = new LiveAssets(store)
  await assets.cleanUploads()
  assert.equal(existsSync(join(store, ".uploads", left!)), true, "today's is kept")
  const old = new Date(Date.now() - 25 * 60 * 60_000)
  await utimes(join(store, ".uploads", left!), old, old)
  assets = new LiveAssets(store)
  await assets.cleanUploads()
  assert.deepEqual(await readdir(join(store, ".uploads")), [])

  // The disk fills while the file arrives: said as that, and once there's room it goes on from there.
  let free = 1024 ** 3
  const tight = new PromptUploads(join(root, "tight"), async () => ({ free, block: 4096 }))
  const into = (input: PromptUpload) => withHostClient(phone, () => tight.receive(input))
  await into(plan)
  await into(part(0))
  free = 64 * 1024 ** 2
  await assert.rejects(into(part(1)), /needs more space/)
  await assert.rejects(into(plan), /needs more space/)
  free = 1024 ** 3
  assert.deepEqual(missing(await into(plan)), [1, 2, 3].map((index) => index * PROMPT_CHUNK))
  console.log("PASS a phone's upload: who may, isolation, resume over a restart, cancel, a day's cleaning, a full disk, and the exact bytes in the store")
} finally {
  await rm(root, { recursive: true, force: true })
}
