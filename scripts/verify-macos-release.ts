import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream, existsSync, lstatSync, readlinkSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { promisify } from "node:util"
import { parse } from "yaml"
import { verifyDeveloperId } from "./mac-release-signing.mjs"

const run = promisify(execFile)
const release = resolve(process.cwd(), "release")
const app = join(release, "mac-arm64", "Mako.app")
const dmg = join(release, "Mako-arm64.dmg")
const zip = join(release, "Mako-arm64.zip")
const notarized = process.argv.includes("--notarized") || process.env.MAKO_REQUIRE_SIGNING === "1"
const team = process.env.MAKO_MAC_TEAM_ID

async function verifyApp(path: string) {
  assert.ok(lstatSync(path).isDirectory())
  await verifyDeveloperId(path, team)
  await run("spctl", ["--assess", "--type", "execute", "--verbose=4", path])
  await run("xcrun", ["stapler", "validate", path])
  const { stderr } = await run("codesign", ["--display", "--verbose=4", path])
  const hash = /^CDHash=([0-9a-f]+)$/m.exec(stderr)?.[1]
  assert.ok(hash, "Missing signed code directory hash")
  return hash
}

for (const path of [
  app,
  dmg,
  `${dmg}.blockmap`,
  zip,
  `${zip}.blockmap`,
  join(release, "latest-mac.yml"),
]) {
  assert.ok(existsSync(path), `Missing release artifact: ${path}`)
}

const executable = join(app, "Contents", "MacOS", "Mako")
const { stdout: executableType } = await run("file", [executable])
assert.match(executableType, /Mach-O 64-bit executable arm64/)
const { stdout: bundleIdentifier } = await run("plutil", [
  "-extract",
  "CFBundleIdentifier",
  "raw",
  "-o",
  "-",
  join(app, "Contents", "Info.plist"),
])
assert.equal(bundleIdentifier.trim(), "dev.mako.app")
let signedHash
if (notarized) {
  signedHash = await verifyApp(app)
  await verifyDeveloperId(dmg, team)
  await run("xcrun", ["stapler", "validate", dmg])
  await run("spctl", [
    "--assess",
    "--type",
    "open",
    "--context",
    "context:primary-signature",
    "--verbose=4",
    dmg,
  ])
  const feed = parse(await readFile(join(release, "latest-mac.yml"), "utf8"))
  for (const file of [dmg, zip]) {
    const entry = feed.files.find((item: { url: string }) => item.url === basename(file))
    const digest = createHash("sha512")
    for await (const chunk of createReadStream(file)) digest.update(chunk)
    assert.equal(entry?.sha512, digest.digest("base64"), "Update feed must match the final artifact")
  }
} else {
  await run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app])
}

const mount = await mkdtemp(join(tmpdir(), "mako-dmg-"))
let attached = false
try {
  await run("hdiutil", [
    "attach",
    dmg,
    "-nobrowse",
    "-readonly",
    "-mountpoint",
    mount,
  ])
  attached = true
  assert.ok(lstatSync(join(mount, "Mako.app")).isDirectory())
  if (notarized) assert.equal(await verifyApp(join(mount, "Mako.app")), signedHash)
  assert.ok(lstatSync(join(mount, "Applications")).isSymbolicLink())
  assert.equal(readlinkSync(join(mount, "Applications")), "/Applications")
} finally {
  if (attached) await run("hdiutil", ["detach", mount])
  await rm(mount, { recursive: true, force: true })
}

const { stdout: archiveEntries } = await run(
  join(process.cwd(), "node_modules", ".bin", "asar"),
  ["list", join(app, "Contents", "Resources", "app.asar")],
  { maxBuffer: 16 * 1024 * 1024 }
)
assert.match(
  archiveEntries,
  /node_modules\/@mako\/sessions\/dist\/index\.js/
)
const { stdout: zipEntries } = await run("unzip", ["-Z1", zip], {
  maxBuffer: 16 * 1024 * 1024,
})
assert.match(zipEntries, /^Mako\.app\//m)

if (notarized) {
  const extracted = await mkdtemp(join(tmpdir(), "mako-zip-"))
  try {
    await run("ditto", ["-x", "-k", zip, extracted])
    assert.equal(await verifyApp(join(extracted, "Mako.app")), signedHash)
  } finally {
    await rm(extracted, { recursive: true, force: true })
  }
}

console.log(
  `macOS release artifacts passed architecture, identity, DMG layout, ZIP, and${
    notarized ? " notarization" : " unsigned-release"
  } checks`
)
