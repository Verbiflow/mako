import { pathToFileURL } from "node:url"
import { register } from "tsx/esm/api"

/**
 * Runs a TypeScript script (`node scripts/run-as-built.mjs <script> [args]`) with tsx on this thread alone, and Mako's
 * packages (`@mako/host/...`) from their builds (`dist`), as the app loads them. Under `tsx` itself every worker thread
 * a package starts loads TypeScript through tsx too: the host's journal readers took 700 ms to start in a bench of
 * opening Threads, and under the checkout's `paths` they were looked for beside the sources, failed, and every journal
 * was read on the host's own thread. Build the packages a script uses first (`npx tsgo -b packages/host`).
 */
register({ tsconfig: false })
const [script, ...args] = process.argv.slice(2)
if (!script) throw new Error("usage: node scripts/run-as-built.mjs <script.ts> [args]")
process.argv = [process.argv[0], script, ...args]
await import(pathToFileURL(script).href)
