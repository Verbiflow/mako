import { appendFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { isMainThread, threadId } from "node:worker_threads"

/**
 * Loaded into a worker with `--import` by scripts/bench-host-headless.mjs (`workerGraphs`): every module the worker
 * loads, its URL and its source's bytes, a line each to `<MAKO_WORKER_GRAPH>/<thread>.jsonl` as it loads. Written as
 * it goes, so a worker that waits for its host's messages is measured without ending itself.
 */
const folder = process.env.MAKO_WORKER_GRAPH
if (folder && !isMainThread) {
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context)
      const source = result.source
      appendFileSync(`${folder}/${threadId}.jsonl`, `${JSON.stringify({ url, bytes: source == null ? 0 : Buffer.byteLength(source) })}\n`)
      return result
    },
  })
}
