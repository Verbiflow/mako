import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads"
import { z } from "zod"
import { WatcherPort } from "@mako/host/attribution/watcher-port"
import { childBackend } from "@mako/host/workspaces/watch-backend"
import { PortAddressSchema } from "@mako/host/contracts/watcher-child"

/*
 * What the attribution writer takes to hear an edit over its own port to the watcher while the host's thread is held:
 * 2 s at a time, as busy hosts were seen to be. macOS.
 *
 *   npx tsx scripts/bench-writer-port.ts [--hold 2000] [--rounds 4]
 */

const option = (name: string, fallback: number) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? Number(process.argv[at + 1]) : fallback
}
const Setup = z.object({ root: z.string(), rounds: z.number(), hold: z.number() })
const ToMain = z.discriminatedUnion("t", [
  z.object({ t: z.literal("serve"), at: PortAddressSchema }),
  z.object({ t: z.literal("hold") }),
  z.object({ t: z.literal("line"), text: z.string() }),
  z.object({ t: z.literal("done") }),
])
type ToMain = z.infer<typeof ToMain>

async function host(): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mako-bench-writer-port-")))
  mkdirSync(join(root, "src"))
  const holdMs = option("--hold", 2_000)
  const backend = childBackend()
  const setup: z.infer<typeof Setup> = { root, rounds: option("--rounds", 4), hold: holdMs }
  const worker = new Worker(new URL(import.meta.url), { workerData: setup, execArgv: process.execArgv })
  await new Promise<void>((done, failed) => {
    worker.once("error", failed)
    worker.on("message", (raw) => {
      const asked = ToMain.parse(raw)
      if (asked.t === "serve") backend.serve(asked.at)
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
  const port = await WatcherPort.open()
  tell({ t: "serve", at: port.at })
  const heard = new Map<string, () => void>()
  await port.tree(root, { changed: (paths) => paths.forEach((path) => heard.get(path)?.()), gone: () => {}, dropped: () => {} }, () => {}).ready
  const taken: number[] = []
  for (let round = 0; round < rounds; round++) {
    tell({ t: "hold" })
    // The hold is under way before the edit is made.
    await new Promise((resolve) => setTimeout(resolve, 100))
    const started = performance.now()
    await new Promise<void>((resolve) => {
      heard.set(`src/${round}.ts`, resolve)
      writeFileSync(join(root, "src", `${round}.ts`), "1\n")
    })
    taken.push(performance.now() - started)
    // Past the hold, so the next starts one of its own.
    await new Promise((resolve) => setTimeout(resolve, hold))
  }
  tell({ t: "line", text: `the host's thread held ${hold} ms at a time, ${rounds} rounds` })
  const sorted = taken.toSorted((left, right) => left - right)
  tell({ t: "line", text: `an edit heard over the port: median ${Math.round(sorted[Math.floor(sorted.length / 2)]!)} ms, slowest ${Math.round(sorted.at(-1)!)} ms` })
  port.close()
  tell({ t: "done" })
}

void (isMainThread ? host() : writer())
