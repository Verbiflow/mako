/**
 * What a turn's record merge costs the host, on a Claude Code transcript that grows a turn at a time in a fixture home,
 * read through the real catalog: a window's read after each turn merges the record (`LiveSources.refreshedSnapshot`),
 * then holds it (`holdBase`, the catalog's `hold`). Per merge at each size: its wall and CPU ms, the record pages it
 * read, the hold's wall and CPU ms, and this process's peak memory above where the merge began. Medians over the turns
 * measured; memory is the most of any. Nothing of the person's is read or written.
 *
 *   node --expose-gc --import tsx scripts/bench-record-merge.ts                      sizes 20, 500 and 2000 turns
 *   node --expose-gc --import tsx scripts/bench-record-merge.ts --sizes 50,500 --turns 10 --json
 *   node --expose-gc --import tsx scripts/bench-record-merge.ts --live          the earlier turns run through the window too
 *   node --expose-gc --import tsx scripts/bench-record-merge.ts --whole         every merge reads the whole record, as before
 */
import { randomUUID } from "node:crypto"
import { appendFileSync, statSync } from "node:fs"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { parseArgs } from "node:util"
import { homePlace, SAVED_HISTORY_READERS, SessionCatalog, type ThreadPage } from "@mako/sessions"
import { NativeStores } from "@mako/sessions/read-only-sqlite"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import type { LiveDriverEvent } from "@mako/host/contracts/live-conversations"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const { values: options } = parseArgs({
  options: {
    sizes: { type: "string", default: "20,500,2000" },
    turns: { type: "string", default: "10" },
    json: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
    whole: { type: "boolean", default: false },
  },
})
const sizes = options.sizes.split(",").map(Number)
const measuredTurns = Number(options.turns)

const sessionId = "4f6c1d2e-0000-4000-8000-0000000000aa"
const at = (turn: number, step: number) => new Date(Date.UTC(2026, 9, 14, 2, 0, 0) + turn * 60_000 + step * 1000).toISOString()
const filler = (turn: number, size: number) => `${`line ${turn}: `.padEnd(40, "x")}\n`.repeat(Math.ceil(size / 41))
const prompt = (turn: number) => `Turn ${turn}: read the file and say what changed.`
const answer = (turn: number) => `Turn ${turn} changed the file.`

/** One turn as Claude Code writes it: a prompt, a tool call and its result, then the answer. */
function turnLines(home: string, turn: number): string {
  const base = { sessionId, version: "2.1.295", cwd: home }
  const id = (step: string) => `t${turn}-${step}`
  const rows = [
    { ...base, type: "user", uuid: id("u"), parentUuid: turn ? `t${turn - 1}-a2` : undefined, timestamp: at(turn, 0), message: { role: "user", content: prompt(turn) } },
    { ...base, type: "assistant", uuid: id("a1"), parentUuid: id("u"), timestamp: at(turn, 1), message: { role: "assistant", content: [{ type: "tool_use", id: `call-${turn}`, name: "Read", input: { file_path: `/work/file-${turn}.ts` } }] } },
    { ...base, type: "user", uuid: id("r"), parentUuid: id("a1"), timestamp: at(turn, 2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: `call-${turn}`, content: filler(turn, 2400) }] } },
    { ...base, type: "assistant", uuid: id("a2"), parentUuid: id("r"), timestamp: at(turn, 3), message: { role: "assistant", content: [{ type: "text", text: answer(turn) }] } },
  ]
  return rows.map((row) => `${JSON.stringify(row)}\n`).join("")
}

interface Sample { mergeMs: number; mergeCpuMs: number; pages: number; holdMs: number; holdCpuMs: number; peakMiB: number }
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
const cpuMs = (usage: NodeJS.CpuUsage) => (usage.user + usage.system) / 1000
const gc = globalThis.gc
const waitFor = async (check: () => boolean, what: string) => {
  for (let i = 0; i < 2000 && !check(); i++) await delay(5)
  if (!check()) throw new Error(what)
}

const rows: ({ size: number; recordKiB: number } & Sample)[] = []
for (const size of sizes) {
  const root = await mkdtemp(join(tmpdir(), "mako-bench-record-merge-"))
  try {
    const home = join(root, "home")
    const project = join(home, ".claude", "projects", "-work")
    await mkdir(project, { recursive: true })
    const recordPath = join(project, `${sessionId}.jsonl`)
    // The session's turns before Mako's window took it: the history its first merge reads. With `--live`, the
    // window runs them, and the record and its live blocks cover all of them.
    let text = ""
    if (!options.live) for (let turn = 0; turn < size; turn++) text += turnLines(home, turn)
    await writeFile(recordPath, text)
    const stores = new NativeStores(false)
    const catalog = new SessionCatalog(SAVED_HISTORY_READERS.map((reader) => reader(stores, homePlace(home))), {
      recordsPath: join(root, "records"), recordsHome: home, cachePath: join(root, "cache.json"), viewsPath: join(root, "views"),
      readBack: { readers: SAVED_HISTORY_READERS, stores },
    })
    await catalog.scan()

    const id = randomUUID()
    let emit: ((event: LiveDriverEvent) => void) | undefined
    let turn = options.live ? 0 : size
    const session = (bindingId: string, status: LiveSessionState["status"] = "ready"): LiveSessionState => ({
      id: bindingId, nativeId: sessionId, nativePath: recordPath, harness: "claude", cwd: root,
      status, connection: "connected", modes: [], currentMode: null, configOptions: [],
    })
    const driver: ProviderLiveDriver = {
      ...noCapabilities,
      resume: fixtureResume(),
      approvalEvidence: { kind: "submission-only", reason: "Bench driver" },
      launchEnvironment: { kind: "unavailable", reason: "Bench driver" },
      nativeIdentity: { kind: "unavailable", reason: "Bench driver" },
      nativeExclusion: NO_NATIVE_EXCLUSION,
      nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
      planning: { via: "setting", option: "plan", proposal: "Bench driver", feedback: { kind: "next-message", reason: "Bench driver" } },
      backgroundStop: { kind: "ends-with-turn", evidence: "Bench driver" },
      turnRecovery: { kind: "manual", reason: "Bench driver" },
      provider: "claude", available: () => true,
      start: async (_cwd, start) => {
        emit = start.emit
        return session(start.conversationId)
      },
      prompt: async (bindingId, _text, _attachments, _settings, dispatch) => {
        dispatch.report({ kind: "submitted", source: "transport-call" })
        emit?.({ type: "live-session", session: session(bindingId, "running") })
        emit?.({ type: "live-update", id: bindingId, update: { kind: "text", text: answer(turn) } })
        appendFileSync(recordPath, turnLines(home, turn))
        turn++
        emit?.({ type: "live-session", session: session(bindingId) })
      },
      permission: async () => {}, cancel: async () => {}, close: async () => {}, setMode: async () => {},
    }
    let pages = 0
    let holding: Promise<unknown> | undefined
    let hold = { ms: 0, cpuMs: 0 }
    const host = new LiveConversations({
      appPath: root, root: join(root, "journals"), driver: () => driver, emit: () => {},
      checkpoint: async () => `checkpoint-${turn}`,
      history: async (path: string, before?: number): Promise<ThreadPage | null> => {
        pages++
        return catalog.page(path, before)
      },
      // `--whole`: as a build before the catalog named its decodes, every merge reads the record whole.
      ...!options.whole && {
        historyReading: async (path: string, since: string | undefined): Promise<ThreadPage | null> => {
          pages++
          return catalog.page(path, undefined, undefined, { reading: since === undefined ? {} : { since } })
        },
      },
      holdHistory: (path: string) => {
        const started = performance.now()
        const cpu = process.cpuUsage()
        const work = catalog.hold(path).finally(() => { hold = { ms: performance.now() - started, cpuMs: cpuMs(process.cpuUsage(cpu)) } })
        holding = work
        return work
      },
    })
    const samples: Sample[] = []
    try {
      await host.start("claude", root, { conversationId: id })
      const earlier = options.live ? size : 0
      for (let asked = 0; asked < earlier; asked++) {
        host.submit(id, randomUUID(), prompt(turn))
        await waitFor(() => host.snapshot(id)?.requests[asked]?.status === "completed", `turn ${turn} didn't complete`)
      }
      for (let asked = earlier; asked < earlier + measuredTurns + 1; asked++) {
        host.submit(id, randomUUID(), prompt(turn))
        await waitFor(() => host.snapshot(id)?.requests[asked]?.status === "completed", `turn ${turn} didn't complete`)
        if (holding) await holding
        holding = undefined
        gc?.()
        pages = 0
        const floor = process.memoryUsage().rss
        let peak = floor
        const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 1)
        const started = performance.now()
        const cpu = process.cpuUsage()
        await host.windowSnapshot(id)
        const mergeMs = performance.now() - started
        const mergeCpuMs = cpuMs(process.cpuUsage(cpu))
        const read = pages
        await waitFor(() => holding !== undefined, `turn ${turn}: the merge held nothing`)
        await holding
        clearInterval(sampler)
        peak = Math.max(peak, process.memoryUsage().rss)
        const snapshot = host.snapshot(id)
        if (snapshot?.baseCoveredBlocks !== snapshot?.blocks.length || (snapshot?.base?.total ?? 0) < turn * 3)
          throw new Error(`turn ${turn}: the merge didn't land (${snapshot?.base?.total} entries, ${snapshot?.baseCoveredBlocks} of ${snapshot?.blocks.length} blocks)`)
        // The first merge takes the whole history the window began with; each after it is a turn's.
        if (asked > earlier) samples.push({ mergeMs, mergeCpuMs, pages: read, holdMs: hold.ms, holdCpuMs: hold.cpuMs, peakMiB: (peak - floor) / 1024 ** 2 })
      }
    } finally {
      await host.close(id)
      await host.stop()
    }
    rows.push({
      size, recordKiB: Math.round(statSync(recordPath).size / 1024),
      mergeMs: median(samples.map((sample) => sample.mergeMs)),
      mergeCpuMs: median(samples.map((sample) => sample.mergeCpuMs)),
      pages: median(samples.map((sample) => sample.pages)),
      holdMs: median(samples.map((sample) => sample.holdMs)),
      holdCpuMs: median(samples.map((sample) => sample.holdCpuMs)),
      peakMiB: Math.max(...samples.map((sample) => sample.peakMiB)),
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

if (options.json) console.log(JSON.stringify(rows))
else {
  console.log("turns   record KiB   peak MiB   merge ms / CPU ms   pages read   hold ms / CPU ms")
  const pair = (wall: number, cpu: number) => `${wall.toFixed(1)} / ${cpu.toFixed(1)}`.padStart(17)
  for (const row of rows)
    console.log(`${String(row.size).padStart(5)}   ${String(row.recordKiB).padStart(10)}   ${row.peakMiB.toFixed(1).padStart(8)}   ${pair(row.mergeMs, row.mergeCpuMs)}   ${String(row.pages).padStart(10)}   ${pair(row.holdMs, row.holdCpuMs)}`)
}
