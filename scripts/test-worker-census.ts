import assert from "node:assert/strict"
import { once } from "node:events"
import { test } from "node:test"
import { Worker } from "node:worker_threads"
import { StoppableWorker } from "@mako/host/base/worker-stop"
import { countWorkers, starterOf, stopCountingWorkers, workerCensus } from "@mako/host/base/worker-census"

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
  countWorkers()
  countWorkers()
  const plain = [startIndexReader(), startIndexReader()]
  const stoppable = new CatalogReader().start()
  await Promise.all([...plain, stoppable].map((worker) => once(worker, "online")))
  try {
    const census = await workerCensus()
    const reader = census.find((each) => each.by === "startIndexReader")
    const catalog = census.find((each) => each.by === "CatalogReader.start")
    assert.equal(reader?.count, 2, `two plain workers by their starter (${JSON.stringify(census)})`)
    assert.equal(catalog?.count, 1, `a stoppable worker by the method that made it, not the wrapper (${JSON.stringify(census)})`)
    assert.ok((reader?.heapBytes ?? 0) > 1024 * 1024, "each heap is read from its worker")
    assert.ok((census[0]?.heapBytes ?? 0) >= (census.at(-1)?.heapBytes ?? 0), "most heap first")
  } finally {
    await Promise.all([...plain, stoppable].map((worker) => worker.terminate()))
  }
  assert.deepEqual(await workerCensus(), [], "a worker that exited is no longer counted")
  stopCountingWorkers()
  const unseen = startIndexReader()
  await once(unseen, "online")
  assert.deepEqual(await workerCensus(), [], "once stopped, nothing more is counted")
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
