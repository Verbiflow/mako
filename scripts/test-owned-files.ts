import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { request } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import { z } from "zod"
import { FileOrigins } from "@mako/host/contracts/file-origins"
import { PAGE_FIT_SCRIPT } from "@mako/host/contracts/page-frame"
import { deskPreviewFile, resolveDeskPreviewUrl } from "@mako/host/contracts/desk-url"
import { encodeRuntimeValue, decodeRuntimeValue } from "@mako/host/contracts/runtime-value"
import { OwnerFiles } from "@mako/host/conversations/owner-files"
import { runtimeFile } from "@mako/host/transport/connection"
import { ownedFilePreviewUrl, verifyFilePreview, type FileOwner } from "@mako/host/workspaces/file-previews"
import { readSignedFile, readWindowFile } from "@mako/host/workspaces/file-readers"
import { MediaRenditions } from "@mako/host/workspaces/media-renditions"
import { OwnedFiles, ownerFileRead } from "@mako/host/workspaces/owned-files"

/**
 * A picture, recording or page another host read, served by this one: a cloud Thread's machine, another device, or
 * another host on this Mac each sign their URLs with a secret of their own, which this host can't verify. The owner
 * here is a process of its own (`lib/owned-files-owner.ts`), so its secret is truly another's.
 */
// Keep room for owner.sock within macOS's 103-byte path limit on nested test homes.
const root = await realpath(await mkdtemp(join(tmpdir(), "own-")))
after(() => rm(root, { recursive: true, force: true }))
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXZkAAAAASUVORK5CYII=", "base64")
const files = join(root, "owner")
await mkdir(files, { recursive: true })
await writeFile(join(files, "shot.png"), PNG_1x1)
await writeFile(join(files, "other.png"), Buffer.concat([PNG_1x1, Buffer.alloc(16)]))
await writeFile(join(files, "page.html"), "<!doctype html><html><head><link rel=stylesheet href=style.css></head><body>hi</body></html>")
await writeFile(join(files, "style.css"), "body { color: red }")
const socket = join(root, "owner.sock")
const owner = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "lib", "owned-files-owner.ts"), socket, join(root, "owner-renditions")], { stdio: ["ignore", "pipe", "inherit"] })
after(() => owner.kill())
await once(owner.stdout, "data")

const renditions = new MediaRenditions({ folder: join(root, "renditions"), helper: async () => undefined })
const here: FileOwner = { kind: "socket", socket }

/** The owner's own signed URL for one of its files. */
async function signed(name: string): Promise<string> {
  const response = await new Promise<string>((resolve, reject) => {
    const asked = request({ socketPath: socket, path: `/sign?path=${encodeURIComponent(join(files, name))}` }, (reply) => {
      let text = ""
      reply.on("data", (chunk: Buffer) => (text += chunk))
      reply.on("end", () => resolve(text))
    })
    asked.on("error", reject)
    asked.end()
  })
  return z.object({ previewUrl: z.string() }).parse(JSON.parse(response)).previewUrl
}

/** A copy kept here for the owner, fetched through what's counted. */
function ownedFiles(folder: string, keptBytes?: number) {
  const fetched: string[] = []
  const ownerFiles = new OwnerFiles({ gateway: () => undefined, token: async () => undefined })
  const owned = new OwnedFiles({
    folder: join(root, folder),
    fetch: (who, url, init) => {
      fetched.push(url)
      return ownerFiles.fetch(who, url, init)
    },
    ...keptBytes !== undefined && { keptBytes },
  })
  return { owned, fetched }
}

/** A file read as the owner answered it, as this host hands it to its windows. */
function read(previewUrl: string, more: Record<string, string> = {}) {
  const value = ownerFileRead(here, encodeRuntimeValue({ path: "/elsewhere/shot.png", size: PNG_1x1.length, binary: true, truncated: false, media: "image", mimeType: "image/png", previewUrl, ...more }))
  return z.object({ path: z.string(), previewUrl: z.string(), thumbnailUrl: z.string().optional() }).loose().parse(decodeRuntimeValue(value))
}

test("another host's picture loads here: refused as its owner signed it, served once signed here for that owner, kept by what it is", async () => {
  const { owned, fetched } = ownedFiles("kept")
  const theirs = await signed("shot.png")
  assert.equal((await verifyFilePreview(theirs)).kind, "invalid", "this host can't verify another host's URL: the broken picture")
  const broken = await readSignedFile(new Request(theirs), renditions, owned)
  assert.equal(broken.status, 404)
  await broken.body?.cancel()

  const file = read(theirs)
  assert.equal(file.path, "/elsewhere/shot.png", "the rest of the read is the owner's")
  assert.notEqual(file.previewUrl, theirs)
  assert.ok(file.previewUrl.startsWith("mako-file://asset/"), "a URL every client of this host already loads, the gateway's link included")
  const loaded = await readSignedFile(new Request(file.previewUrl), renditions, owned)
  assert.equal(loaded.status, 200)
  assert.equal(loaded.headers.get("content-type"), "image/png")
  assert.deepEqual(Buffer.from(await loaded.arrayBuffer()), PNG_1x1)
  assert.equal(fetched.length, 1)

  // The desk window loads it on its own origin; the URL comes back whole.
  const desk = resolveDeskPreviewUrl(file.previewUrl, "mako-app://desk/index.html", "00000000-0000-4000-8000-000000000000")
  const back = deskPreviewFile(desk)!
  const window = await readWindowFile(new Request(back), async () => assert.fail("no workspace path is read"), renditions, owned)
  assert.equal(window.status, 200)
  await window.body?.cancel()

  // A part of it, as a video's player asks: from the copy, not the owner again.
  const part = await readSignedFile(new Request(file.previewUrl, { headers: { range: "bytes=0-7" } }), renditions, owned)
  assert.equal(part.status, 206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), PNG_1x1.subarray(0, 8))
  // Read again, under a new signature: the same file, so the same copy.
  await new Promise((resolve) => setTimeout(resolve, 5))
  const again = read(await signed("shot.png"))
  assert.notEqual(again.previewUrl, file.previewUrl)
  const reloaded = await readSignedFile(new Request(again.previewUrl), renditions, owned)
  assert.equal(reloaded.status, 200)
  await reloaded.body?.cancel()
  assert.equal(fetched.length, 1, "the window's load, the range and the new signature all read the first load's copy")

  // Two windows loading it at once fetch it once.
  const { owned: fresh, fetched: once } = ownedFiles("at-once")
  const both = await Promise.all([1, 2].map(() => readSignedFile(new Request(file.previewUrl), renditions, fresh)))
  assert.deepEqual(both.map((response) => response.status), [200, 200])
  await Promise.all(both.map((response) => response.arrayBuffer()))
  assert.equal(once.length, 1)
})

test("a file its owner no longer has says so, and nothing is kept: it's asked again the next time", async () => {
  const { owned, fetched } = ownedFiles("gone")
  await writeFile(join(files, "gone.png"), PNG_1x1)
  const file = read(await signed("gone.png"))
  await rm(join(files, "gone.png"))
  const answer = await readSignedFile(new Request(file.previewUrl), renditions, owned)
  assert.equal(answer.status, 403)
  assert.match(await answer.text(), /changed/)
  const second = await readSignedFile(new Request(file.previewUrl), renditions, owned)
  assert.equal(second.status, 403)
  await second.body?.cancel()
  assert.equal(fetched.length, 2)
  assert.deepEqual(await readdir(join(root, "gone")).catch(() => []), [])
})

test("another host's page loads with its assets, fitted once, by the owner", async () => {
  const { owned } = ownedFiles("page")
  const file = read(await signed("page.html"))
  const page = await readSignedFile(new Request(file.previewUrl), renditions, owned)
  assert.equal(page.status, 200)
  assert.equal(page.headers.get("content-type"), "text/html")
  const html = await page.text()
  assert.equal(html.split(PAGE_FIT_SCRIPT).length - 1, 1, "the owner fitted it; this host keeps it as it came")
  const asset = await readSignedFile(new Request(file.previewUrl.replace(/page\.html$/, "style.css")), renditions, owned)
  assert.equal(asset.status, 200)
  assert.equal(asset.headers.get("content-type"), "text/css")
  assert.equal(asset.headers.get("access-control-allow-origin"), "*")
  assert.equal(await asset.text(), "body { color: red }")
  const outside = await readSignedFile(new Request(file.previewUrl.replace(/page\.html$/, "..%2Fowner.sock")), renditions, owned)
  assert.notEqual(outside.status, 200)
  await outside.body?.cancel()
})

test("a new page grant reads changed assets even when its entry is unchanged", async () => {
  const { owned, fetched } = ownedFiles("assets")
  const chart = (revision: string) => `<svg xmlns="http://www.w3.org/2000/svg"><text>REV-${revision}</text></svg>`
  const entry = '<img src="./chart.svg"><button onclick="this.textContent++">0</button>'
  await writeFile(join(files, "report.html"), entry)
  const load = async (url: string) => {
    const response = await readSignedFile(new Request(new URL("./chart.svg", url)), renditions, owned)
    assert.equal(response.status, 200)
    return response.text()
  }
  await writeFile(join(files, "chart.svg"), chart("A"))
  const first = read(await signed("report.html")).previewUrl
  assert.deepEqual(await Promise.all([load(first), load(first)]), [chart("A"), chart("A")])
  assert.equal(fetched.length, 1)
  await writeFile(join(files, "chart.svg"), chart("B"))
  const next = read(await signed("report.html")).previewUrl
  assert.notEqual(first, next)
  assert.equal(await load(next), chart("B"))
  assert.equal(await load(next), chart("B"))
  assert.equal(fetched.length, 2)
  // Reopening a live page may give it a new URL. Its unchanged entry is still the same fitted bytes.
  const page = async (url: string) => {
    const answer = await readWindowFile(new Request(url), async () => assert.fail("no workspace access"), renditions, owned)
    assert.equal(answer.status, 200)
    return answer.text()
  }
  const inline = await page(first)
  assert.ok(inline.includes(entry))
  assert.equal(inline.split(PAGE_FIT_SCRIPT).length, 2)
  const desk = resolveDeskPreviewUrl(first, "mako-app://desk/index.html", "00000000-0000-4000-8000-000000000000")
  assert.equal(await page(deskPreviewFile(desk)!), inline)
  assert.equal(await page(next), inline)
  assert.equal(fetched.length, 3)
})

test("a thumbnail is asked of the owner as asked here, and kept apart from the picture", async () => {
  const { owned, fetched } = ownedFiles("thumbs")
  const theirs = await signed("other.png")
  const file = read(theirs, { thumbnailUrl: `${theirs}?rendition=thumbnail` })
  assert.ok(file.thumbnailUrl?.endsWith("?rendition=thumbnail"))
  for (const url of [file.previewUrl, file.thumbnailUrl!]) {
    const answer = await readSignedFile(new Request(url), renditions, owned)
    assert.equal(answer.status, 200)
    await answer.body?.cancel()
  }
  assert.deepEqual(fetched.map((url) => new URL(url).search), ["", "?rendition=thumbnail"])
})

test("a URL signed here for an owner ends as the owner's does, and one changed on the way is refused", async () => {
  const theirs = await signed("shot.png")
  const ended = ownedFilePreviewUrl(here, theirs, { now: Date.now() - 2 * 60 * 60_000 })!
  assert.deepEqual(await verifyFilePreview(ended), { kind: "refused", reason: "expired" })
  const ours = ownedFilePreviewUrl(here, theirs)!
  const [, , , payload, signature] = ours.split("/")
  const tampered = ours.replace(signature!, signature!.replace(/^./, (first) => (first === "a" ? "b" : "a")))
  assert.deepEqual(await verifyFilePreview(tampered), { kind: "invalid" })
  const otherOwner = Buffer.from(JSON.stringify(["owned", "socket", "/elsewhere.sock", ...JSON.parse(Buffer.from(payload!, "base64url").toString()).slice(3)])).toString("base64url")
  assert.deepEqual(await verifyFilePreview(ours.replace(payload!, otherOwner)), { kind: "invalid" }, "the owner is part of what's signed")
  assert.equal(ownedFilePreviewUrl(here, "https://example.com/shot.png"), undefined)
  assert.equal(ownedFilePreviewUrl(here, "mako-file://workspace/shot.png"), undefined)
})

test("a cloud Thread's and another device's files come through the address the gateway gives for them, asked once a while", async () => {
  const asked: Array<{ url: string; body?: unknown; authorization?: string | null }> = []
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    if (url.endsWith("/v1/previews")) {
      const body: unknown = JSON.parse(String(init?.body))
      asked.push({ url, body, authorization: headers.get("authorization") })
      const thread = z.object({ threadId: z.string() }).safeParse(body).success
      return Response.json({ url: thread ? "https://p-thread.files.test/" : "https://p-device.files.test", expiresAt: Date.now() + 3_600_000 })
    }
    asked.push({ url })
    // The address serves the owner's signed files through its link, as the owner's host answers them.
    const rest = new URL(url).pathname.replace(/^\/file\//, "")
    return runtimeFile(socket, new Request(`mako-file://${rest}`, { headers }))
  }
  let token: string | undefined = "device-token"
  const ownerFiles = new OwnerFiles({ gateway: () => new URL("https://gateway.test"), token: async () => token, fetch: fakeFetch })
  const owned = new OwnedFiles({ folder: join(root, "gateway"), fetch: (who, url, init) => ownerFiles.fetch(who, url, init) })
  const thread: FileOwner = { kind: "thread", threadId: "t-0123456789abcdef" }
  const device: FileOwner = { kind: "device", deviceId: "4d2b8c1e-7a3f-4e5d-9b6c-0a1f2e3d4c5b" }
  for (const [who, name] of [[thread, "shot.png"], [thread, "other.png"], [device, "shot.png"]] as const) {
    const url = ownedFilePreviewUrl(who, await signed(name))!
    const answer = await readSignedFile(new Request(url), renditions, owned)
    assert.equal(answer.status, 200, `${who.kind} ${name}`)
    await answer.body?.cancel()
  }
  const grants = asked.filter((entry) => entry.body !== undefined)
  assert.deepEqual(grants.map((entry) => entry.body), [{ threadId: "t-0123456789abcdef", files: true }, { deviceId: "4d2b8c1e-7a3f-4e5d-9b6c-0a1f2e3d4c5b", files: true }], "one address for each owner, kept for its files")
  assert.ok(grants.every((entry) => entry.authorization === "Bearer device-token"))
  const loads = asked.filter((entry) => entry.body === undefined).map((entry) => new URL(entry.url))
  assert.deepEqual(loads.map((url) => url.host), ["p-thread.files.test", "p-thread.files.test", "p-device.files.test"])
  assert.ok(loads.every((url) => url.pathname.startsWith("/file/asset/")))

  // Signed out: the picture says its computer couldn't be reached, rather than drawing nothing.
  token = undefined
  const signedOut = new OwnedFiles({ folder: join(root, "signed-out"), fetch: (who, url, init) => new OwnerFiles({ gateway: () => new URL("https://gateway.test"), token: async () => token, fetch: fakeFetch }).fetch(who, url, init) })
  const unreachable = await readSignedFile(new Request(ownedFilePreviewUrl(thread, await signed("shot.png"))!), renditions, signedOut)
  assert.equal(unreachable.status, 502)
  assert.match(await unreachable.text(), /couldn't be reached/)
})

test("file addresses share a pending grant and respect its expiry and late refusals", async t => {
  const origins = new FileOrigins()
  const grant = async () => ({ url: "https://files.example.com", expiresAt: Date.now() + 100 })
  t.mock.timers.enable({ apis: ["Date"], now: 1000 })
  const first = origins.get("device", grant)
  assert.equal(origins.get("device", grant), first)
  assert.equal(await first, "https://files.example.com/")
  t.mock.timers.tick(100)
  const next = origins.get("device", grant)
  assert.notEqual(next, first)
  origins.forget("device", first)
  assert.equal(origins.get("device", grant), next)
  await next
  await assert.rejects(origins.get("expired", async () => ({ url: "https://files.example.com", expiresAt: 1000 })), /expired/)
  for (let i = 0; i < 128; i++) await origins.get(String(i), grant)
  assert.notEqual(origins.get("device", grant), next)
})

test("a revoked address is forgotten and an enrollment change cannot reuse a copy or address", async () => {
  const owner: FileOwner = { kind: "thread", threadId: "t-0123456789abcdef" }
  const url = ownedFilePreviewUrl(owner, await signed("shot.png"))!
  let viewer: string | undefined = "first"
  let grants = 0
  let status = 403
  const remote = new OwnerFiles({
    gateway: () => new URL("https://gateway.test"),
    token: async () => viewer,
    fetch: async input => {
      if (String(input).endsWith("/v1/previews")) return Response.json({ url: `https://grant-${++grants}.example.com/` })
      return new Response(PNG_1x1, { status })
    },
  })
  const owned = new OwnedFiles({ folder: join(root, "accounts"), viewer: async () => viewer, fetch: (who, address, init) => remote.fetch(who, address, init) })
  const load = async (expected: number) => {
    const response = await readSignedFile(new Request(url), renditions, owned)
    assert.equal(response.status, expected)
    await response.body?.cancel()
  }
  await load(403)
  status = 200
  await load(200)
  await load(200)
  assert.equal(grants, 2)
  viewer = undefined
  await load(403)
  viewer = "second"
  status = 410
  await load(410)
  assert.equal(grants, 3)
})

test("the copies stay under their bound, the least recently loaded going first", async () => {
  const { owned } = ownedFiles("bounded", PNG_1x1.length + 20)
  for (const name of ["shot.png", "other.png"]) {
    const answer = await readSignedFile(new Request(read(await signed(name)).previewUrl), renditions, owned)
    assert.equal(answer.status, 200)
    await answer.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const deadline = Date.now() + 2_000
  while ((await readdir(join(root, "bounded"))).length > 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  const left = await readdir(join(root, "bounded"))
  assert.equal(left.length, 1)
  const kept = await readdir(join(root, "bounded", left[0]!))
  assert.deepEqual(kept, ["other.png"])
  assert.deepEqual(await readFile(join(root, "bounded", left[0]!, "other.png")), Buffer.concat([PNG_1x1, Buffer.alloc(16)]))
})

/** An owner's file, as this host fetches it: each ask's range, and the bytes that came, counted. */
function countedFiles(folder: string, blockBytes: number) {
  const asks: Array<string | undefined> = []
  let moved = 0
  const ownerFiles = new OwnerFiles({ gateway: () => undefined, token: async () => undefined })
  const options = {
    folder: join(root, folder),
    blockBytes,
    fetch: async (who: FileOwner, url: string, init: { signal: AbortSignal; range?: string }) => {
      asks.push(init.range)
      const answer = await ownerFiles.fetch(who, url, init)
      const counted = answer.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform: (chunk, out) => { moved += chunk.byteLength; out.enqueue(chunk) } }))
      return new Response(counted ?? null, { status: answer.status, headers: answer.headers })
    },
  }
  return { owned: () => new OwnedFiles(options), asks, moved: () => moved }
}

/** Waits for what the copy does after its reads: putting a whole file together. */
async function settled(folder: string, until: (names: string[]) => boolean): Promise<string[]> {
  const deadline = Date.now() + 3_000
  for (;;) {
    const [key] = await readdir(join(root, folder))
    const names = (await readdir(join(root, folder, key!))).sort()
    if (until(names) || Date.now() > deadline) return names
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test("a recording another host made plays from the blocks its player asks for, each fetched once, and nothing moves before", async () => {
  const BLOCK = 64 * 1024
  const clip = randomBytes(5 * BLOCK + 123)
  await writeFile(join(files, "clip.mp4"), clip)
  const { owned: make, asks, moved } = countedFiles("clip", BLOCK)
  const owned = make()
  const url = read(await signed("clip.mp4")).previewUrl
  assert.equal(moved(), 0, "signed for this host, a file not loaded moves nothing")

  // A player probing its header: the first block, no more.
  const head = await readSignedFile(new Request(url, { headers: { range: "bytes=0-1023" } }), renditions, owned)
  assert.equal(head.status, 206)
  assert.equal(head.headers.get("content-range"), `bytes 0-1023/${clip.length}`)
  assert.equal(head.headers.get("content-type"), "video/mp4")
  assert.deepEqual(Buffer.from(await head.arrayBuffer()), clip.subarray(0, 1024))
  assert.deepEqual(asks, [`bytes=0-${BLOCK - 1}`])
  assert.equal(moved(), BLOCK)

  // Its index at the end: the last block, as the player asks for it.
  const tail = await readSignedFile(new Request(url, { headers: { range: "bytes=-100" } }), renditions, owned)
  assert.equal(tail.status, 206)
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), clip.subarray(clip.length - 100))
  assert.deepEqual(asks.slice(1), [`bytes=${5 * BLOCK}-${clip.length - 1}`])
  assert.equal(moved(), BLOCK + 123)

  // Played through by two windows at once: every block comes once, in runs ahead of the reader.
  const both = await Promise.all([1, 2].map(() => readSignedFile(new Request(url), renditions, owned)))
  assert.deepEqual(both.map((answer) => answer.status), [200, 200])
  assert.equal(both[0]!.headers.get("content-length"), String(clip.length))
  for (const answer of both) assert.deepEqual(Buffer.from(await answer.arrayBuffer()), clip)
  assert.equal(moved(), clip.length, "no block twice")
  assert.ok(asks.length < 2 + 4, `blocks asked for together: ${asks.join(", ")}`)

  // Whole, it's one file kept as any other, and read again without asking.
  assert.deepEqual(await settled("clip", (names) => names.length === 1), ["clip.mp4"])
  const again = await readSignedFile(new Request(url, { headers: { range: "bytes=10-19" } }), renditions, make())
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), clip.subarray(10, 20))
  assert.equal(moved(), clip.length)
})

test("a recording read in part is taken up where it stopped: after a restart only the blocks never read are fetched", async () => {
  const BLOCK = 64 * 1024
  const clip = randomBytes(4 * BLOCK)
  await writeFile(join(files, "resumed.mp4"), clip)
  const { owned: make, asks, moved } = countedFiles("resumed", BLOCK)
  const url = read(await signed("resumed.mp4")).previewUrl
  const middle = await readSignedFile(new Request(url, { headers: { range: `bytes=${2 * BLOCK}-${2 * BLOCK + 9}` } }), renditions, make())
  assert.deepEqual(Buffer.from(await middle.arrayBuffer()), clip.subarray(2 * BLOCK, 2 * BLOCK + 10))
  assert.equal(moved(), 2 * BLOCK, "the first block, which says what it is, and the one read")

  // Another run of this host, on the same folder.
  const whole = await readSignedFile(new Request(url), renditions, make())
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), clip)
  assert.equal(moved(), clip.length, "the two blocks it had were read from here")
  assert.ok(asks.slice(2).every((range) => !range?.startsWith(`bytes=0-`) && !range?.startsWith(`bytes=${2 * BLOCK}-`)), asks.join(", "))
})

test("a content-addressed copy is kept by its digest across new signatures, and one whose bytes aren't that digest is kept nowhere", async () => {
  const BLOCK = 64 * 1024
  const bytes = randomBytes(3 * BLOCK + 5)
  const digest = createHash("sha256").update(bytes).digest("hex")
  await writeFile(join(files, `${digest}.mp4`), bytes)
  const { owned: make, moved } = countedFiles("digest", BLOCK)
  const owned = make()
  const first = await readSignedFile(new Request(read(await signed(`${digest}.mp4`)).previewUrl), renditions, owned)
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), bytes)
  assert.deepEqual(await settled("digest", (names) => names.length === 1), [`${digest}.mp4`])
  // The owner kept the same bytes again: another file to its file system, the same copy here.
  await rm(join(files, `${digest}.mp4`))
  await writeFile(join(files, `${digest}.mp4`), bytes)
  const second = await readSignedFile(new Request(read(await signed(`${digest}.mp4`)).previewUrl), renditions, owned)
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes)
  assert.equal(moved(), bytes.length)

  const liar = "0".repeat(64)
  await writeFile(join(files, `${liar}.png`), PNG_1x1)
  const { owned: other } = countedFiles("liar", BLOCK)
  const refused = await readSignedFile(new Request(read(await signed(`${liar}.png`)).previewUrl), renditions, other())
  assert.equal(refused.status, 502)
  assert.match(await refused.text(), /another file/)
  assert.deepEqual(await readdir(join(root, "liar")), [])
})

test("a recording played through is asked for a run at a time, never a block at a time", async () => {
  const BLOCK = 16 * 1024
  const clip = randomBytes(80 * BLOCK)
  await writeFile(join(files, "long.mp4"), clip)
  const { owned, asks, moved } = countedFiles("long", BLOCK)
  const played = await readSignedFile(new Request(read(await signed("long.mp4")).previewUrl), renditions, owned())
  assert.deepEqual(Buffer.from(await played.arrayBuffer()), clip)
  assert.equal(moved(), clip.length)
  assert.ok(asks.length <= 80 / 8 + 4, `${asks.length} asks: ${asks.join(", ")}`)
})

test("an ended file address expires on the next read, a missing asset keeps it", async () => {
  const owner: FileOwner = { kind: "thread", threadId: "t-0123456789abcdef" }
  const url = await signed("shot.png")
  for (const [status, type, cache, expected, cancel] of [
    [401, "text/plain", "", 2, false],
    [404, "text/html", "no-store", 1, true],
    [403, "text/plain", "", 2],
    [410, "text/plain", "", 2],
    [404, "text/plain", "no-store", 1],
    [404, "text/html", "", 1],
    [404, "text/html; charset=utf-8", "no-store", 2],
  ] as const) {
    let grants = 0
    let reads = 0
    const first = new AbortController()
    const remote = new OwnerFiles({
      gateway: () => new URL("https://gateway.example.com"),
      token: async () => "fixture",
      fetch: async input => {
        if (String(input).endsWith("/v1/previews")) {
          grants++
          return Response.json({ url: "https://files.example.com/" })
        }
        if (cancel) first.abort()
        return ++reads === 1 ? new Response(null, { status, headers: { "content-type": type, "cache-control": cache } }) : new Response()
      },
    })
    assert.equal((await remote.fetch(owner, url, { signal: first.signal })).status, status)
    assert.equal(reads, 1)
    assert.equal((await remote.fetch(owner, url, { signal: new AbortController().signal })).status, 200)
    assert.equal(grants, expected, `${status} ${type}`)
    assert.equal(reads, 2)
  }
})
