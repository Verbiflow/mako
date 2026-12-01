import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { imageNameRank, looksLike, projectImage } from "@mako/host/git/project-image"
import { readPreference } from "@mako/host/contracts/preferences"
import {
  chooseProjectIcon,
  GENERATED_ICON_IDS,
  GENERATED_ICONS,
  generatedIcon,
  generatedIconFor,
  identityHash,
  isGeneratedIconId,
  projectIdentity,
  withProjectIcon,
} from "@/lib/project-icons"

/**
 * A project's icon (`project-icons.ts`, `git/project-image.ts`): which of the person's choice, the repository's own
 * picture, its GitHub owner's and a generated icon it wears; the generated one the same for a name on every device
 * and spread over the set; and the files the host takes as a repository's picture, read from a scratch folder.
 */

// Between 12 and 20 generated icons, each its own mark and hue.
assert.ok(GENERATED_ICONS.length >= 12 && GENERATED_ICONS.length <= 20, `${GENERATED_ICONS.length} icons`)
assert.equal(new Set(GENERATED_ICONS.map((icon) => icon.id)).size, GENERATED_ICONS.length, "ids are distinct")
assert.equal(new Set(GENERATED_ICONS.map((icon) => icon.hue)).size, GENERATED_ICONS.length, "hues are distinct")
for (const icon of GENERATED_ICONS) {
  assert.ok(icon.layers.length > 0, `${icon.id} draws something`)
  for (const [, d] of icon.layers) assert.match(d, /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/, `${icon.id}'s path is plain path data`)
}

// A project's identity is its name, whatever folder it's in on each Mac.
assert.equal(projectIdentity("/Users/ada/code/api"), "api")
assert.equal(projectIdentity("/srv/src/API/"), "api")
assert.equal(projectIdentity("api.git"), "api")
assert.equal(projectIdentity("C:\\work\\Api"), "api")
assert.equal(generatedIconFor(projectIdentity("/Users/ada/code/api")).id, generatedIconFor(projectIdentity("/Volumes/work/api")).id, "the same repository wears the same icon on two Macs")

// The hash is fixed: these are what every device computes, so a change to it changes every project's icon.
assert.equal(identityHash(""), 0x811c9dc5)
assert.equal(identityHash("a"), 0xe40c292c)
assert.equal(identityHash("mako"), identityHash("mako"))
const fixed = Object.fromEntries(["api", "mako", "site", "web", "docs"].map((name) => [name, generatedIconFor(name).id]))
assert.deepEqual(fixed, Object.fromEntries(["api", "mako", "site", "web", "docs"].map((name) => [name, GENERATED_ICON_IDS[identityHash(name) % GENERATED_ICON_IDS.length]])))

// Spread: 400 names reach every icon, none takes more than twice its share.
const counts = new Map<string, number>()
for (let index = 0; index < 400; index += 1) {
  const id = generatedIconFor(`project-${index}`).id
  counts.set(id, (counts.get(id) ?? 0) + 1)
}
assert.equal(counts.size, GENERATED_ICONS.length, "every icon is reached")
assert.ok(Math.max(...counts.values()) <= (2 * 400) / GENERATED_ICONS.length, `spread: ${JSON.stringify([...counts])}`)

// The order: the person's choice, the repository's picture, the owner's (alone under it), the generated icon.
const repo = "data:image/png;base64,UkVQTw=="
const owner = "data:image/png;base64,T1dORVI="
assert.deepEqual(chooseProjectIcon({ identity: "api", chosen: "wave", repositoryImage: repo, ownerImage: owner }), { kind: "generated", icon: generatedIcon("wave"), chosen: true })
assert.deepEqual(chooseProjectIcon({ identity: "api", repositoryImage: repo, ownerImage: owner }), { kind: "image", src: repo, source: "repository" })
assert.deepEqual(chooseProjectIcon({ identity: "api", ownerImage: owner }), { kind: "image", src: owner, source: "github" })
assert.deepEqual(chooseProjectIcon({ identity: "api", ownerImage: owner, ownerShared: true }), { kind: "generated", icon: generatedIconFor("api"), chosen: false }, "an owner's picture on two projects tells neither apart")
assert.deepEqual(chooseProjectIcon({ identity: "api", repositoryImage: null, ownerImage: null }), { kind: "generated", icon: generatedIconFor("api"), chosen: false })
assert.deepEqual(chooseProjectIcon({ identity: "api", chosen: "an-icon-from-a-newer-mako", repositoryImage: repo }), { kind: "image", src: repo, source: "repository" }, "a choice this build doesn't know is no choice")
assert.equal(isGeneratedIconId("arc"), true)
assert.equal(isGeneratedIconId("toString"), false)
assert.equal(isGeneratedIconId(undefined), false)

// The choice as the account keeps it: set, replaced and cleared by identity, and read by the preference's schema.
let chosen = withProjectIcon({}, "api", "grid")
chosen = withProjectIcon(chosen, "site", "moon")
chosen = withProjectIcon(chosen, "api", "arc")
assert.deepEqual(chosen, { api: "arc", site: "moon" })
assert.deepEqual(withProjectIcon(chosen, "api", null), { site: "moon" })
assert.deepEqual(readPreference("rail.projectIcons", chosen), chosen)
assert.equal(readPreference("rail.projectIcons", { api: 3 }), undefined, "a malformed value reads as none")

// File names: a logo or icon first, then an Apple touch icon, then a favicon; anything else isn't a picture of the project.
assert.equal(imageNameRank("logo.svg"), 3)
assert.equal(imageNameRank("Icon.PNG"), 3)
assert.equal(imageNameRank("app-icon.png"), 3)
assert.equal(imageNameRank("logo-dark.svg"), 3)
assert.equal(imageNameRank("apple-touch-icon.png"), 2)
assert.equal(imageNameRank("apple-touch-180.png"), 2)
assert.equal(imageNameRank("favicon.ico"), 1)
assert.equal(imageNameRank("favicon-32.png"), 1)
for (const other of ["logo.txt", "screenshot.png", "logos.png", "icon", "README.md", "iconography.png", "favicon.pdf"]) assert.equal(imageNameRank(other), 0, other)

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const SVG = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>')
assert.equal(looksLike("png", PNG), true)
assert.equal(looksLike("png", SVG), false)
assert.equal(looksLike("svg", SVG), true)
assert.equal(looksLike("svg", Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:abc")), false, "a Git LFS pointer isn't a picture")
assert.equal(looksLike("ico", Buffer.from([0, 0, 1, 0, 1, 0])), true)
assert.equal(looksLike("jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0])), true)
assert.equal(looksLike("webp", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])), true)

const root = mkdtempSync(join(tmpdir(), "mako-project-image-"))
const folder = (name: string, files: Record<string, Buffer | string>) => {
  const at = join(root, name)
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(join(at, path, ".."), { recursive: true })
    writeFileSync(join(at, path), bytes)
  }
  mkdirSync(at, { recursive: true })
  return at
}
const svgUrl = (bytes: Buffer) => `data:image/svg+xml;base64,${bytes.toString("base64")}`
const pngUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`
try {
  // None: a project with no picture of its own.
  assert.equal(await projectImage(folder("bare", { "README.md": "# bare", "src/index.ts": "export {}" })), undefined)
  // A logo beats a favicon wherever each is.
  assert.equal(await projectImage(folder("web", { "public/favicon.ico": Buffer.from([0, 0, 1, 0, 1, 0]), "docs/logo.svg": SVG })), svgUrl(SVG))
  // Of a kind, `.github/` comes before the top, and SVG before PNG.
  assert.equal(await projectImage(folder("kept", { "logo.png": PNG, ".github/logo.png": Buffer.concat([PNG, Buffer.from([1])]) })), pngUrl(Buffer.concat([PNG, Buffer.from([1])])))
  assert.equal(await projectImage(folder("both", { "icon.png": PNG, "icon.svg": SVG })), svgUrl(SVG))
  // An app's icons, as an Electron app or a web app keeps them: the app icon over the touch icon over the favicons.
  assert.equal(await projectImage(folder("app", { "public/icons/favicon-32.png": PNG, "public/icons/apple-touch-180.png": PNG, "public/icons/app-icon.png": Buffer.concat([PNG, Buffer.from([2])]) })), pngUrl(Buffer.concat([PNG, Buffer.from([2])])))
  // Of two favicons, the larger.
  assert.equal(await projectImage(folder("favicons", { "public/favicon-16.png": PNG, "public/favicon-32.png": Buffer.concat([PNG, Buffer.alloc(64)]) })), pngUrl(Buffer.concat([PNG, Buffer.alloc(64)])))
  // A logo whose bytes aren't a picture (an LFS pointer) gives way to the next that is; one too large is passed over.
  assert.equal(await projectImage(folder("lfs", { "logo.png": "version https://git-lfs.github.com/spec/v1\n", "public/favicon.png": PNG })), pngUrl(PNG))
  assert.equal(await projectImage(folder("huge", { "logo.png": Buffer.concat([PNG, Buffer.alloc(400_000)]) })), undefined)
  // A folder named like a picture isn't one; a relative or missing folder answers nothing.
  mkdirSync(join(folder("dir", {}), "logo.svg"))
  assert.equal(await projectImage(join(root, "dir")), undefined)
  assert.equal(await projectImage("relative/folder"), undefined)
  assert.equal(await projectImage(join(root, "missing")), undefined)
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log("project icons: choice order, stable generated icons, and repository pictures read from the folder")
