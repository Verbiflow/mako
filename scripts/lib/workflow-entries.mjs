/**
 * What CI's workflows start Node on without npm, read from their `run:` lines (and those of the repository's own
 * composite actions): the `.npmrc` that loads the launch guard into what npm starts doesn't reach these, so each takes
 * the guard as its first import (`scripts/test-credential-seal.ts` holds them to it). Inline code (`node -e`, a heredoc
 * on stdin) is listed apart: it can't take an import, and runs no harness.
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { parse } from "yaml"
import { z } from "zod"

const ROOT = join(import.meta.dirname, "..", "..")

/** The steps of a workflow's jobs or a composite action: the only places a `run:` command goes. */
const Steps = z.array(z.object({ run: z.string().optional() })).default([])
const Commands = z.union([
  z.object({ jobs: z.record(z.string(), z.object({ steps: Steps })) }).transform(({ jobs }) => Object.values(jobs).flatMap(({ steps }) => steps)),
  z.object({ runs: z.object({ steps: Steps }) }).transform(({ runs }) => runs.steps),
])

/** Every `run:` line of every workflow and composite action, with the file it's in. */
function runLines() {
  const files = [
    ...readdirSync(join(ROOT, ".github", "workflows")).filter((name) => /\.ya?ml$/.test(name)).map((name) => join(".github", "workflows", name)),
    ...readdirSync(join(ROOT, ".github", "actions")).map((name) => join(".github", "actions", name, "action.yml")),
  ]
  const lines = []
  for (const file of files) {
    let text
    try { text = readFileSync(join(ROOT, file), "utf8") } catch { continue }
    for (const { run } of Commands.parse(parse(text))) {
      if (run === undefined) continue
      // A line continued with `\` (or PowerShell's backtick) is one command.
      for (const line of run.replace(/[\\`]\r?\n/g, " ").split("\n")) lines.push({ file, line: line.trim(), block: run })
    }
  }
  return lines
}

/** A command's words, the shell's own separators split off. */
const commands = (line) => line.split(/&&|\|\||;|\||&|\$\(|\(|`/).map((part) => part.trim().split(/\s+/).filter(Boolean))

/**
 * Each file a workflow starts with Node directly, by its repository path, and where; and each inline `node -e`,
 * `node -p` or `node` reading code from its input, by its line. A `docker run` that starts Node inside a container is
 * the container's, not this checkout's.
 */
export function workflowEntries() {
  const entries = new Map()
  const inline = []
  for (const { file, line, block } of runLines()) {
    if (/^\s*#/.test(line)) continue
    for (const words of commands(line)) {
      // Past `env`, `xvfb-run -a` and assignments, to the program.
      let at = 0
      while (at < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at]) || ["env", "xvfb-run", "-a", "sudo", "-E", "time", "nice", "nohup"].includes(words[at]) || (words[at - 1] === "env" && words[at] === "-u") || words[at - 1] === "-u")) at += 1
      const [program, ...args] = words.slice(at)
      if (program !== "node" && program !== "tsx") continue
      const script = args.map((arg) => arg.replace(/^["']+|["')]+$/g, "")).find((arg) => /^(?:\.[\\/])?(?:scripts|packages|electron)[\\/]\S+\.[cm]?[jt]s$/.test(arg))
      if (script) {
        const path = script.replace(/^\.[\\/]/, "").replaceAll("\\", "/")
        entries.set(path, [...(entries.get(path) ?? []), file])
      } else if (args.some((arg) => /^(?:-e|-p|--eval|--print|--input-type=\S+|-)$/.test(arg)) || args.length === 0) inline.push({ file, line, block })
    }
  }
  return { entries, inline }
}

/**
 * The direct entries that start no test, each with why: they build, package, sign, publish or watch, and start no
 * harness. Every other direct entry takes the guard as its first import.
 */
export const NOT_TESTS = new Map([
  ["scripts/age-restored-build.mjs", "dates a restored build cache"],
  ["scripts/build-device-key.mjs", "builds a native helper"],
  ["scripts/build-file-events.mjs", "builds a native helper"],
  ["scripts/build-sleep-watch.mjs", "builds a native helper"],
  ["scripts/build-video-helper.mjs", "builds a native helper"],
  ["scripts/build-windows-helper.mjs", "builds a native helper"],
  ["scripts/check-public-text.mjs", "reads the diff's text"],
  ["scripts/ci-dependency-key.mjs", "hashes the lockfile for a cache key"],
  ["scripts/ci-install-electron.mjs", "installs Electron's binary"],
  ["scripts/ci-main-watch.mjs", "reads main's check runs"],
  ["scripts/driver-third-party-notices.mjs", "writes a notices file"],
  ["scripts/harness-bump-land.mjs", "opens and lands a version bump"],
  ["scripts/harness-release-watch.mjs", "reads harnesses' published versions"],
  ["scripts/linux-host/prepare.mjs", "prepares a Linux host build"],
  ["scripts/linux-host/release.mjs", "packages a Linux host build"],
  ["scripts/package-control-driver-linux.mjs", "packages the control driver"],
  ["scripts/package-control-driver-windows.mjs", "packages the control driver"],
  ["scripts/package-control-runtime.mjs", "packages the control runtime"],
  ["scripts/package-mac.mjs", "packages the app"],
  ["scripts/package-windows.mjs", "packages the app"],
  ["scripts/publish-harness-builds.mjs", "publishes pinned harness builds"],
  ["scripts/release-signing.mjs", "signs a release"],
  ["scripts/smoke-windows-install.mjs", "installs and opens the released app on a release runner, which holds no sign-in"],
  ["scripts/ui-vite-server.mjs", "serves the UI's pages to the checks"],
])

/** Whether the file at `path` (from the repository root) loads the launch guard as its first import. */
export function firstImportsGuard(path) {
  let text
  try { text = readFileSync(join(ROOT, path), "utf8") } catch { return false }
  const first = /^\s*import\s+(?:[^"'\n]+from\s+)?["']([^"']+)["']/m.exec(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""))
  return Boolean(first && /(?:^|\/)harness-launch-guard\.mjs(?:\?seal-only)?$/.test(first[1]))
}

/** Inline Node in a workflow can't take an import: it may read and print, never start a process. */
export const startsAProcess = (block) => /child_process|\bspawn|\bexecFile|\bexecSync|\bfork\(/.test(block)
