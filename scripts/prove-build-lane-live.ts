import "./lib/scratch-git.mjs"
// Three real Claude Code CLIs each run `npm run typecheck` at once, through Mako's own live driver in a sealed home
// against the scripted model (no account; nothing leaves this machine), each in its own scratch checkout of this
// repository. Their Bash calls reach the build lane (`BuildLane`) through Claude's PreToolUse callback, as a host's
// would. A sampler sums the memory of every build under the three shells.
//
//   npx tsx scripts/prove-build-lane-live.ts alone [--evidence <dir>]
//     one agent: what one type check costs here, its peak and how long it runs
//   npx tsx scripts/prove-build-lane-live.ts room --peak-gb <n> [--evidence <dir>]
//     three agents, the lane reading this machine's free memory as a host does
//   npx tsx scripts/prove-build-lane-live.ts short --peak-gb <n> --spare-gb <n> [--evidence <dir>]
//     three agents, the lane reading a stand-in machine with only <n> GB to spare for builds
//
// Each heavy: run them one at a time, with nothing else building.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, symlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BUILD_WAIT_MOST_MS, type BuildPass } from "@mako/host/contracts/build-gate"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import { BuildLane } from "@mako/host/conversations/build-lane"
import { memoryKept } from "@mako/host/conversations/fin-capacity"
import { buildBytes } from "@mako/host/conversations/fin-cost-sampler"
import { installClaude } from "@mako/host/harnesses/claude/index"
import { readProcessTable, type ProcessRow } from "@mako/host/usage/index"
import { freeMemory } from "@mako/host/workspaces/index"
import { admitted } from "./fixtures/admitted-start.ts"
import { sealedDrivers } from "./fixtures/sealed-drivers.ts"
import { sandboxed } from "./harness-sandbox.ts"
import { pointAt, SCRIPTED_GETS } from "./scripted-harness-env.ts"
import { scriptedModel } from "./scripted-model.ts"

const GB = 1024 ** 3
const args = process.argv.slice(2)
const option = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? undefined : args[at + 1]
}
const phase = args[0]
assert.ok(phase === "alone" || phase === "room" || phase === "short", "say alone, room or short")
const evidence = option("evidence")
const peakBytes = Number(option("peak-gb") ?? "5") * GB
const spareBytes = Number(option("spare-gb") ?? "0") * GB
assert.ok(phase !== "short" || spareBytes > 0, "a short machine needs --spare-gb")
const agents = phase === "alone" ? 1 : 3
const repository = resolve(import.meta.dirname, "..")

/** The build processes and everything they started under one shell, by the checkout its line names. */
function builds(rows: readonly ProcessRow[], checkouts: readonly string[]) {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const named = (row: ProcessRow | undefined) => row ? checkouts.findIndex((checkout) => row.command.includes(checkout)) : -1
  // The agent's shell: the topmost process whose line names its checkout, as a host owns the harness's process.
  const owned = rows.flatMap((row) => {
    const at = named(row)
    return at === -1 || named(byPid.get(row.ppid)) === at ? [] : [{ owner: `agent-${at + 1}`, pid: row.pid }]
  })
  const bytes = buildBytes(rows, owned, checkouts.map((_, at) => `agent-${at + 1}`))
  return { owned, bytes: checkouts.map((_, at) => bytes.get(`agent-${at + 1}`) ?? 0) }
}

await sandboxed("mako-build-lane", "claude", async (sandbox) => {
  const checkouts: string[] = []
  for (let at = 1; at <= agents; at += 1) {
    const checkout = join(sandbox.root, `checkout-${at}`)
    execFileSync("git", ["clone", "--quiet", "--shared", repository, checkout])
    await symlink(join(repository, "node_modules"), join(checkout, "node_modules"))
    checkouts.push(checkout)
  }
  const samples: { at: number; bytes: number[] }[] = []
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const rows = await readProcessTable().catch(() => [])
      samples.push({ at: Date.now(), bytes: builds(rows, checkouts).bytes })
      await delay(500)
    }
  })()
  const total = (await freeMemory())?.totalBytes ?? 0
  const lane = new BuildLane({
    room: async (holders) => {
      const [memory, rows] = await Promise.all([freeMemory(), readProcessTable().catch(() => [])])
      const found = builds(rows, checkouts)
      const used = buildBytes(rows, found.owned, holders.map((held) => held.conversation))
      // The stand-in machine: what it has to spare, less what its builds hold now.
      const freeBytes = phase === "short" ? spareBytes + memoryKept(total) - found.bytes.reduce((sum, bytes) => sum + bytes, 0) : memory?.freeBytes
      return {
        ...freeBytes !== undefined && { freeBytes },
        peakBytes,
        leaveBytes: memoryKept(total),
        pressed: false,
        slots: 2,
        running: holders.map((held) => ({ usedBytes: used.get(held.conversation) ?? 0 })),
      }
    },
  })
  const passes = new Map<string, { asked: number; went?: number; pass?: BuildPass; ended?: number }>()
  const timed = {
    enter: async (conversation: string, command: string, budgetMs: number, signal?: AbortSignal) => {
      const entry = { asked: Date.now() }
      passes.set(conversation, entry)
      const pass = await lane.enter(conversation, command, budgetMs, signal)
      Object.assign(entry, { went: Date.now(), pass })
      return pass
    },
    ended: (conversation: string, command: string) => {
      const entry = passes.get(conversation)
      if (entry) entry.ended = Date.now()
      lane.ended(conversation, command)
    },
  }
  const driver = sealedDrivers([installClaude], { builds: timed }).get("claude")
  assert.ok(driver, "Claude's live driver registered")

  // Each agent's first request asks its checkout's type check; the one after the result closes the turn.
  const ids = checkouts.map(() => randomUUID())
  /** What each agent's type check printed, as its model heard it. */
  const said = new Map<number, string>()
  const model = await scriptedModel({
    reply: (body) => {
      const at = checkouts.findIndex((_, index) => body.includes(`checkout-${index + 1}.`))
      if (at !== -1 && body.includes("tool_result")) said.set(at, body.slice(body.lastIndexOf("tool_result"), body.lastIndexOf("tool_result") + 4000))
      if (at === -1 || body.includes("tool_result")) return { text: "Done." }
      return { call: { id: `call_${at + 1}`, name: "Bash", arguments: { command: `cd ${checkouts[at]} && npm run typecheck`, timeout: 600_000 } } }
    },
    answers: SCRIPTED_GETS,
  })
  const env = { ...sandbox.env }
  await pointAt("claude", sandbox, model.url, env, "build-lane")
  Object.assign(env, { CLAUDE_CONFIG_DIR: join(sandbox.home, ".claude"), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: "build-lane" })
  for (const key of ["HOME", "CLAUDE_CONFIG_DIR"] as const)
    if (!env[key]?.startsWith(sandbox.home)) throw new Error(`Claude's ${key} is outside its sealed home; nothing was started`)
  const events = new Map<string, LiveDriverEvent[]>(ids.map((id) => [id, []]))
  const status = (id: string) => events.get(id)?.findLast((event) => event.type === "live-session")?.session.status
  const began = Date.now()
  try {
    await Promise.all(ids.map((id) => driver.start(sandbox.project, admitted("claude", {
      conversationId: id, emit: (event: LiveDriverEvent) => events.get(id)?.push(event), modeId: "bypassPermissions",
      mcpSnapshot: async () => ({ cwd: sandbox.project, generatedAt: Date.now(), providers: [], servers: [] }),
    }, { env }))))
    for (const id of ids)
      if (events.get(id)?.some((event) => event.type === "live-session" && event.session.executionContext?.identity.kind === "reported"))
        throw new Error("Claude started signed in to an account, not the stand-in; nothing was sent")
    await Promise.all(ids.map((id, at) => driver.prompt(id, `Type check checkout-${at + 1}.`, [], undefined, { operationId: randomUUID(), attemptId: randomUUID(), report: () => {} })))
    const deadline = Date.now() + 20 * 60_000
    while (Date.now() < deadline && ids.some((id) => passes.get(id)?.ended === undefined || status(id) === "running")) await delay(500)
  } finally {
    sampling = false
    await sampler
    await Promise.all(ids.map((id) => Promise.resolve(driver.close(id)).catch(() => {})))
    await model.close()
    await driver.stop?.()
  }
  const peak = (bytes: number[]) => bytes.reduce((sum, each) => sum + each, 0)
  const peakTotal = Math.max(0, ...samples.map((sample) => peak(sample.bytes)))
  const each = checkouts.map((_, at) => Math.max(0, ...samples.map((sample) => sample.bytes[at] ?? 0)))
  const agentsSaw = ids.map((id, at) => {
    const entry = passes.get(id)
    return {
      agent: at + 1,
      asked: entry ? Math.round((entry.asked - began) / 1000) : undefined,
      waited: entry?.went !== undefined ? Math.round((entry.went - entry.asked) / 1000) : undefined,
      pass: entry?.pass?.kind,
      ran: entry?.went !== undefined && entry.ended !== undefined ? Math.round((entry.ended - entry.went) / 1000) : undefined,
      peakGb: Number((each[at]! / GB).toFixed(2)),
      passed: said.get(at)?.includes("All TypeScript projects passed") ?? false,
    }
  })
  const result = { phase, agents, peakGb: peakBytes / GB, spareGb: phase === "short" ? spareBytes / GB : undefined, leaveGb: Number((memoryKept(total) / GB).toFixed(2)), peakTotalGb: Number((peakTotal / GB).toFixed(2)), waitMostS: BUILD_WAIT_MOST_MS / 1000, agentsSaw }
  console.log(JSON.stringify(result, null, 1))
  if (args.includes("--said")) for (const [at, text] of said) console.log(`agent ${at + 1}:`, sandbox.scrub(text))
  if (evidence) {
    await mkdir(evidence, { recursive: true })
    const timeline = samples.map((sample) => ({ s: Number(((sample.at - began) / 1000).toFixed(1)), gb: sample.bytes.map((bytes) => Number((bytes / GB).toFixed(2))) }))
    await writeFile(join(evidence, `build-lane-${phase}.json`), sandbox.scrub(JSON.stringify({ ...result, timeline }, null, 1)).replaceAll(homedir(), "~"))
  }
  assert.ok(ids.every((id) => passes.get(id)?.pass), "every agent's type check reached the lane")
})
