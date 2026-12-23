import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { cp, mkdir, readFile, writeFile, stat } from "node:fs/promises"
import { createHash } from "node:crypto"
import { join, resolve } from "node:path"
import { resolveLocalIdentity } from "./mac-local-signing.mjs"

// Package an explicitly built, pinned source checkout. No upstream application,
// PATH entry, permissions or running process is changed by packaging.
const run = promisify(execFile)
const source = process.argv[2]
// Where the package goes: release/control-driver/<version> by default; an update build passes its own scratch folder.
const outputArgument = process.argv.slice(3).find((arg) => arg.startsWith("--output="))?.slice("--output=".length)
assert.equal(process.platform, "darwin", "The Mac driver recipe requires macOS")
assert.equal(process.arch, "arm64", "This recipe is validated for macOS ARM64; use a separately validated recipe for Intel Mac")
assert.ok(
  source && process.argv.slice(3).every((arg) => arg.startsWith("--output=")),
  "Usage: node scripts/package-control-driver.mjs <source checkout> [--output=<directory>]"
)
const root = resolve(source),
  vendor = resolve("vendor/cua-driver")
const manifest = JSON.parse(
  await readFile(join(vendor, "release.json"), "utf8")
)
const { stdout: head } = await run("git", ["-C", root, "rev-parse", "HEAD"])
assert.equal(
  head.trim(),
  manifest.base,
  "Driver source release must match the pinned base"
)
const { stdout: diff } = await run(
  "git",
  [
    "-C",
    root,
    "diff",
    "HEAD",
    "--",
    "libs/cua-driver/rust",
    "libs/cua-driver/wayland-helper",
  ],
  { maxBuffer: 8 * 1024 * 1024 }
)
const patch = await readFile(join(vendor, manifest.patch), "utf8")
assert.equal(
  diff,
  patch,
  "Source changes must match the reviewed release patch exactly"
)
const workspace = join(root, "libs/cua-driver/rust")
await run("cargo", ["build", "--release", "--locked", "-p", "cua-driver"], {
  cwd: workspace,
  // A cold build at two jobs on a busy Mac can pass 30 minutes; an update build passes more jobs and runs at niceness 10.
  timeout: 3600000,
  maxBuffer: 8 * 1024 * 1024,
  env: {
    ...process.env,
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "2",
    CUA_DRIVER_SOURCE_SHA: manifest.base + "-" + manifest.version,
  },
})
const binary = join(process.env.CARGO_TARGET_DIR ? resolve(workspace, process.env.CARGO_TARGET_DIR) : join(workspace, "target"), "release/cua-driver")
await stat(binary)
assert.equal((await run("lipo", ["-archs", binary])).stdout.trim(), "arm64", "Driver binary does not match the package target")
const identity = await resolveLocalIdentity(
  process.env.MAKO_LOCAL_SIGNING_IDENTITY
)
const output = resolve(outputArgument ?? join("release/control-driver", manifest.version))
const app = join(output, "CuaDriverLocal.app")
await mkdir(output, { recursive: true })
// Fail instead of silently replacing an already reviewed build artifact.
await mkdir(app)
await cp(
  join(workspace, "scripts/CuaDriverBundle/Contents"),
  join(app, "Contents"),
  { recursive: true, filter: (source) => !source.endsWith("/.gitkeep") }
)
await mkdir(join(app, "Contents/MacOS"), { recursive: true })
await cp(join(root, "LICENSE.md"), join(output, "LICENSE.md"))
await mkdir(join(app, "Contents/Resources"), { recursive: true })
await cp(
  join(root, "LICENSE.md"),
  join(app, "Contents/Resources/LICENSE-Cua.md")
)
// Every linked crate's licence and notices, beside Cua's own in the package and inside the app, before it is signed.
await run(process.execPath, ["scripts/driver-third-party-notices.mjs", root, join(output, "THIRD-PARTY-NOTICES-cua-driver.txt"), "--target=aarch64-apple-darwin"], { maxBuffer: 8 * 1024 * 1024 })
await cp(join(output, "THIRD-PARTY-NOTICES-cua-driver.txt"), join(app, "Contents/Resources/THIRD-PARTY-NOTICES-cua-driver.txt"))
await cp(binary, join(app, "Contents/MacOS/cua-driver"))
const plist = join(app, "Contents/Info.plist")
for (const [key, value] of Object.entries({
  CFBundleIdentifier: "com.trycua.driver.local",
  CFBundleName: "Cua Driver Local",
  CFBundleDisplayName: "Cua Driver Local",
  CFBundleExecutable: "cua-driver",
  CFBundleShortVersionString: manifest.version,
  CFBundleVersion: manifest.version,
})) {
  await run("/usr/bin/plutil", ["-replace", key, "-string", value, plist])
}
await run(
  "/usr/bin/codesign",
  [
    "--force",
    "--sign",
    identity,
    "--options",
    "runtime",
    "--timestamp=none",
    "--entitlements",
    join(workspace, "scripts/CuaDriver.entitlements"),
    app,
  ],
  { timeout: 60000 }
)
await run(
  "/usr/bin/codesign",
  [
    "--verify",
    "--deep",
    "--strict",
    "--test-requirement",
    `=identifier "com.trycua.driver.local" and certificate leaf = H"${identity}"`,
    app,
  ],
  { timeout: 60000 }
)
const { stdout: version } = await run(
  join(app, "Contents/MacOS/cua-driver"),
  ["--version"],
  { timeout: 10000 }
)
assert.equal(version.trim(), `cua-driver ${manifest.version}`)
const sha256 = (data) => createHash("sha256").update(data).digest("hex")
await writeFile(
  join(output, "provenance.json"),
  JSON.stringify(
    {
      ...manifest,
      platform: "darwin-arm64",
      identity,
      patchSha256: sha256(patch),
      binarySha256: sha256(
        await readFile(join(app, "Contents/MacOS/cua-driver"))
      ),
      distribution: "local-certificate-signed",
      notarized: false,
    },
    null,
    2
  )
)
console.log(app)
