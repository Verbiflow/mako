// Pool raw pairs. Averaging each trial's percentiles would give a different distribution.
import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const directory = process.argv[2]
const read = name => readFileSync(join(directory, name), "utf8")
const hz = Number(read("platform").split("\n")[0])
assert.ok(hz > 0)
const trials = readdirSync(directory).filter(name => /^[1-6]-(Ab|bA)\.json$/.test(name)).map(name => JSON.parse(read(name)))
assert.equal(trials.length, 6)
assert.equal(trials.filter(row => row.order === "Ab").length, 3)
assert.ok(trials.every(row => row.samples.length === 20))
const initial = trials.map(row => row.initial)
const warm = trials.flatMap(row => row.samples)

function stats(values) {
  assert.ok(values.every(Number.isFinite))
  values.sort((a, b) => a - b)
  const mid = values.length / 2
  return { median: (values[mid - 1] + values[mid]) / 2, p95: values[Math.ceil(values.length * 0.95) - 1] }
}
function stages(rows) {
  const keys = ["read", "verifiedInput", "pair", "treePipe", "runPipe", "auditMs"]
  return {
    pairs: rows.length,
    ...Object.fromEntries(keys.map(key => [key, stats(rows.map(row => row[key]))])),
    outsidePipes: stats(rows.map(row => row.pair - row.treePipe - row.runPipe)),
    staleReads: rows.reduce((sum, row) => sum + row.staleReads, 0),
  }
}

const resources = {}
for (const name of ["node", "worker", "editor", "observer"]) {
  const cpuMs = trials.map(({ resources: { before, after } }) =>
    (after[name].ticks - (name === "worker" ? 0 : before[name].ticks)) * 1000 / hz)
  resources[name] = { cpuMs: stats(cpuMs), rssKiB: stats(trials.map(row => row.resources.after[name].rssKiB)) }
}
console.log(JSON.stringify({
  bindMs: stats(trials.map(row => row.bindMs)),
  settleMs: stats(trials.map(row => row.settleMs)),
  startupEvents: trials.map(row => row.events),
  firstMs: stats(trials.map(row => row.firstMs)),
  initial: stages(initial),
  warm: stages(warm),
  resources,
}, null, 2))
