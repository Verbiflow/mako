import assert from "node:assert/strict"
import { buildBytes, buildProcess, FinCostSampler } from "@mako/host/conversations/fin-cost-sampler"
import { readProcessTable, type ProcessRow } from "@mako/host/usage/mako-footprint"

const row = (pid: number, ppid: number, rssMb: number, cpuSeconds: number, command: string): ProcessRow =>
  ({ pid, ppid, rssKb: rssMb * 1024, cpuPercent: 0, cpuSeconds, command })

let now = 0
let table: ProcessRow[] = []
const owned = [
  { pid: 10, owner: "cursor-fin" },
  { pid: 20, owner: "codex-fin" },
  { pid: 30, owner: "idle-session" },
]
const sampler = new FinCostSampler({ table: async () => table, owned: () => owned, now: () => now })
const fins = [
  { conversation: "cursor-fin", harness: "cursor" },
  { conversation: "codex-fin", harness: "codex" },
  { conversation: "not-started", harness: "claude" },
]

table = [
  row(1, 0, 900, 500, "/Applications/Mako.app/Contents/MacOS/Mako"),
  row(10, 1, 80, 100, "mako-cursor-sdk"),
  row(11, 10, 4, 1, "/bin/zsh -c git status"),
  row(20, 1, 160, 50, "/opt/codex/bin/codex app-server"),
  row(30, 1, 120, 10, "mako-cursor-sdk"),
]
assert.equal(await sampler.sample(fins), undefined, "the first reading only opens the window")

now = 10_000
table = [
  row(1, 0, 900, 520, "/Applications/Mako.app/Contents/MacOS/Mako"),
  row(10, 1, 90, 102, "mako-cursor-sdk"),
  row(11, 10, 4, 1.5, "/bin/zsh -c git status"),
  // Started since the last reading: all of its 30 s is this window's.
  row(12, 11, 600, 30, "/usr/local/bin/node /repo/node_modules/typescript/bin/tsc -b"),
  row(20, 1, 170, 53, "/opt/codex/bin/codex app-server"),
  row(30, 1, 120, 40, "mako-cursor-sdk"),
]
const readings = await sampler.sample(fins)
assert.ok(readings)
assert.equal(readings.length, 2, "a Fin whose provider isn't running gives no reading, and a session that isn't a Fin isn't read")
const [cursor, codex] = readings
assert.equal(cursor!.harness, "cursor")
assert.ok(Math.abs(cursor!.cores - 3.25) < 1e-9, `the provider and all it started, new processes in full: ${cursor!.cores}`)
assert.equal(cursor!.memoryBytes, (90 + 4 + 600) * 1024 * 1024)
assert.equal(cursor!.residentBytes, (90 + 4 + 600) * 1024 * 1024, "without a footprint read, resident size is the memory")
assert.equal(cursor!.build, true, "a tsc under the Fin's shell marks the reading a build's")
assert.deepEqual(codex, { harness: "codex", cores: 0.3, memoryBytes: 170 * 1024 * 1024, residentBytes: 170 * 1024 * 1024 }, "the Mako app's own time is no Fin's")

now = 10_500
assert.equal(await sampler.sample(fins), undefined, "a window under a second gives nothing and keeps the last reading")
now = 20_000
table = table.filter((entry) => entry.pid !== 12).map((entry) => (entry.pid === 10 ? { ...entry, cpuSeconds: 103 } : entry))
const after = await sampler.sample(fins)
assert.ok(after)
assert.ok(Math.abs(after[0]!.cores - 0.1) < 1e-9 && after[0]!.build === undefined, "once the build ends the Fin reads light again")

for (const [command, expected] of [
  ["cargo build --release", true],
  ["/usr/bin/xcodebuild -scheme App", true],
  ["npm run build:electron", true],
  ["pnpm test", true],
  ["go test ./...", true],
  ["node /repo/node_modules/.bin/vitest run", true],
  ["python3 -m pytest tests", true],
  ["node /usr/local/lib/node_modules/npm/bin/npm-cli.js run lint", false],
  ["npm install", false],
  ["/bin/zsh -lc rg foo", false],
  ["node /repo/scripts/serve.mjs", false],
  ["mako-cursor-sdk", false],
] as const) assert.equal(buildProcess(command), expected, command)

// What each conversation's running builds hold: the build and all it started, not its provider or a dev server's shell.
assert.deepEqual(buildBytes([
  row(10, 1, 80, 0, "mako-cursor-sdk"),
  row(11, 10, 4, 0, "/bin/zsh -c npm run typecheck"),
  row(12, 11, 60, 0, "npm run typecheck"),
  row(13, 12, 3000, 0, "/repo/node_modules/.bin/tsgo -b"),
  row(14, 10, 50, 0, "node /repo/scripts/serve.mjs"),
  row(20, 1, 160, 0, "/opt/codex/bin/codex app-server"),
], owned, ["cursor-fin", "codex-fin"]), new Map([["cursor-fin", 3060 * 1024 * 1024], ["codex-fin", 0]]))

// With footprints, a tree's memory is what it holds once: resident size counts the shared binary in each process.
{
  const MB = 1024 * 1024
  let clock = 0
  let rows: ProcessRow[] = [row(40, 1, 100, 10, "claude"), row(41, 40, 100, 1, "claude --mcp"), row(42, 40, 50, 1, "node mcp.js")]
  const asked: number[][] = []
  const counted = new FinCostSampler({
    table: async () => rows,
    owned: () => [{ pid: 40, owner: "claude-fin" }],
    // 42 isn't read (gone between the table and the read, or another user's): its resident size stands in.
    footprints: async (pids) => {
      asked.push([...pids])
      return new Map([[40, { bytes: 35 * MB, peakBytes: 40 * MB }], [41, { bytes: 20 * MB, peakBytes: 20 * MB }]])
    },
    now: () => clock,
  })
  await counted.sample([{ conversation: "claude-fin", harness: "claude" }])
  clock = 10_000
  rows = rows.map((entry) => ({ ...entry, cpuSeconds: entry.cpuSeconds + 1 }))
  const [claude] = (await counted.sample([{ conversation: "claude-fin", harness: "claude" }]))!
  assert.equal(claude!.memoryBytes, (35 + 20 + 50) * MB, "footprint where read, resident size where not")
  assert.equal(claude!.residentBytes, 250 * MB, "and the resident sum beside it")
  assert.deepEqual(asked.at(-1)?.sort(), [40, 41, 42], "the whole tree in one read")
  assert.equal(asked.length, 1, "the first reading, which only opens the window, reads no footprints")
}

// This machine's own table reads: every row has a pid, and some process has spent CPU time.
const live = await readProcessTable()
assert.ok(live.length > 1 && live.every((entry) => entry.pid > 0) && live.some((entry) => entry.cpuSeconds > 0))
console.log("Fin cost sampler: each Fin's provider and what it started, per harness, by physical footprint, new processes in full, builds marked, other sessions and the app left out; the live process table reads")
