import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { copyFile, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { PAGE_FIT_SCRIPT, PAGE_HEIGHT_MESSAGE } from "@mako/host/contracts/page-frame"
import { filePolicyHeaders, fitPage, INERT_POLICY, PAGE_POLICY, SVG_POLICY } from "@mako/host/base/file-policy"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { FILE_PREVIEW_TTL_MS, fileIdentity, filePreviewUrl, ownedFilePreviewUrl, verifyFilePreview } from "@mako/host/workspaces/file-previews"
import { readSignedFile, readWindowFile } from "@mako/host/workspaces/file-readers"
import { fileResponse, localFile } from "@mako/host/workspaces/file-response"
import { ConversationFiles } from "@mako/host/workspaces/files"
import { mediaDimensions } from "@mako/host/workspaces/media-dimensions"
import { MediaRenditions, posterHelper, videoPosters } from "@mako/host/workspaces/media-renditions"
import { VideoHelper } from "@mako/control-runtime/desktop"
import { Mp4Writer } from "../packages/control-runtime/src/mp4.js"

/**
 * How the host serves what a transcript shows: signed URLs that expire and
 * stop working when the file changes, a page's folder grant and what it
 * refuses, what each type may do once loaded, a page's height reporter,
 * sizes read from headers alone, posters and thumbnails, and previews that
 * stay links outside the Thread's folders.
 */
const root = await realpath(await mkdtemp(join(tmpdir(), "mako-media-serving-")))
const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXZkAAAAASUVORK5CYII=", "base64")

/** A PNG header stating `width` by `height`; the size check reads nothing past IHDR. */
function pngHeader(width: number, height: number): Buffer {
  const head = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head)
  head.writeUInt32BE(13, 8)
  head.write("IHDR", 12, "ascii")
  head.writeUInt32BE(width, 16)
  head.writeUInt32BE(height, 20)
  return head
}

function box(type: string, ...children: Buffer[]): Buffer {
  const body = Buffer.concat(children)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + body.length, 0)
  head.write(type, 4, "ascii")
  return Buffer.concat([head, body])
}

/** An MP4 whose `moov` comes after its `mdat`, as recorders write it, with one track of the given size. */
function mp4(width: number, height: number, quarterTurn = false): Buffer {
  const tkhd = Buffer.alloc(84)
  const matrix = 84 - 8 - 36
  if (quarterTurn) {
    tkhd.writeInt32BE(0, matrix)
    tkhd.writeInt32BE(0x10000, matrix + 4)
    tkhd.writeInt32BE(-0x10000, matrix + 12)
    tkhd.writeInt32BE(0, matrix + 16)
  } else {
    tkhd.writeInt32BE(0x10000, matrix)
    tkhd.writeInt32BE(0x10000, matrix + 16)
  }
  tkhd.writeUInt32BE(width * 65_536, 76)
  tkhd.writeUInt32BE(height * 65_536, 80)
  const audio = box("trak", box("tkhd", Buffer.alloc(84)))
  return Buffer.concat([box("ftyp", Buffer.from("isom0000")), box("mdat", Buffer.alloc(4096)), box("moov", box("mvhd", Buffer.alloc(100)), audio, box("trak", box("tkhd", tkhd)))])
}

async function dimensionsOf(path: string, mimeType: string) {
  const file = await open(path, "r")
  try {
    const size = (await file.stat()).size
    const head = Buffer.alloc(Math.min(size, 4096))
    await file.read(head, 0, head.length, 0)
    return await mediaDimensions(file, head, size, mimeType)
  } finally {
    await file.close()
  }
}

try {
  // Signed URLs: the file they were signed for, until it changes or the hour is up.
  const shot = join(root, "shot.png")
  await writeFile(shot, PNG_1x1)
  const signed = filePreviewUrl(shot, fileIdentity(await stat(shot)))
  assert.match(signed, /^mako-file:\/\/asset\/[\w-]+\/[a-f0-9]{64}\/shot\.png$/)
  assert.deepEqual(await verifyFilePreview(signed), { kind: "file", path: shot, entry: true })
  assert.deepEqual(await verifyFilePreview(signed.replace(/\/shot\.png$/, "")), { kind: "file", path: shot, entry: true }, "the trailing name is optional")
  assert.deepEqual(await verifyFilePreview(signed, Date.now() + FILE_PREVIEW_TTL_MS + 1_000), { kind: "refused", reason: "expired" })
  // A window on this Mac may read any path, so its reader serves an hour-old URL: a gallery opened on a picture its
  // transcript read two hours before drew nothing. The gateway's still refuses it.
  assert.deepEqual(await verifyFilePreview(signed, Date.now() + FILE_PREVIEW_TTL_MS + 1_000, { ageless: true }), { kind: "file", path: shot, entry: true })
  {
    const renditions = new MediaRenditions({ folder: join(root, "aged-renditions"), helper: async () => undefined })
    const aged = filePreviewUrl(shot, fileIdentity(await stat(shot)), { now: Date.now() - 2 * FILE_PREVIEW_TTL_MS })
    const notAWorkspacePath = async () => assert.fail("a signed URL reads no workspace path")
    assert.equal((await readSignedFile(new Request(aged), renditions)).status, 403, "the gateway's reader refuses an expired URL")
    const window = await readWindowFile(new Request(aged, { headers: { range: "bytes=0-9" } }), notAWorkspacePath, renditions)
    assert.equal(window.status, 206, "a window's reader serves it, in ranges")
    assert.deepEqual(Buffer.from(await window.arrayBuffer()), PNG_1x1.subarray(0, 10))
    const owner = ownedFilePreviewUrl({ kind: "device", deviceId: "phone" }, aged, { now: Date.now() - 2 * FILE_PREVIEW_TTL_MS })!
    assert.deepEqual(await verifyFilePreview(owner, Date.now(), { ageless: true }), { kind: "refused", reason: "expired" }, "another host's file keeps its hour")
  }
  const [prefix, payload, signature] = /^(mako-file:\/\/asset\/)([\w-]+)\/([a-f0-9]{64})/.exec(signed)!.slice(1)
  const forged: unknown = JSON.parse(Buffer.from(payload!, "base64url").toString())
  assert.ok(Array.isArray(forged))
  forged[1] = Date.now() + 365 * 86_400_000
  assert.deepEqual(await verifyFilePreview(`${prefix}${Buffer.from(JSON.stringify(forged)).toString("base64url")}/${signature}/shot.png`), { kind: "invalid" }, "a payload can't be edited under its signature")
  assert.deepEqual(await verifyFilePreview("mako-file://asset/not-base64/" + "a".repeat(64)), { kind: "invalid" })
  // Rewritten in place (same inode, new bytes and time): refused.
  await writeFile(shot, Buffer.concat([PNG_1x1, Buffer.from("more")]))
  assert.deepEqual(await verifyFilePreview(signed), { kind: "refused", reason: "changed" })
  assert.deepEqual(await verifyFilePreview(signed, Date.now(), { ageless: true }), { kind: "refused", reason: "changed" }, "a window's reader still refuses a changed file")
  // Replaced by another file at the same path (written beside it, renamed over it), even of the same size and time: refused by its inode.
  const again = filePreviewUrl(shot, fileIdentity(await stat(shot)))
  const before = await stat(shot)
  await writeFile(join(root, "shot.next"), await readFile(shot))
  await utimes(join(root, "shot.next"), before.atime, before.mtime)
  await rename(join(root, "shot.next"), shot)
  assert.notEqual((await stat(shot)).ino, before.ino)
  assert.equal((await stat(shot)).size, before.size)
  assert.deepEqual(await verifyFilePreview(again), { kind: "refused", reason: "changed" })
  await rm(shot)
  assert.deepEqual(await verifyFilePreview(again), { kind: "refused", reason: "changed" }, "a deleted file is no longer served")

  // A page's folder grant: what it links beside it, of the types a page uses, and nothing else.
  const site = join(root, "site")
  await mkdir(join(site, "assets", "fonts"), { recursive: true })
  await writeFile(join(site, "index.html"), "<!doctype html><html><head><link rel=stylesheet href=style.css></head><body><img src=assets/hero.png></body></html>")
  await writeFile(join(site, "style.css"), "body{margin:0}")
  await writeFile(join(site, "assets", "hero.png"), PNG_1x1)
  await writeFile(join(site, "assets", "fonts", "inter.woff2"), "font")
  await writeFile(join(site, "notes.txt"), "not an asset")
  await writeFile(join(site, ".env"), "SECRET=1")
  await writeFile(join(root, "outside.css"), "body{}")
  await symlink(join(root, "outside.css"), join(site, "escape.css"))
  const page = filePreviewUrl(join(site, "index.html"), fileIdentity(await stat(join(site, "index.html"))), { folder: true })
  const asset = (relative: string) => page.replace(/\/index\.html$/, `/${relative}`)
  assert.deepEqual(await verifyFilePreview(page), { kind: "file", path: join(site, "index.html"), entry: true })
  assert.deepEqual(await verifyFilePreview(asset("style.css")), { kind: "file", path: join(site, "style.css"), entry: false })
  assert.deepEqual(await verifyFilePreview(asset("assets/hero.png")), { kind: "file", path: join(site, "assets", "hero.png"), entry: false })
  assert.deepEqual(await verifyFilePreview(asset("assets/fonts/inter.woff2")), { kind: "file", path: join(site, "assets", "fonts", "inter.woff2"), entry: false })
  assert.deepEqual(await verifyFilePreview(asset("notes.txt")), { kind: "refused", reason: "type" })
  assert.deepEqual(await verifyFilePreview(asset(".env")), { kind: "refused", reason: "outside" })
  assert.deepEqual(await verifyFilePreview(asset("..%2Foutside.css")), { kind: "refused", reason: "outside" })
  // A literal `..` is resolved by the URL itself, which then climbs out of its own signature.
  assert.deepEqual(await verifyFilePreview(asset("../outside.css")), { kind: "invalid" })
  assert.deepEqual(await verifyFilePreview(asset("escape.css")), { kind: "refused", reason: "outside" }, "a symlink out of the folder is refused")
  assert.deepEqual(await verifyFilePreview(asset("missing.css")), { kind: "refused", reason: "outside" })
  // What a 3-D page fetches is a page's asset too; a link beside the page reaches into the project it was read in, and
  // no further, and nothing hidden there.
  await writeFile(join(site, "assets", "chair.glb"), "glTF")
  assert.deepEqual(await verifyFilePreview(asset("assets/chair.glb")), { kind: "file", path: join(site, "assets", "chair.glb"), entry: false })
  const chairs = join(root, "chairs")
  await mkdir(join(chairs, "walk"), { recursive: true })
  await mkdir(join(chairs, "shared", "lib"), { recursive: true })
  await mkdir(join(chairs, ".private"), { recursive: true })
  await writeFile(join(chairs, "walk", "viewer.html"), "<!doctype html><script type=module src=lib/three.js></script>")
  await writeFile(join(chairs, "shared", "lib", "three.js"), "export {}")
  await writeFile(join(chairs, ".private", "key.json"), "{}")
  await symlink("../shared/lib", join(chairs, "walk", "lib"))
  await symlink("../.private", join(chairs, "walk", "private"))
  await symlink(root, join(chairs, "walk", "up"))
  const viewer = join(chairs, "walk", "viewer.html")
  const real = await realpath(chairs)
  const signedViewer = fileIdentity(await stat(viewer))
  const linked = (relative: string, grantRoot?: string) => filePreviewUrl(viewer, signedViewer, { folder: true, ...(grantRoot && { root: grantRoot }) }).replace(/\/viewer\.html$/, `/${relative}`)
  assert.deepEqual(await verifyFilePreview(linked("lib/three.js", real)), { kind: "file", path: join(real, "shared", "lib", "three.js"), entry: false }, "a link into the project serves")
  assert.deepEqual(await verifyFilePreview(linked("lib/three.js")), { kind: "refused", reason: "outside" }, "without the project, only the page's folder")
  assert.deepEqual(await verifyFilePreview(linked("private/key.json", real)), { kind: "refused", reason: "outside" }, "nothing hidden in the project")
  assert.deepEqual(await verifyFilePreview(linked("up/outside.css", real)), { kind: "refused", reason: "outside" }, "nothing outside the project")
  const lone = filePreviewUrl(join(site, "style.css"), fileIdentity(await stat(join(site, "style.css"))))
  assert.deepEqual(await verifyFilePreview(lone.replace(/\/style\.css$/, "/index.html")), { kind: "invalid" }, "a file's URL is no grant on its folder")

  // What each type may do once loaded.
  for (const type of ["image/png", "image/jpeg", "video/mp4", "audio/mpeg", "font/woff2"])
    assert.deepEqual(filePolicyHeaders(type), { "x-content-type-options": "nosniff" }, `${type} carries no policy`)
  assert.equal(filePolicyHeaders("image/svg+xml")["content-security-policy"], SVG_POLICY)
  assert.equal(SVG_POLICY, "default-src 'none'; style-src 'unsafe-inline'; sandbox")
  assert.equal(filePolicyHeaders("text/html; charset=utf-8")["content-security-policy"], PAGE_POLICY)
  assert.equal(PAGE_POLICY, "sandbox allow-scripts allow-forms allow-popups")
  for (const type of ["text/plain", "application/json", "text/css", "text/javascript", "application/pdf", undefined])
    assert.equal(filePolicyHeaders(type)["content-security-policy"], INERT_POLICY, `${type} is inert opened directly`)
  for (const type of ["image/png", "text/html", undefined]) assert.equal(filePolicyHeaders(type)["x-content-type-options"], "nosniff")

  // A page reports its height first thing, spliced in by bytes, never re-encoded.
  const latin = Buffer.concat([Buffer.from("<!DOCTYPE html><html><HEAD lang=fr><meta charset=iso-8859-1></HEAD><body>caf"), Buffer.from([0xe9]), Buffer.from("</body></html>")])
  const fitted = fitPage(latin)
  assert.ok(fitted.includes(Buffer.from([0x63, 0x61, 0x66, 0xe9])), "the page's own bytes stay")
  assert.ok(fitted.toString("latin1").startsWith("<!DOCTYPE html><html><HEAD lang=fr><script>"))
  assert.ok(fitted.toString("latin1").includes(PAGE_HEIGHT_MESSAGE))
  assert.ok(fitted.toString("latin1").includes(PAGE_FIT_SCRIPT), "the script the transcript's previews are checked against, whether the page drew anything included")
  assert.ok(fitPage(Buffer.from("<!doctype html><p>bare")).toString().startsWith("<!doctype html><script>"))
  assert.ok(fitPage(Buffer.from("<p>fragment")).toString().startsWith("<script>"))
  const served = await fileResponse(await localFile(join(site, "index.html")), join(site, "index.html"), new Request("http://local/page", { headers: { range: "bytes=0-9" } }), { cacheable: true })
  const body = await served.text()
  assert.equal(served.status, 200, "a page is served whole, never a range")
  assert.equal(served.headers.get("content-type"), "text/html")
  assert.equal(Number(served.headers.get("content-length")), Buffer.byteLength(body))
  assert.match(body, /^<!doctype html><html><head><script>/)
  const font = await fileResponse(await localFile(join(site, "assets", "fonts", "inter.woff2")), join(site, "assets", "fonts", "inter.woff2"), new Request("http://local/font"), { cacheable: true, crossOrigin: true })
  assert.equal(font.headers.get("access-control-allow-origin"), "*", "a sandboxed page's fonts and modules load across its opaque origin")
  await font.body?.cancel()
  const picture = await fileResponse(await localFile(join(site, "assets", "hero.png")), join(site, "assets", "hero.png"), new Request("http://local/picture"), { cacheable: true })
  assert.equal(picture.headers.get("cache-control"), "private, max-age=3600", "a signed version may be kept")
  assert.equal(picture.headers.get("access-control-allow-origin"), null)
  await picture.body?.cancel()

  // Sizes from headers alone.
  const sizes: [string, Buffer, string, { width: number; height: number } | undefined][] = [
    ["wide.png", pngHeader(2880, 1800), "image/png", { width: 2880, height: 1800 }],
    ["tiny.png", PNG_1x1, "image/png", { width: 1, height: 1 }],
    ["anim.gif", Buffer.from("474946383961400120000000", "hex"), "image/gif", { width: 320, height: 32 }],
    ["vector.svg", Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630"><rect/></svg>'), "image/svg+xml", { width: 1200, height: 630 }],
    ["sized.svg", Buffer.from('<svg width="640px" height="320" xmlns="http://www.w3.org/2000/svg"/>'), "image/svg+xml", { width: 640, height: 320 }],
    ["recording.mp4", mp4(1920, 1080), "video/mp4", { width: 1920, height: 1080 }],
    ["portrait.mp4", mp4(1920, 1080, true), "video/mp4", { width: 1080, height: 1920 }],
    ["broken.mp4", Buffer.from("not a video at all"), "video/mp4", undefined],
    ["huge.png", pngHeader(1 << 20, 10), "image/png", undefined],
  ]
  // A JPEG whose size sits past a 6 KB EXIF block, beyond the first read.
  const exif = Buffer.alloc(6000 + 4)
  exif.writeUInt16BE(0xffe1, 0)
  exif.writeUInt16BE(6002, 2)
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x84, 0x05, 0xa0])
  sizes.push(["photo.jpg", Buffer.concat([Buffer.from([0xff, 0xd8]), exif, sof, Buffer.alloc(64)]), "image/jpeg", { width: 1440, height: 900 }])
  const webp = Buffer.alloc(30)
  webp.write("RIFF", 0, "ascii")
  webp.write("WEBPVP8X", 8, "ascii")
  webp.writeUIntLE(799, 24, 3)
  webp.writeUIntLE(599, 27, 3)
  sizes.push(["photo.webp", webp, "image/webp", { width: 800, height: 600 }])
  for (const [name, bytes, mimeType, expected] of sizes) {
    await writeFile(join(root, name), bytes)
    assert.deepEqual(await dimensionsOf(join(root, name), mimeType), expected, name)
  }

  // A transcript's previews: sizes and posters come back with the read; outside the Thread's folders only media, pages and PDFs are read.
  const project = join(root, "project")
  const elsewhere = join(root, "elsewhere")
  const data = join(root, "thread-data")
  await mkdir(project)
  await mkdir(elsewhere)
  await mkdir(data)
  execFileSync("git", ["init", "-q", project])
  await writeFile(join(elsewhere, "id_rsa"), "-----BEGIN OPENSSH PRIVATE KEY-----\n")
  await writeFile(join(elsewhere, "requests.har"), "{\"log\":{\"entries\":[]}}")
  await writeFile(join(elsewhere, "shot.png"), pngHeader(2880, 1800))
  await writeFile(join(elsewhere, "report.html"), "<!doctype html><title>Report</title>")
  await writeFile(join(elsewhere, "recording.mp4"), mp4(1280, 720))
  await writeFile(join(data, "notes.md"), "# Notes")
  await writeFile(join(project, "notes.txt"), "inside")
  const files = new ConversationFiles(new Git(), new ArtifactPreviews(() => []))
  const preview = (path: string) => files.read(project, path, async () => data, "preview")
  for (const secret of ["id_rsa", "requests.har"]) {
    const withheld = await preview(join(elsewhere, secret))
    assert.match(withheld.withheld ?? "", /outside this Thread's folders/, secret)
    assert.equal(withheld.contents, "")
    assert.equal(withheld.previewUrl, undefined)
  }
  assert.equal((await files.read(project, join(elsewhere, "id_rsa"))).contents, "-----BEGIN OPENSSH PRIVATE KEY-----\n", "opening it on purpose still reads it")
  assert.equal((await preview("notes.txt")).contents, "inside")
  assert.equal((await preview(join(data, "notes.md"))).contents, "# Notes", "the Thread's data folder is its own")
  const newData = join(root, "owned-thread-data")
  await mkdir(newData)
  await writeFile(join(newData, "new.md"), "# New proof")
  const migratedPreview = (path: string) => files.read(project, path, async () => [newData, data], "preview")
  assert.equal((await migratedPreview(join(newData, "new.md"))).contents, "# New proof")
  assert.equal((await migratedPreview(join(data, "notes.md"))).contents, "# Notes", "legacy app output remains previewable")
  assert.match((await migratedPreview(join(elsewhere, "id_rsa"))).withheld ?? "", /outside this Thread's folders/)
  const image = await preview(join(elsewhere, "shot.png"))
  assert.equal(image.withheld, undefined)
  assert.equal(image.width, 2880)
  assert.equal(image.height, 1800)
  assert.match(image.thumbnailUrl ?? "", /\?rendition=thumbnail$/)
  const video = await preview(join(elsewhere, "recording.mp4"))
  assert.deepEqual([video.media, video.width, video.height], ["video", 1280, 720])
  // A poster only where Mako's video helper is there to take one; without, a viewer draws the video's own frame.
  if (await videoPosters()) assert.match(video.posterUrl ?? "", /\?rendition=poster$/)
  else assert.equal(video.posterUrl, undefined)
  const report = await preview(join(elsewhere, "report.html"))
  assert.equal(report.mimeType, "text/html")
  assert.ok(report.previewUrl && (await verifyFilePreview(report.previewUrl)).kind === "file", "a page comes with its folder grant")
  // A page in the project reaches the project's shared library through a link beside it; one outside it doesn't.
  await mkdir(join(project, "walk"))
  await mkdir(join(project, "shared"))
  await writeFile(join(project, "shared", "three.js"), "export {}")
  await writeFile(join(project, "walk", "viewer.html"), "<!doctype html><title>Viewer</title>")
  await symlink("../shared", join(project, "walk", "lib"))
  await symlink(join(project, "shared"), join(elsewhere, "lib"))
  const libraryOf = async (page: string) => verifyFilePreview((await preview(page)).previewUrl!.replace(/\/[^/]+\.html$/, "/lib/three.js"))
  assert.equal((await libraryOf(join(project, "walk", "viewer.html"))).kind, "file", "a page in the project loads its linked library")
  assert.deepEqual(await libraryOf(join(elsewhere, "report.html")), { kind: "refused", reason: "outside" }, "a page outside the Thread's folders keeps to its own")

  // Thumbnails, once per file version, made with sharp; posters by the video helper, never an FFmpeg.
  {
    const sharp = (await import("sharp")).default
    const picture = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 160 } } }).png().toBuffer()
    const still = join(root, "still.png")
    await writeFile(still, await picture(1920, 1200))
    let runs = 0
    const renditions = new MediaRenditions({ folder: join(root, "renditions"), helper: async () => { runs += 1; return posterHelper() } })
    const thumbnail = await renditions.rendition(still, fileIdentity(await stat(still)), "thumbnail")
    assert.deepEqual(await dimensionsOf(thumbnail!, "image/png"), { width: 640, height: 400 }, "a thumbnail keeps its picture's shape")
    const [one, two] = await Promise.all([0, 1].map(async () => renditions.rendition(still, fileIdentity(await stat(still)), "thumbnail")))
    assert.equal(one, thumbnail)
    assert.equal(two, thumbnail)
    assert.equal(runs, 0, "a picture's rendition needs no video helper")
    // A picture alone in the column draws the `inline` rendition, kept by what the picture holds: Mako's copies of
    // one attachment (the staged file, the one a conversation keeps) share it, and a rewritten file gets its own.
    const wide = join(root, "wide.png")
    await writeFile(wide, await picture(3840, 2160))
    const inline = await renditions.rendition(wide, fileIdentity(await stat(wide)), "inline")
    assert.deepEqual(await dimensionsOf(inline!, "image/png"), { width: 1440, height: 810 }, "sized for a picture's box, in its shape")
    const copy = join(root, "kept-copy-of-wide.png")
    await copyFile(wide, copy)
    const [first, second] = await Promise.all([wide, copy].map(async (path) => renditions.rendition(path, fileIdentity(await stat(path)), "inline")))
    assert.deepEqual([first, second], [inline, inline], "a copy of the same picture draws the same rendition")
    assert.notEqual(await renditions.rendition(wide, fileIdentity(await stat(wide)), "thumbnail"), inline, "each size is its own file")
    await writeFile(copy, await readFile(still))
    assert.notEqual(await renditions.rendition(copy, fileIdentity(await stat(copy)), "inline"), inline, "a rewritten file gets a new one")
    // Served by the signed URL of the file itself, asked for at that size; the bare URL is still the original.
    const signedWide = filePreviewUrl(wide, fileIdentity(await stat(wide)))
    const served = await readSignedFile(new Request(`${signedWide}?rendition=inline`), renditions)
    assert.equal(served.status, 200)
    assert.equal(Number(served.headers.get("content-length")), (await stat(inline!)).size, "the rendition's bytes, not the picture's")
    await served.body?.cancel()
    const original = await readSignedFile(new Request(signedWide), renditions)
    assert.equal(Number(original.headers.get("content-length")), (await stat(wide)).size, "the lightbox's URL serves the original")
    await original.body?.cancel()
    const unknown = await readSignedFile(new Request(`${signedWide}?rendition=enormous`), renditions)
    assert.equal(Number(unknown.headers.get("content-length")), (await stat(wide)).size, "a size nobody makes is the file")
    await unknown.body?.cancel()
    assert.equal((await readSignedFile(new Request(`${signedWide.replace(/\/[a-f0-9]{64}\//, `/${"0".repeat(64)}/`)}?rendition=inline`), renditions)).status, 404, "a URL this host didn't sign gets no rendition either")
    const helper = await posterHelper()
    if (helper) {
      // A one-second clip the helper itself encodes (ten grey 640×360 pictures), written as Mako writes recordings.
      const clip = join(root, "clip.mp4")
      const writer = new Mp4Writer(clip, 100)
      let writing: Promise<void> = Promise.resolve()
      const encoder = new VideoHelper(helper, { kind: "frames" }, { fps: 10, keyint: 10, quality: 85 }, {
        unit: (packet) => void (writing = writing.then(() => writer.add(packet, packet.sequence * 100))),
        ended: () => {},
      })
      for (let index = 0; index < 10; index++)
        await new Promise<void>((resolve, reject) => encoder.picture("rgb", index, index * 100, Buffer.alloc(640 * 360 * 3, 90 + index * 10), { width: 640, height: 360 }, (error) => (error ? reject(error) : resolve())))
      encoder.close()
      await encoder.exited
      await writing
      await writer.finish()
      const posterPath = await renditions.rendition(clip, fileIdentity(await stat(clip)), "poster")
      assert.ok(posterPath?.endsWith(".jpg"))
      assert.deepEqual(await dimensionsOf(posterPath!, "image/jpeg"), { width: 640, height: 360 })
      assert.equal(await renditions.rendition(join(root, "broken.mp4"), fileIdentity(await stat(join(root, "broken.mp4"))), "poster"), null)
      const none = new MediaRenditions({ folder: join(root, "none"), helper: async () => undefined })
      assert.equal(await none.rendition(clip, fileIdentity(await stat(clip)), "poster"), null, "no helper, no poster")
      // Nothing looks for an FFmpeg: the poster above was made with none asked of PATH.
      assert.doesNotMatch(await readFile(new URL("../packages/host/src/workspaces/media-renditions.ts", import.meta.url), "utf8"), /findExecutable|hostExecFile/)
    } else console.log("Mako's video helper isn't built here; no poster was made")
  }

  console.log("Media serving: signed URLs expire and pin the file, page grants serve only their assets, each type carries its policy, pages fit their frames, sizes come from headers, previews outside the Thread's folders stay links")
} finally {
  await rm(root, { recursive: true, force: true })
}
