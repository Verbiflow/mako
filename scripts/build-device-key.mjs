#!/usr/bin/env node
// Builds the mako-device-key helper for macOS packaging.
//
// The helper (native/device-key-macos/main.swift) holds this Mac's device signing key in the Secure Enclave and signs
// with it (`DeviceKeys` in packages/host/src/control/device-key.ts): grants, the key list, a runner's certificate. It
// ships beside the executable in Contents/MacOS, where the host looks for it; a checkout's hosts share this build, which
// `build:electron` makes.
//
// Output: build/mako-device-key (arm64, matching the app target).
// Skipped on other platforms and when swiftc is missing, unless --require.
import { execFileSync } from "node:child_process"
import { mkdirSync, statSync } from "node:fs"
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
execFileSync("xcrun", ["swiftc", "-O", "-swift-version", "5", source, "-target", "arm64-apple-macosx12.0", "-o", output], { stdio: "inherit" })
execFileSync("chmod", ["755", output])
console.log(`[device-key] built ${output}`)
