#!/usr/bin/env node
// Builds the mako-device-key helper for macOS packaging.
//
// The helper (native/device-key-macos/main.swift) holds this Mac's device signing key in the Secure Enclave and signs
// with it (`DeviceKeys` in packages/host/src/control/device-key.ts): grants, the key list, a runner's certificate. The
// key is hybrid: its P-256 half in the enclave on every Mac that has one, its ML-DSA-65 half there from macOS 26, built
// only by a compiler whose SDK has it (Swift 6.2, Xcode 26); an older one builds the P-256 half alone, and the host
// keeps the ML-DSA half as a software key. It ships beside the executable in Contents/MacOS, where the host looks for
// it; a checkout's hosts share this build, which `build:electron` makes.
//
// Output: build/mako-device-key (arm64, matching the app target).
// Skipped on other platforms, when swiftc is missing and when it won't compile, unless --require: without the helper the
// host keeps a software device key, so a Mac that can't build it still builds and packages a working Mako.
import { execFileSync } from "node:child_process"
import { mkdirSync, rmSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const require = args.includes("--require")
const index = args.indexOf("--output")
const output = index === -1 ? join(root, "build/mako-device-key") : args[index + 1]
const source = join(root, "native/device-key-macos/main.swift")

if (process.platform !== "darwin") {
  if (require) throw new Error("The device key helper builds only on macOS")
  process.exit(0)
}
if (args.includes("--if-fresh")) {
  const built = statSync(output, { throwIfNoEntry: false })
  if (built && built.mtimeMs >= statSync(source).mtimeMs) {
    console.log(`[device-key] ${output} is current`)
    process.exit(0)
  }
}
// Invoked through xcrun so the SDK resolves; the bare compiler path cannot load the standard library for the target.
try {
  execFileSync("xcrun", ["--find", "swiftc"], { encoding: "utf8" })
} catch {
  if (require) throw new Error("swiftc is required to build the device key helper; install the Command Line Tools")
  console.warn("[device-key] swiftc unavailable; this checkout's hosts keep a software device key")
  process.exit(0)
}
mkdirSync(dirname(output), { recursive: true })
// An older build left in place would ship as if it were this source's.
rmSync(output, { force: true })
try {
  execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", source, "-target", "arm64-apple-macosx12.0", "-o", output], { stdio: "inherit" })
} catch (error) {
  rmSync(output, { force: true })
  if (require) throw error
  console.warn("[device-key] the helper didn't compile; this checkout's hosts keep a software device key")
  process.exit(0)
}
execFileSync("chmod", ["755", output])
console.log(`[device-key] built ${output}`)
