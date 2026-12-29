import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, renameSync, rmSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(import.meta.url)
const root = resolve(dirname(script), "..")

// A checkout without Command Line Tools can still publish through JXA. Packaged apps always ship the helper.
export function buildMacPublication({ required = false, output = join(root, "build/mako-publish") } = {}) {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    if (required) throw new Error("The publication helper builds only on arm64 macOS")
    return
  }
  const source = join(root, "native/publish-macos/main.c")
  const built = statSync(output, { throwIfNoEntry: false })
  if (built && built.mtimeMs >= Math.max(statSync(source).mtimeMs, statSync(script).mtimeMs)) return
  try {
    execFileSync("xcrun", ["--find", "clang"], { stdio: "ignore" })
  } catch (error) {
    if (required) throw error
    console.warn("clang unavailable. macOS publication can use osascript.")
    return
  }
  mkdirSync(dirname(output), { recursive: true })
  // A running host may publish from this checkout during a rebuild.
  const temporary = output + "-" + randomUUID()
  try {
    execFileSync("xcrun", ["clang", "-O2", "-Wall", "-Wextra", "-Werror", source, "-target", "arm64-apple-macosx12.0", "-o", temporary], { stdio: "inherit" })
    renameSync(temporary, output)
  } finally {
    rmSync(temporary, { force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script) buildMacPublication()
