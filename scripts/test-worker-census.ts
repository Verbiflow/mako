import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withHostClient } from "@mako/host/base/host-client"
import { keepHostLog, openHostLog } from "@mako/host/base/host-log"
import { ReaderEvidence } from "@mako/host/base/worker-evidence"
import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { Worker } from "node:worker_threads"
import { StoppableWorker } from "@mako/host/base/worker-stop"
import { starterOf, WorkerCensus } from "@mako/host/base/worker-census"

/**
 * The host's worker census: every worker running is counted by the code that started it, plain or stoppable, with
 * what its heap holds, and gone from the count once it exits. The host's memory line says this every few minutes.
 */

const IDLE = "setInterval(() => {}, 1000)"

function startIndexReader(): Worker {
  return new Worker(IDLE, { eval: true })
}

class CatalogReader {
  start(): StoppableWorker {
    return new StoppableWorker(new URL(`data:text/javascript,${encodeURIComponent(IDLE)}`))
  }
}

test("each running worker is counted by who started it, with its heap", async () => {
  const workers = new WorkerCensus()
  const plain = [startIndexReader(), startIndexReader()]
  const stoppable = new CatalogReader().start()
  await Promise.all([...plain, stoppable].map((worker) => once(worker, "online")))
  try {
    const census = await workers.counts()
    const reader = census.find((each) => each.by === "startIndexReader")
    const catalog = census.find((each) => each.by === "CatalogReader.start")
    assert.equal(reader?.count, 2, `two plain workers by their starter (${JSON.stringify(census)})`)
    assert.equal(catalog?.count, 1, `a stoppable worker by the method that made it, not the wrapper (${JSON.stringify(census)})`)
    assert.ok((reader?.heapBytes ?? 0) > 1024 * 1024, "each heap is read from its worker")
    assert.ok((census[0]?.heapBytes ?? 0) >= (census.at(-1)?.heapBytes ?? 0), "most heap first")
  } finally {
    await Promise.all([...plain, stoppable].map((worker) => worker.terminate()))
  }
  assert.deepEqual(await workers.counts(), [], "a worker that exited is no longer counted")
  workers.stop()
  const unseen = startIndexReader()
  await once(unseen, "online")
  assert.deepEqual(await workers.counts(), [], "once stopped, nothing more is counted")
  await unseen.terminate()
})

test("a starter is the first function past Node and the wrappers", () => {
  const stack = [
    "Error",
    "    at Channel.countMadeWorker (/app/chunk-QK2.js:40:40)",
    "    at Channel.publish (node:diagnostics_channel:320:9)",
    "    at new Worker (node:internal/worker:240:22)",
    "    at new StoppableWorker (/app/chunk-QK2.js:38:5)",
    "    at QuestionReader.start (/app/chunk-7FA.js:46:20)",
    "    at QuestionReader.read (/app/harnesses/codex/question-reader.js:33:30)",
  ].join("\n")
  assert.equal(starterOf(stack), "QuestionReader.start")
  assert.equal(starterOf("Error\n    at node:internal/main:1:1"), "unknown")
  assert.equal(starterOf(undefined), "unknown")
})

test("a reader's last allocation survives an abrupt exit without its request or input", async () => {
  const census = new WorkerCensus()
  const root = await mkdtemp(join(tmpdir(), "reader-evidence-"))
  const path = join(root, "host.log")
  const log = openHostLog(path)
  const stop = keepHostLog(log)
  const evidence = new ReaderEvidence("native-questions")
  const source = `
    import { parentPort } from "node:worker_threads"
    import { getHeapStatistics } from "node:v8"
    import { readerPhase } from ${JSON.stringify(import.meta.resolve("@mako/host/base/worker-evidence"))}
    parentPort.once("message", () => {
      readerPhase("decode", 7 * 1048576)
      readerPhase("parse", 1024)
      process.exit(17)
    })
    for (let i = 0; i < 10000; i++) readerPhase("join", 1048576)
    parentPort.postMessage(getHeapStatistics().heap_size_limit / 1048576)
  `
  const worker = withHostClient("app", () => evidence.track(new Worker(new URL(`data:text/javascript,${encodeURIComponent(source)}`), {
    workerData: { readerState: evidence.state, input: "hidden-value" },
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 4 },
  })), false, "aabbccdd-0000-4000-8000-111122223333")
  const number = worker.threadId
  try {
    const [limit] = await once(worker, "message")
    assert.equal(evidence.state.byteLength, 8)
    assert.equal(evidence.snapshot().limitMiB, limit)
    await census.counts()
    await census.counts()
    const exit = once(worker, "exit")
    worker.postMessage("end")
    assert.deepEqual(await exit, [17])
    await log.flush()
    const text = await readFile(path, "utf8")
    assert.doesNotMatch(text, /hidden-value|aabbccdd-0000-4000-8000-111122223333|data:text|reader-evidence-/)
    assert.equal(text.trim().split("\n").length, 3)
    assert.match(text, /reader online/)
    assert.match(text, /large reader input/)
    assert.match(text, /reader exited/)
    assert.match(text, /native-questions/)
    assert.match(text, /decode/)
    assert.match(text, new RegExp(`pid[":= ]+${process.pid}\\b`))
    assert.match(text, new RegExp(`startedAt[":= ]+${Math.floor(performance.timeOrigin)}\\b`))
    assert.match(text, new RegExp(`limitMiB[":= ]+${limit}\\b`))
    assert.match(text, new RegExp(`worker[":= ]+${number}\\b`))
    assert.match(text, /inputMiBAtLeast[":= ]+4\b/)
  } finally {
    await worker.terminate()
    stop()
    census.stop()
    await rm(root, { recursive: true, force: true })
  }
})

test("a split native record reaches the reader's size bucket before normal delivery", async () => {
  const root = await mkdtemp(join(tmpdir(), "worker-input-"))
  const path = join(root, "native.jsonl")
  const evidence = new ReaderEvidence("native-questions")
  const reader = evidence.track(new StoppableWorker(new URL(import.meta.resolve("@mako/host/harnesses/codex/question-worker")), {
    workerData: { readerState: evidence.state }, resourceLimits: { maxOldGenerationSizeMb: 128 },
  }))
  try {
    const meta = JSON.stringify({ type: "session_meta", payload: { id: "fixture" } })
    const output = JSON.stringify({ type: "response_item", payload: { output: "x".repeat(3 * 1048576) } })
    await writeFile(path, `${meta}\n${output}\n`)
    const reply = once(reader, "message")
    reader.postMessage({ id: 1, path, nativeId: "fixture" })
    assert.deepEqual(await reply, [{ id: 1, entries: [] }])
    assert.equal(evidence.snapshot().phase, "parse")
    assert.equal(evidence.snapshot().inputMiBAtLeast, 2)
  } finally {
    await reader.stop()
    await rm(root, { recursive: true, force: true })
  }
})
