import { buildMacPublication } from "./build-mac-publication.mjs"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, readdirSync, rmdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const tsgo = resolve(root, "node_modules/@typescript/native-preview/bin/tsgo")
const vite = resolve(root, "node_modules/vite/bin/vite.js")
const npm = process.platform === "win32" ? "npm.cmd" : "npm"

/**
 * The shared packages emit first because everything downstream reads their
 * declarations: tsgo -b builds independent projects concurrently, so the
 * electron host and the browser extension can otherwise be checked before
 * the package dist directories exist (TS2307 on a clean tree). Once that gate lands, the
 * remaining tsgo -b covers electron plus both noEmit projects, and vite, the
 * extension and the preload bundle run alongside it. Each lane prefixes
 * its output so interleaved logs stay attributable; every lane runs to
 * completion so one failure does not hide another's diagnostics.
 */
function lane(name, command, args) {
  return new Promise((resolveLane, reject) => {
    // Windows runs npm's `.cmd` shim only through a shell (Node refuses to spawn a batch file without one).
    const child = spawn(command, args, { cwd: root, shell: command.endsWith(".cmd") })
    const tag = `[${name}]`
    child.stdout.on("data", (chunk) => {
      process.stdout.write(chunk.toString().split("\n").join(`\n${tag} `))
    })
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk.toString().split("\n").join(`\n${tag} `))
    })
    // An error can precede close. Keep ownership until the child's pipes close too.
    let failure
    child.on("error", (error) => { failure = error })
    child.once("close", (code, signal) => {
      if (failure) reject(failure)
      else if (code === 0) resolveLane()
      else reject(new Error(`${name} exited ${signal ?? code}`))
    })
  })
}

async function build() {
  buildMacPublication()
  await lane("cursor-sdk", process.execPath, ["scripts/patch-cursor-sdk.mjs"])
  await lane("sdk-schemas", process.execPath, ["scripts/patch-sdk-schemas.mjs"])
  await lane("prune", process.execPath, ["scripts/prune-host-output.mjs"])

  await lane("packages", process.execPath, [tsgo, "-b", "packages/sessions", "packages/git", "packages/lazy", "packages/control"])

  await lane("runtime-and-host", process.execPath, [tsgo, "-b", "packages/control-runtime", "packages/host", "packages/client"])

  const lanes = await Promise.allSettled([
    lane("tsgo", process.execPath, [tsgo, "-b"]),
    lane("preload", process.execPath, ["scripts/build-preload.mjs"]),
    lane("browser-ext", npm, ["run", "build:browser-extension"]),
    lane("vite", process.execPath, [vite, "build"]),
  ])

  const failed = lanes.filter((result) => result.status === "rejected")
  if (failed.length > 0) {
    throw new Error(failed.map((failure) => failure.reason.message).join("\n"))
  }

  // The packaged main process: what tsgo just emitted, bundled (scripts/bundle-main.mjs).
  await lane("main-bundle", process.execPath, ["scripts/bundle-main.mjs"])
}

const lock = resolve(root, ".mako-build.lock")

function describeOwner() {
  try {
    const [marker] = readdirSync(lock)
    const match = /^(\d+)-(\d+)-[a-f0-9-]{36}$/.exec(marker)
    if (match) return `PID ${match[1]}, started ${new Date(Number(match[2])).toISOString()}`
  } catch {
    // A competing build can finish while we read its marker.
  }
  return "owner unavailable"
}

function acquireBuild() {
  const marker = resolve(lock, `${process.pid}-${Date.now()}-${randomUUID()}`)
  try {
    mkdirSync(lock)
  } catch (error) {
    if (error.code !== "EEXIST") throw error
    throw new Error(
      `Build locked (${describeOwner()}). Retry npm run build after it finishes. ` +
      `After an interruption, verify the build and all its children have stopped in this checkout before removing ${lock}.`,
    )
  }
  try {
    mkdirSync(marker)
  } catch (error) {
    rmdirSync(lock)
    throw error
  }
  return marker
}

try {
  const marker = acquireBuild()
  try {
    await build()
  } finally {
    // Never remove a successor's marker or unlock on abrupt process exit.
    rmdirSync(marker)
    rmdirSync(lock)
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
