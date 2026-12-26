import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { helperExecArgv } from "@mako/host/base/helper-options"
import { HOST_NODE_OPTIONS } from "@mako/host/base/process-warnings"
import { WORKER_YOUNG_MB } from "@mako/host/base/worker-stop"

/**
 * Each of the host's workers has the young generation it names, not the host's: run with the host's options, a
 * process that clears the flag (`releaseWorkerYoungGenerations`) keeps its own 16 MB semi-spaces while a
 * `StoppableWorker` gets `WORKER_YOUNG_MB` and one naming 16 MB gets that. Before, V8 gave every worker the host's
 * 32 MB, and fourteen workers held 505 MB of heap with 225 MB of it in use. And every worker the host's process starts
 * names its size, since one naming none would get V8's own, up to 128 MB.
 *
 * A helper process the host forks (the watcher child, the git helper) has `HELPER_YOUNG_GENERATION`, after whatever
 * options it shares with the host under tsx: at V8's own sizes the watcher child's grew to 160 MB holding next to
 * nothing.
 */
const probe = `
import { getHeapSpaceStatistics } from "node:v8"
import { releaseWorkerYoungGenerations } from "@mako/host/base/worker-limits"
import { StoppableWorker } from "@mako/host/base/worker-stop"
const newSpace = () => getHeapSpaceStatistics().find((space) => space.space_name === "new_space").space_size / 1048576
const churn = "let keep = []; for (let i = 0; i < 3e6; i++) { keep.push({ i, s: 'x' + i }); if (keep.length > 3e5) keep = [] }"
eval(churn)
releaseWorkerYoungGenerations()
const worker = (limits) => new Promise((settle, fail) => {
  const code = churn + "; process.getBuiltinModule('node:worker_threads').parentPort.postMessage(process.getBuiltinModule('node:v8').getHeapSpaceStatistics().find((space) => space.space_name === 'new_space').space_size / 1048576)"
  const started = new StoppableWorker(code, { eval: true, ...(limits && { resourceLimits: limits }) })
  started.once("message", (mb) => { void started.terminate(); settle(mb) })
  started.once("error", fail)
})
eval(churn)
console.log(JSON.stringify({ host: newSpace(), plain: await worker(), named: await worker({ maxYoungGenerationSizeMb: 16 }), old: await worker({ maxOldGenerationSizeMb: 64 }) }))
`
const measured = z.record(z.string(), z.number()).parse(JSON.parse(execFileSync(process.execPath, [...process.execArgv, ...HOST_NODE_OPTIONS, "--input-type=module", "-e", probe], { encoding: "utf8" })))
assert.ok(measured.host! >= 16 && measured.host! <= 32, `the host keeps the young generation its options give it (${measured.host} MB)`)
assert.ok(measured.plain! <= WORKER_YOUNG_MB + 1, `a worker naming no size gets ${WORKER_YOUNG_MB} MB, not the host's (${measured.plain} MB)`)
assert.ok(measured.old! <= WORKER_YOUNG_MB + 1, `as does one naming only its old generation (${measured.old} MB)`)
assert.ok(measured.named! > WORKER_YOUNG_MB + 1 && measured.named! <= 16, `a worker naming its size gets that (${measured.named} MB)`)

// A helper the host forks, given the host's options as tsx would pass them on, takes its own young generation.
const helperProbe = "let keep = []; for (let i = 0; i < 3e6; i++) { keep.push({ i, s: 'x' + i }); if (keep.length > 3e5) keep = [] }; " +
  "console.log(process.getBuiltinModule('node:v8').getHeapSpaceStatistics().find((space) => space.space_name === 'new_space').space_size / 1048576)"
const helper = z.coerce.number().parse(execFileSync(process.execPath, [...HOST_NODE_OPTIONS, ...helperExecArgv("helper.ts"), "-e", helperProbe], { encoding: "utf8" }).trim())
assert.ok(helper < 16, `a helper the host forks keeps a small young generation, not the host's (${helper} MB)`)

// Every worker started in the host's process names its young generation, through `workerLimits` or outright.
const roots = ["packages/host/src", "packages/sessions/src"]
const unnamed: string[] = []
/** A call's arguments from just past its opening parenthesis to the one that closes it. */
const callText = (text: string, from: number): string => {
  let depth = 1, at = from
  for (; at < text.length && depth > 0; at += 1) {
    if (text[at] === "(") depth += 1
    else if (text[at] === ")") depth -= 1
  }
  return text.slice(from, at)
}
const walk = (folder: string): void => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (path.endsWith(".ts") && !path.endsWith(".d.ts")) {
      const text = readFileSync(path, "utf8")
      for (const found of text.matchAll(/new (?:Stoppable)?Worker\(/g)) {
        if (found[0].startsWith("new Stoppable")) continue
        const call = callText(text, found.index + found[0].length)
        if (!/workerLimits\(|maxYoungGenerationSizeMb/.test(call)) unnamed.push(`${path}:${text.slice(0, found.index).split("\n").length}`)
      }
    }
  }
}
for (const root of roots) walk(root)
assert.deepEqual(unnamed, [], "a worker in the host names its young generation (workerLimits)")
// And every helper the host forks is given its options (`helperExecArgv`).
const helperForks: string[] = []
const forks = (folder: string): void => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name)
    if (entry.isDirectory()) forks(path)
    else if (path.endsWith(".ts") && !path.endsWith(".d.ts")) {
      const text = readFileSync(path, "utf8")
      for (const found of text.matchAll(/\bhostFork\(/g))
        if (!callText(text, found.index + found[0].length).includes("helperExecArgv(")) helperForks.push(`${path}:${text.slice(0, found.index).split("\n").length}`)
    }
  }
}
forks("packages/host/src")
assert.deepEqual(helperForks, [], "a helper the host forks has its young generation (helperExecArgv)")
console.log(`worker limits: host ${measured.host} MB, a worker ${measured.plain} MB, one naming 16 MB ${measured.named} MB, a helper ${helper} MB`)
