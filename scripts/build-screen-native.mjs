#!/usr/bin/env node
// Builds mako-screen (native/screen, docs/screen-native.md) for this machine with Cargo:
//
//   build/mako-screen.node  the Node addon the host loads (packages/host/src/base/screen-native.ts). Built with the
//                           `addon` profile, which unwinds a panic into a JavaScript error instead of ending the host.
//   build/mako-screen       the standalone binary (mako-screen.exe on Windows): serve, view, bench and the glass to
//                           glass benchmark (`npm run bench:screen-native`).
//
// macOS links only system frameworks (ScreenCaptureKit, VideoToolbox, CoreMedia); Windows links Direct3D 11, Media
// Foundation and AMF's runtime, found on the machine when it has an AMD GPU; Linux links libxcb. OpenH264 is compiled
// in for the CPU path. Skipped without Cargo, unless --require; --if-fresh skips it when every source is older than
// both outputs. --cli builds only the binary, --addon only the addon.
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const workspace = join(root, "native/screen")
const args = process.argv.slice(2)
const require = args.includes("--require")
const only = args.includes("--cli") ? "cli" : args.includes("--addon") ? "addon" : undefined
const windows = process.platform === "win32"
const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(workspace, "target")

const library = { darwin: "libmako_screen_node.dylib", win32: "mako_screen_node.dll" }[process.platform] ?? "libmako_screen_node.so"
const outputs = [
  ...(only === "cli" ? [] : [{ built: join(target, "addon", library), to: join(root, "build/mako-screen.node"), cargo: ["--profile", "addon", "-p", "mako-screen-node"] }]),
  ...(only === "addon" ? [] : [{ built: join(target, "release", windows ? "mako-screen.exe" : "mako-screen"), to: join(root, windows ? "build/mako-screen.exe" : "build/mako-screen"), cargo: ["--release", "-p", "mako-screen-cli"] }]),
]

function skip(reason) {
  if (require) throw new Error(`mako-screen can't be built here: ${reason}`)
  console.warn(`[screen-native] ${reason}; skipped`)
  process.exit(0)
}

/** Every file Cargo reads to build it: the manifests, the lock file and each crate's sources. */
function sources(folder = workspace) {
  const files = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === "target") continue
    const path = join(folder, entry.name)
    if (entry.isDirectory()) files.push(...sources(path))
    else if (/\.(rs|toml|lock|cpp|h)$/.test(entry.name)) files.push(path)
  }
  return files
}

if (args.includes("--if-fresh")) {
  const newest = Math.max(...sources().map((file) => statSync(file).mtimeMs))
  if (outputs.every(({ to }) => (statSync(to, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= newest)) {
    console.log("[screen-native] build/mako-screen is current")
    process.exit(0)
  }
}

// A Finder-launched updater can inherit only the system PATH. Rustup's proxy still
// knows its toolchain when run by absolute path. Keep that lookup local to this build.
let cargoExecutable = "cargo"
const probe = () => spawnSync(cargoExecutable, ["--version"], { stdio: "ignore" })
let version = probe()
if (process.platform === "darwin" && version.error?.code === "ENOENT") {
  cargoExecutable = join(process.env.CARGO_HOME || join(homedir(), ".cargo"), "bin", "cargo")
  version = probe()
}
if (version.status !== 0) skip("Cargo isn't available")

mkdirSync(join(root, "build"), { recursive: true })
for (const { built, to, cargo } of outputs) {
  execFileSync(cargoExecutable, ["build", "--locked", ...cargo], { cwd: workspace, stdio: "inherit", env: { ...process.env, CARGO_TARGET_DIR: target } })
  copyFileSync(built, to)
  console.log(`[screen-native] ${to}: ${statSync(to).size} bytes`)
}
