import { appendFileSync } from "node:fs"
import { build } from "vite"

/**
 * What the desk loads before it draws, in a production build of the renderer, the twin of check-host-start-set.mjs for
 * the window, as two sets:
 *
 * - the start set: every chunk `index.html` reaches by static imports;
 * - before first paint: the start set and everything `main.tsx` awaits before its first render (`App.tsx`,
 *   `thread-app-host.ts` and the error boundary, imported dynamically), each followed through its static imports. The start set alone was 38%
 *   of it: App.tsx's own chunks, 1.9 MB, went unmeasured.
 *
 * Every run says both sizes and how far each is from its baseline, in the log and the job's summary. It fails on a
 * jump: either set more than `JUMP` past its baseline, which is a whole view, dialog or library joining the start (the
 * Office viewers were 330 KiB, 12% of the first paint), never a feature's few KB. Budgets a few KB above the sets
 * failed 54 gate runs in three weeks (2026-11-17 to 12-08), each a reviewed raise of 100 bytes to 6 KB, and every
 * renderer pull request had to be measured against the newest main before it could land. What the desk costs once
 * loaded, with its counts held to budgets, is `npm run audit:desk`.
 *
 * The Office viewers (`@file-viewer/renderer-*`) load when a document opens (`office-document.tsx`), never at start.
 * With the file viewer plugin's `chunkStrategy: "renderer"` their groups took Vite's preload helper, and the desk's
 * start imported the PowerPoint viewer to reach it: about 330 KiB at every launch (#545, #919). A module of theirs in
 * what loads before the first paint fails here, at any size, with the chain that brings it in.
 *
 * What the first paint never draws loads where it's used, or on idle once the window has settled (`src/desk/pieces.ts`),
 * which took the first paint from 3,044,965 bytes when it was first measured to 2,776,620 (2026-12-05), and the start
 * set from 1,320,500 to 1,120,062 (2026-12-07). The Markdown renderer stays: a window's start draws a transcript tens of
 * milliseconds after its first paint, and held back it was read in that gap every time and put the first transcript 67
 * ms later at a 4× slowed CPU (median of 24 reloads) for no earlier paint.
 *
 * It builds the renderer in memory (`write: false`), about a minute.
 */
/**
 * The sets as measured on 2026-12-08, the start set again on 2026-12-22. Lower one with a change that makes the desk
 * start lighter; raise one only for what the window can't draw without, with the reason here. The start set was
 * 1,368,350 bytes when the error boundary and the failure watcher stopped reaching the whole state layer through the
 * desktop's actions: the first script is now the last desk's copy, the stylesheet's loader and `main.tsx`.
 */
const START_BASELINE = 300_627
const PAINT_BASELINE = 2_791_086
/** A set this far past its baseline fails. */
const JUMP = 0.1
const LAZY = /[\\/]@file-viewer[\\/]renderer-/
/** What `main.tsx` awaits before it renders, besides its imports: the bridge's live store, the window and its boundary. */
const AWAITED = /[\\/]src[\\/](App\.tsx|state[\\/]thread-app-host\.ts|components[\\/]shell[\\/]error-boundary\.tsx)$/

/** The modules main.tsx imports dynamically, read from the module graph as the build ends. */
let awaitedIds = []
const awaitedImports = {
  name: "mako-desk-awaited-imports",
  generateBundle() {
    const main = [...this.getModuleIds()].find((id) => /[\\/]src[\\/]main\.tsx$/.test(id))
    awaitedIds = main ? (this.getModuleInfo(main)?.dynamicallyImportedIds ?? []).filter((id) => AWAITED.test(id)) : []
  },
}

const result = await build({ logLevel: "error", plugins: [awaitedImports], build: { write: false, reportCompressedSize: false } })
const outputs = (Array.isArray(result) ? result : [result]).flatMap((each) => each.output)
const chunks = new Map(outputs.filter((item) => item.type === "chunk").map((chunk) => [chunk.fileName, chunk]))
const entries = [...chunks.values()].filter((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith("index.html"))
if (!entries.length) throw new Error("The renderer build has no index.html entry")
const awaited = awaitedIds.map((id) => [...chunks.values()].find((chunk) => chunk.moduleIds.includes(id)))
if (awaitedIds.length !== 3 || awaited.some((chunk) => !chunk))
  throw new Error(`main.tsx no longer awaits App.tsx, thread-app-host.ts and error-boundary.tsx as chunks of their own (found ${awaitedIds.length}): update AWAITED in scripts/check-desk-start-set.mjs to what it waits for before its first render`)

/** Each chunk reached from `roots` by static imports, with the chunk that imported it. */
function reach(roots) {
  const parent = new Map(roots.map((chunk) => [chunk.fileName, undefined]))
  const queue = roots.map((chunk) => chunk.fileName)
  while (queue.length) {
    const file = queue.shift()
    for (const next of chunks.get(file)?.imports ?? [])
      if (!parent.has(next)) {
        parent.set(next, file)
        queue.push(next)
      }
  }
  return parent
}
const start = reach(entries)
const paint = reach([...entries, ...awaited])
const chain = (file) => {
  const files = []
  for (let at = file; at; at = paint.get(at)) files.unshift(at)
  return files.join(" → ")
}
const bytesOf = (set) => [...set.keys()].reduce((total, file) => total + Buffer.byteLength(chunks.get(file)?.code ?? ""), 0)

let failed = false
for (const file of paint.keys()) {
  const lazy = chunks.get(file)?.moduleIds.filter((id) => LAZY.test(id)) ?? []
  if (lazy.length) {
    failed = true
    console.error(`An Office viewer loads before the desk's first paint: ${file} holds ${lazy.length} of its modules (${lazy[0].replace(/^.*node_modules[\\/]/, "")}…), through ${chain(file)}. Load it where it's used, as office-document.tsx does, and keep vite.config.ts's file viewer chunkStrategy at "none".`)
  }
}
const startBytes = bytesOf(start)
const paintBytes = bytesOf(paint)
const bytes = (value) => value.toLocaleString("en-US")
const from = (value, baseline) => `${value >= baseline ? "+" : ""}${(((value - baseline) / baseline) * 100).toFixed(1)}% against its baseline of ${bytes(baseline)}`
const report = [
  `desk start set: ${start.size} chunks, ${bytes(startBytes)} bytes, ${from(startBytes, START_BASELINE)}`,
  `before first paint: ${paint.size} chunks, ${bytes(paintBytes)} bytes, ${from(paintBytes, PAINT_BASELINE)}`,
]
console.log(report.join("\n"))
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### What the desk loads before it draws\n\n${report.map((line) => `- ${line}`).join("\n")}\n\n`)
if (startBytes > START_BASELINE * (1 + JUMP)) {
  failed = true
  console.error(`The desk's start set jumped past ${JUMP * 100}% over its baseline. Find what joined it (a static import of something only some views need), or raise START_BASELINE in scripts/check-desk-start-set.mjs, with the reason, if the window can't draw without it.`)
}
if (paintBytes > PAINT_BASELINE * (1 + JUMP)) {
  failed = true
  const largest = [...paint.keys()].filter((file) => !start.has(file)).map((file) => [file, Buffer.byteLength(chunks.get(file).code)]).sort((a, b) => b[1] - a[1]).slice(0, 5)
  console.error(`What the desk loads before its first paint jumped past ${JUMP * 100}% over its baseline. Find what joined App.tsx's static imports (a view, dialog or menu the first paint doesn't draw: load it where it's used, as the pieces in src/desk/pieces.ts do), or raise PAINT_BASELINE in scripts/check-desk-start-set.mjs, with the reason, if the first paint can't draw without it. Its largest chunks past the start set: ${largest.map(([file, size]) => `${file} ${bytes(size)}`).join(", ")}.`)
}
if (failed) process.exit(1)
