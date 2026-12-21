#!/usr/bin/env node
// Builds the mako-file-events helper for macOS packaging.
//
// The helper (native/file-events-macos/main.c) hears file changes for the watcher child and reads the system's history
// of them (`MacFileEvents` in packages/host/src/workspaces/mac-file-events.ts). It ships beside the executable in
// Contents/MacOS, where the child looks for it; a checkout's hosts share this build, which `build:electron` makes.
//
// Output: build/mako-file-events (arm64, matching the app target).
// Skipped on other platforms and when clang is missing, unless --require: without the helper the child watches through
// @parcel/watcher, which drops events when many files change at once.
import { execFileSync } from "node:child_process"
import { mkdirSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const require = args.includes("--require")
const index = args.indexOf("--output")
const output = index === -1 ? join(root, "build/mako-file-events") : args[index + 1]
const source = join(root, "native/file-events-macos/main.c")

if (process.platform !== "darwin") {
  if (require) throw new Error("The file events helper builds only on macOS")
  process.exit(0)
}
if (args.includes("--if-fresh")) {
  const built = statSync(output, { throwIfNoEntry: false })
  if (built && built.mtimeMs >= statSync(source).mtimeMs) {
    console.log(`[file-events] ${output} is current`)
    process.exit(0)
  }
}
// Invoked through xcrun so the SDK resolves.
try {
  execFileSync("xcrun", ["--find", "clang"], { encoding: "utf8" })
} catch {
  if (require) throw new Error("clang is required to build the file events helper; install the Command Line Tools")
  console.warn("[file-events] clang unavailable; file changes are heard through @parcel/watcher")
  process.exit(0)
}
mkdirSync(dirname(output), { recursive: true })
execFileSync("xcrun", ["clang", "-O2", "-Wall", "-Wextra", "-Werror", source, "-framework", "CoreServices", "-target", "arm64-apple-macosx12.0", "-o", output], { stdio: "inherit" })
execFileSync("chmod", ["755", output])
console.log(`[file-events] built ${output}`)
