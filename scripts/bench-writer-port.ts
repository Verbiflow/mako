import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads"
import { z } from "zod"
import { WatcherPort } from "@mako/host/attribution/watcher-port"
import { childBackend, childHistory } from "@mako/host/workspaces/watch-backend"
import { PortAddressSchema } from "@mako/host/contracts/watcher-child"

/*
 * What the attribution writer's asks of the watcher take while the host's thread is held, over the writer's own port
 * and through the host as before: a position of the history, a read of what changed since one, and an edit heard. The
 * host's thread is held 2 s at a time, as busy hosts were seen to be, and the asks come from a worker as the writer's
 * do. macOS.
 *
 *   npx tsx scripts/bench-writer-port.ts [--hold 2000] [--rounds 4]
 */

const option = (name: string, fallback: number) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? Number(process.argv[at + 1]) : fallback
}
const Mark = z.object({ id: z.string(), at: z.string() })
const Setup = z.object({ root: z.string(), rounds: z.number(), hold: z.number() })
const ToMain = z.discriminatedUnion("t", [
  z.object({ t: z.literal("serve"), at: PortAddressSchema }),
  z.object({ t: z.literal("mark"), id: z.number() }),
  z.object({ t: z.literal("since"), id: z.number(), mark: Mark }),
  z.object({ t: z.literal("hold") }),
  z.object({ t: z.literal("line"), text: z.string() }),
  z.object({ t: z.literal("done") }),
])
type ToMain = z.infer<typeof ToMain>
const FromMain = z.object({ id: z.number(), mark: Mark.optional() })

async function host(): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-bench-writer-port-")))
  mkdirSync(join(root, "src"))
  const holdMs = option("--hold", 2_000)
  const backend = childBackend()
  const history = childHistory()
  const setup: z.infer<typeof Setup> = { root, rounds: option("--rounds", 4), hold: holdMs }
  const worker = new Worker(new URL(import.meta.url), { workerData: setup, execArgv: process.execArgv })
  await new Promise<void>((done, failed) => {
    worker.once("error", failed)
    worker.on("message", (raw) => {
      const asked = ToMain.parse(raw)
      if (asked.t === "serve") backend.serve(asked.at, () => ({ restarts: [] }))
      else if (asked.t === "mark") void history.mark().then((mark) => worker.postMessage({ id: asked.id, mark }))
      else if (asked.t === "since") void history.since(asked.mark, [root]).then((found) => worker.postMessage({ id: asked.id, paths: found.paths.length }))
      else if (asked.t === "line") console.log(asked.text)
      else if (asked.t === "done") done()
      else {
        const end = performance.now() + holdMs
        while (performance.now() < end) { /* the host's thread, held */ }
      }
    })
  })
  await worker.terminate()
  rmSync(root, { recursive: true, force: true })
  process.exit(0)
}

async function writer(): Promise<void> {
  const { root, rounds, hold } = Setup.parse(workerData)
  const tell = (message: ToMain) => parentPort?.postMessage(message)
  const waiting = new Map<number, (mark: z.infer<typeof Mark>) => void>()
  let next = 0
  parentPort?.on("message", (raw) => {
    const reply = FromMain.parse(raw)
    waiting.get(reply.id)?.(reply.mark ?? { id: "0", at: "0" })
  })
  const relayed = (message: (id: number) => ToMain) => new Promise<z.infer<typeof Mark>>((resolve) => {
    const id = ++next
    waiting.set(id, resolve)
    tell(message(id))
  })
  const port = await WatcherPort.open()
  tell({ t: "serve", at: port.at })
  const heard = new Map<string, () => void>()
  await port.tree(root, { changed: (paths) => paths.forEach((path) => heard.get(path)?.()), gone: () => {}, dropped: () => {} }, () => {}).ready
  const history = port.history()
  if (!history) throw new Error("The Mac helper isn't built: node scripts/build-file-events.mjs")
  const taken = new Map<string, number[]>()
  const timed = async <T>(what: string, run: () => Promise<T>) => {
    const started = performance.now()
    await run()
    taken.set(what, [...(taken.get(what) ?? []), performance.now() - started])
  }
  await relayed((id) => ({ t: "mark", id }))
  for (let round = 0; round < rounds; round++) {
    const mark = await history.mark()
    tell({ t: "hold" })
    // The hold is under way before anything is asked.
    await new Promise((resolve) => setTimeout(resolve, 100))
    await timed("port: a position", () => history.mark())
    await timed("port: an edit heard", () => new Promise<void>((resolve) => {
      heard.set(`src/${round}.ts`, resolve)
      writeFileSync(join(root, "src", `${round}.ts`), "1\n")
    }))
    await timed("port: a read since", () => history.since(mark, [root]))
    await timed("host: a position", () => relayed((id) => ({ t: "mark", id })))
    tell({ t: "hold" })
    await new Promise((resolve) => setTimeout(resolve, 100))
    await timed("host: a read since", () => relayed((id) => ({ t: "since", id, mark })))
  }
  tell({ t: "line", text: `the host's thread held ${hold} ms at a time, ${rounds} rounds` })
  for (const [what, times] of taken) {
    const sorted = times.toSorted((left, right) => left - right)
    tell({ t: "line", text: `${what}: median ${Math.round(sorted[Math.floor(sorted.length / 2)]!)} ms, slowest ${Math.round(sorted.at(-1)!)} ms` })
  }
  port.close()
  tell({ t: "done" })
}

void (isMainThread ? host() : writer())
