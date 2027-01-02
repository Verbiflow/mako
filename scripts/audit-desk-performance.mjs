import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { appendFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

/**
 * What the desk itself costs, as numbers: `npm run audit:desk`. The whole desk (`src/main.tsx`) on the mock bridge
 * (`scripts/desk-performance.tsx`), built for production unless `--dev`, in a hidden Electron window, the Chromium the
 * app ships, with a scratch profile. Each phase loads a page of its own.
 *
 * - start: from the navigation to the first contentful paint, to the frame that first holds a transcript's turn, and to
 *   the end of the last long task in the five seconds after (the desk is interactive from there); the long tasks, the
 *   script and task time, and React's commits up to the first turn; and in a load of its own, the components rendered
 *   to a second after it. `perf:mock-ready` is where the mock's own modules
 *   had loaded, which the app never loads: `fromMock` numbers count from there.
 * - switch: a click on another Thread's row to the frame that paints its turns, and React's commits and rendered
 *   components for it.
 * - typing: a key to the first task after the frame that paints it (rAF, then a message), per key, in the composer with
 *   a 4,000-character draft, and again after `@` with the mention list open; the components each key renders.
 * - palette: ⌘K to the frame that paints the palette open, first and again.
 * - stream: 240 batches of a long answer, one a frame, through the window's batch path (`applyLiveBatch`) into the
 *   open Thread: React commits and rendered components per batch, frame gaps, long tasks, script ms per batch.
 * - streamAway: the same 240 batches into a Fin at work off screen while its Apex is shown, as most of a working
 *   desk's batches are: what they render in a window that shows none of them.
 * - scroll: a wheel through a 300-turn transcript for four seconds: frame gaps and long tasks.
 * - transcript (not run unless named): a click on the long transcript's row to the frame that paints its turns, with
 *   React's commits and the script, style and layout time to it; then the JS heap, the DOM and what the pane holds.
 * - expand (not run unless named): each fold of a heavy turn opened in turn, then each "Show all": click to paint.
 *   The long transcript is 300 turns unless `MAKO_DESK_AUDIT_TURNS` says; `MAKO_DESK_AUDIT_QUERY` adds to the mock's
 *   address (`&heavy=1` heavy turns, `&lines=60000` their output's lines, `&calls=800` one long run of calls).
 *   `MAKO_DESK_AUDIT_STREAM_PREFILL=200000` starts `stream` 200,000 characters into its answer, and
 *   `MAKO_DESK_AUDIT_PREFS` sets preferences first (`{"chatStyle":"console"}`).
 * - showAll: "Show all" on a 60,000-line command output (`MAKO_DESK_AUDIT_SHOW_ALL_LINES`), in Reader and in Console:
 *   the press to paint, the DOM nodes and the JS heap it added, and the KB of the output's text drawn.
 * - surfaces: the Output dock (⌘J), and the Changes surface, opened and painted.
 * - idle: ten seconds of a settled desk shown, then ten hidden (`visibilityState` said hidden, as a minimized window's
 *   is): timers, frames, observer callbacks and React commits that ran, task time, running animations. With `--dev`
 *   the timers are named by the module that set them.
 * - gpu (not run unless named): a settled desk's cost to Chromium's GPU process and its renderer, in a window shown on
 *   screen for about three minutes, then unattended, covered by another app's window, hidden and minimized; with the
 *   quiet desk's and the working Apex's layers, as `layers` reads them.
 * - layers (not run unless named): what the GPU process holds and why, for a plain Thread and for the working Apex: its
 *   footprint, Chromium's memory dump (the GPU process's shared images, the display compositor's buffers and render
 *   passes, the renderer's tiles by layer and those freed but held), the layers with the reason each was promoted, and
 *   what the page paints each second and where.
 * - windows (not run unless named): what one more desk window costs each process: a hidden 1600×1000 agent view, a
 *   second window with a renderer of its own, and a second window `window.open` made, which shares the first's.
 * - motion (not run unless named): a working Apex's animations, what they cost the GPU process and the renderer in a
 *   window shown on screen with emulated focus, then with every animation paused; and what else woke the page meanwhile.
 * - appearance (not run unless named): a change of palette on the working Apex's long transcript, as Settings or an
 *   agent makes one: React's commits, the style recalculations and layouts it took and their time, and the click to the
 *   first task after the frame that paints it; each palette in turn and back to Mako's, light and dark.
 * - backgrounds (not run unless named): each background behind an empty Thread, on a quiet desk in a focused window on
 *   screen, a minute in view (pointed at every 20 s, so the moving ones move) and a minute covered by another app's
 *   window: CPU of the GPU process and the renderer, as `gpu` reads them, and whether it moved.
 * - memory: every rail Thread opened in turn, five rounds, with a streamed answer each round: the JS heap after a
 *   collection, DOM nodes, listeners, live object URLs and detached nodes after each round.
 *
 * Numbers only, the median of `--runs` page loads where a phase is timed; `--json <file>` writes them all. The
 * instrumentation (a React DevTools hook that counts commits and walks the fibers that rendered, wrapped timers and
 * observers) is installed before the page's first script and costs a little time of its own, more while the fiber
 * walk is on: render counts are read in their own passes, never in a timed one.
 *
 * `--check` runs only the phases `BUDGETS` names, once each, on a development build, and fails when a count is over its
 * budget. `--report` runs the same and fails nothing: it writes each count beside its budget to the log and to the job's
 * summary (`GITHUB_STEP_SUMMARY`), which is how CI runs it.
 *
 *   node scripts/audit-desk-performance.mjs [--phases start,switch,…] [--runs 5] [--dev] [--cpu 4] [--json <file>] [--check | --report]
 */
/**
 * What `--check` holds the desk to, and `--report` (`npm run report:desk-performance`, main's `desk-performance` job in CI)
 * reads it against: counts, never times, so a slower runner can't move them. Each limit sits above what the desk does now, with room for a little drift, and far
 * below what it did before the fixes it holds (`docs/public-audits/2026-12-06/desk-performance-2026-12.md`).
 */
const DEFAULT_PHASES = "start,switch,typing,palette,stream,streamAway,scroll,surfaces,idle,memory"
const BUDGETS = {
  // 0.3 commits and 2.5 components a batch: a streamed batch draws the answer's last block, not the transcript.
  stream: { commitsPerBatch: 1, componentsPerBatch: 8 },
  // None and 0.3 a batch into a Fin off screen: the rail's row and the Apex's roster read only what they show.
  streamAway: { commitsPerBatch: 0.5, componentsPerBatch: 3 },
  // One commit and 52 components a key, 83 with the mention list open; the composer's pickers, chips and notices drew
  // again for every key (134), and a key took three commits: a deferred copy of the draft drew the Apex route note
  // again, and the key's release set the mention to what it was (150 components with the list open).
  typing: { draftCommitsPerKey: 1, draftComponentsPerKey: 60, mentionCommitsPerKey: 1, mentionComponentsPerKey: 100 },
  // About 2,440 components a switch; every rail row drew again for every switch, 3,730, and with its closed menus
  // mounted, 2,550.
  switch: { componentsPerSwitch: 2_600 },
  // About 4,040 components rendered to a second after the first turn; with every rail row's closed menus mounted, 5,200.
  start: { startComponents: 4_500 },
  // A minimized window wakes for nothing of the desk's in ten seconds (it took 23: the row check and its frame each
  // second); the mock's own replies set a timer or two. Shown with Fins working, the stepped shimmer and the live
  // marks restyle about 210 times in ten seconds, stepped 30 a second on one grid; it was 1,230, then 400.
  idleLong: { hiddenWakes: 3, shownStyleCount: 320 },
  // A settled desk, shown, wakes ten times in ten seconds, all the mock's own; the stage's layout check read on a
  // two-second clock and made it 14. Hidden, nothing wakes it.
  idle: { shownWakes: 12, hiddenWakes: 1 },
  // "Show all" on a 60,000-line output draws the parts near its view: a few hundred lines, about 12 KB of text, in
  // either look. Console drew a row per line, 59,800 nodes in 900 ms; Reader one text node of 3.5 MB in 230 ms.
  showAll: { consoleNodes: 1_000, consoleDrawnKB: 64, readerNodes: 1_000, readerDrawnKB: 64 },
}

if (process.versions.electron && process.env.MAKO_DESK_AUDIT_COVER) {
  // Another app's window over the audit's, for `gpu`: an opaque one of exactly its bounds, at its level, shown without
  // focus. Not awaited at the top: an Electron main module that awaits its own ready never gets it, so until December
  // 2026 this cover never showed, and the audit's "covered" readings were of a window in view.
  const { app, BrowserWindow } = await import("electron")
  app.dock?.hide()
  void app.whenReady().then(() => {
    const [x, y, width, height] = process.env.MAKO_DESK_AUDIT_COVER.split(",").map(Number)
    const cover = new BrowserWindow({ x, y, width, height, show: false, backgroundColor: "#808080" })
    cover.setAlwaysOnTop(true, "floating")
    cover.showInactive()
    cover.moveTop()
  })
} else if (process.versions.electron) {
  void audit().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { values } = parseArgs({
    options: {
      phases: { type: "string", default: DEFAULT_PHASES },
      runs: { type: "string", default: "5" },
      dev: { type: "boolean", default: false },
      cpu: { type: "string", default: "1" },
      json: { type: "string" },
      url: { type: "string" },
      check: { type: "boolean", default: false },
      report: { type: "boolean", default: false },
    },
  })
  // The check reads counts, which a development build gives as a production one does, without a build first.
  if (values.report) values.check = true
  // `--check --phases showAll` holds only the phases named to their budgets.
  if (values.check) Object.assign(values, { phases: values.phases === DEFAULT_PHASES ? Object.keys(BUDGETS).join(",") : values.phases, runs: "1", dev: !values.url })
  const { testScratch } = await import("./lib/test-scratch.mjs")
  const root = testScratch("mako-desk-audit-")
  const phases = values.phases.split(",")
  const bundle = phases.includes("bundle") ? await bundleAudit() : undefined
  if (bundle) console.log(`bundle ${JSON.stringify(bundle, null, 1)}`)
  const windowPhases = phases.filter((phase) => phase !== "bundle")
  if (!windowPhases.length) {
    if (values.json) await writeFile(resolve(values.json), `${JSON.stringify({ bundle }, null, 2)}\n`)
    process.exit(0)
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-desk-audit", main: fileURLToPath(import.meta.url) }))
  let base = values.url
  let close = async () => undefined
  if (!base && values.dev) {
    const { createServer } = await import("vite")
    const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } }, logLevel: "warn" })
    await server.listen()
    base = server.resolvedUrls.local[0]
    close = () => server.close()
  } else if (!base) {
    const { build, preview } = await import("vite")
    const config = {
      cacheDir: join(root, "cache"),
      // `MAKO_DESK_AUDIT_MINIFY=0`: a production build whose profiles (`MAKO_DESK_AUDIT_PROFILE`) name each function.
      build: { outDir: join(root, "dist"), minify: process.env.MAKO_DESK_AUDIT_MINIFY !== "0", rolldownOptions: { input: resolve("scripts/desk-performance.html") } },
      preview: { host: "127.0.0.1", port: 0 },
      logLevel: "warn",
    }
    await build(config)
    const server = await preview(config)
    base = server.resolvedUrls.local[0]
    close = () => new Promise((done) => server.httpServer.close(done))
  }
  // Without the mock's deliberately failing plugin: its error toast dismisses itself eight seconds after the start, a
  // commit on the wall clock's time that landed inside a measured pass on a slower runner (the mention keys read 1.2).
  const page = "scripts/desk-performance.html?mock&plugins=working"
  const settings = { root, url: new URL(page, base).href, phases: windowPhases, runs: Number(values.runs), dev: values.dev, cpu: Number(values.cpu), json: values.json ? resolve(values.json) : null, check: values.check, report: values.report }
  const env = { ...process.env, MAKO_DESK_AUDIT: JSON.stringify(settings) }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    // `MAKO_DESK_AUDIT_SWITCHES`: Chromium switches for the window's Electron, to measure one (`--disable-features=SkiaGraphite`).
    const switches = (process.env.MAKO_DESK_AUDIT_SWITCHES ?? "").split(" ").filter(Boolean)
    const child = spawn(resolve("node_modules/.bin/electron"), ["--js-flags=--expose-gc", ...switches, root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await close()
  }
}

/**
 * What loads before the first paint (the start set and what `main.tsx` awaits, as `check-desk-start-set.mjs` reads
 * them) by module and by package, from a production build of `index.html`: where its bytes are, and which heavy
 * libraries (highlighters, Markdown, diagrams, the terminal, PDF, Office) are in it.
 */
async function bundleAudit() {
  const { build } = await import("vite")
  let awaitedIds = []
  const awaitedImports = {
    name: "mako-desk-awaited-imports",
    generateBundle() {
      const main = [...this.getModuleIds()].find((id) => /[\\/]src[\\/]main\.tsx$/.test(id))
      awaitedIds = main ? (this.getModuleInfo(main)?.dynamicallyImportedIds ?? []).filter((id) => /[\\/]src[\\/](App\.tsx|state[\\/]thread-app-host\.ts)$/.test(id)) : []
    },
  }
  const result = await build({ logLevel: "error", plugins: [awaitedImports], build: { write: false, reportCompressedSize: false } })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((each) => each.output)
  const chunks = new Map(outputs.filter((item) => item.type === "chunk").map((chunk) => [chunk.fileName, chunk]))
  const entries = [...chunks.values()].filter((chunk) => chunk.isEntry && chunk.facadeModuleId?.endsWith("index.html"))
  const awaited = awaitedIds.map((id) => [...chunks.values()].find((chunk) => chunk.moduleIds.includes(id))).filter(Boolean)
  const reach = (roots) => {
    const seen = new Set(roots.map((chunk) => chunk.fileName))
    const queue = [...seen]
    while (queue.length)
      for (const next of chunks.get(queue.shift())?.imports ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        queue.push(next)
      }
    return seen
  }
  const start = reach(entries)
  const paint = reach([...entries, ...awaited])
  const packageOf = (id) => {
    const at = id.lastIndexOf("node_modules/")
    if (at < 0) return id.includes("/packages/") ? `packages/${id.split("/packages/")[1].split("/")[0]}` : id.includes("/src/") ? `src/${id.split("/src/")[1].split("/")[0]}` : "other"
    const rest = id.slice(at + 13).split("/")
    return rest[0].startsWith("@") ? `${rest[0]}/${rest[1]}` : rest[0]
  }
  const modules = []
  for (const file of paint)
    for (const [id, info] of Object.entries(chunks.get(file)?.modules ?? {})) modules.push({ id: id.replace(/^.*?(node_modules|src|packages)\//, "$1/"), bytes: info.renderedLength, start: start.has(file), pkg: packageOf(id) })
  const byPackage = {}
  for (const each of modules) byPackage[each.pkg] = (byPackage[each.pkg] ?? 0) + each.bytes
  const HEAVY = /shiki|highlight|markdown|remark|rehype|micromark|mdast|hast|mermaid|xterm|pdfjs|file-viewer|katex|cytoscape|d3|zod|radix|cmdk|lucide|react-icons|sonner|tanstack/
  const allBytes = [...chunks.values()].reduce((total, chunk) => total + Buffer.byteLength(chunk.code), 0)
  return {
    chunks: chunks.size,
    allKB: Math.round(allBytes / 1024),
    startChunks: start.size,
    startKB: Math.round([...start].reduce((total, file) => total + Buffer.byteLength(chunks.get(file).code), 0) / 1024),
    paintChunks: paint.size,
    paintKB: Math.round([...paint].reduce((total, file) => total + Buffer.byteLength(chunks.get(file).code), 0) / 1024),
    paintByPackageKB: Object.fromEntries(Object.entries(byPackage).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([name, bytes]) => [name, Math.round(bytes / 1024)])),
    heavyInPaintKB: Object.fromEntries(Object.entries(byPackage).filter(([name]) => HEAVY.test(name)).sort((a, b) => b[1] - a[1]).map(([name, bytes]) => [name, Math.round(bytes / 1024)])),
    largestModulesKB: modules.sort((a, b) => b.bytes - a.bytes).slice(0, 40).map((each) => `${each.id} ${Math.round(each.bytes / 1024)}${each.start ? " (start)" : ""}`),
  }
}

/**
 * Installed before the page's first script. A React DevTools hook (React reports every commit to one when it's there,
 * in its production build too) counts commits, and while `__perf.walk` is on, walks each commit's fibers the way
 * DevTools does (into a child list only when it isn't the one the last commit held) and counts the components that
 * rendered by name. Timers, frames, idle callbacks and observers are wrapped to count what fires, and with
 * `__perf.stacks` on, by the first frame of the stack that set them. Object URLs are counted live.
 * `__perf.hidden(true)` says the document is hidden, as a minimized window's is.
 */
const INSTRUMENT = `(() => {
  const P = window.__perf = { commits: 0, walk: false, stacks: false, rendered: new Map(), fired: new Map(), sources: new Map(), urls: new Set(), urlsMade: 0, firstTurn: 0, longTasks: [] }
  const COMPONENT = new Set([0, 1, 11, 15])
  const nameOf = (fiber) => {
    const type = fiber.type
    if (!type) return '?'
    return type.displayName || type.name || type.render?.displayName || type.render?.name || type.type?.displayName || type.type?.name || 'anonymous'
  }
  const walk = (top) => {
    const stack = [top]
    while (stack.length) {
      const fiber = stack.pop()
      if (COMPONENT.has(fiber.tag) && (!fiber.alternate || (fiber.flags & 1))) { const name = nameOf(fiber); P.rendered.set(name, (P.rendered.get(name) || 0) + 1) }
      if (!fiber.alternate || fiber.child !== fiber.alternate.child) for (let child = fiber.child; child; child = child.sibling) stack.push(child)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), isDisabled: false,
    inject() { return 1 }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) { P.commits += 1; if (P.walk) walk(root.current) },
  }
  const source = () => {
    const lines = (new Error().stack || '').split('\\n').slice(3)
    const line = lines.find((each) => !each.includes('__perf') && !/node_modules|\\/deps\\//.test(each)) || lines[0] || ''
    return line.trim().replace(/^at /, '').replace(/\\?[^:)]*/, '').replace(/^.*\\/(src|scripts)\\//, '$1/')
  }
  const count = (kind, from) => {
    P.fired.set(kind, (P.fired.get(kind) || 0) + 1)
    if (from) { const key = kind + ' ' + from; P.sources.set(key, (P.sources.get(key) || 0) + 1) }
  }
  const wrapTimer = (name) => {
    const original = window[name]
    window[name] = function (callback, ...rest) {
      if (typeof callback !== 'function') return original.call(this, callback, ...rest)
      const from = P.stacks ? source() : ''
      return original.call(this, function (...args) { count(name, from); return callback.apply(this, args) }, ...rest)
    }
  }
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback']) wrapTimer(name)
  P.raf = (callback) => window.__perfRaf(callback)
  for (const name of ['ResizeObserver', 'IntersectionObserver', 'MutationObserver']) {
    const Original = window[name]
    window[name] = class extends Original {
      constructor(callback, options) {
        const from = P.stacks ? source() : ''
        super((...args) => { count(name, from); return callback(...args) }, options)
      }
    }
  }
  const make = URL.createObjectURL, revoke = URL.revokeObjectURL
  URL.createObjectURL = (object) => { const url = make(object); P.urls.add(url); P.urlsMade += 1; return url }
  URL.revokeObjectURL = (url) => { P.urls.delete(url); return revoke(url) }
  let hidden = false
  const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
  const hiddenFlag = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return hidden ? 'hidden' : visibility.get.call(this) } })
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return hidden || hiddenFlag.get.call(this) } })
  P.hidden = (value) => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event(value ? 'blur' : 'focus')) }
  P.reset = () => { P.commits = 0; P.rendered.clear(); P.fired.clear(); P.sources.clear() }
  P.snapshot = () => ({ commits: P.commits, rendered: Object.fromEntries([...P.rendered].sort((a, b) => b[1] - a[1])), fired: Object.fromEntries(P.fired), sources: Object.fromEntries([...P.sources].sort((a, b) => b[1] - a[1]).slice(0, 40)), urls: P.urls.size, urlsMade: P.urlsMade })
  new PerformanceObserver((list) => { for (const entry of list.getEntries()) P.longTasks.push({ at: entry.startTime, ms: entry.duration }) }).observe({ type: 'longtask', buffered: true })
  // The first frame that holds a transcript's turn, read on the page's own frames (the unwrapped one, uncounted).
  const frame = (at) => {
    if (document.querySelector('[data-exchange]')) { P.firstTurn = at; return }
    if (at < 30000) requestAnimationFrameOriginal(frame)
  }
  const requestAnimationFrameOriginal = Object.getPrototypeOf(window).requestAnimationFrame?.bind(window) || window.requestAnimationFrame
  requestAnimationFrameOriginal(frame)
})()`

const median = (values) => {
  const sorted = values.filter(Number.isFinite).sort((left, right) => left - right)
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : null
}
const quantile = (values, q) => {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : null
}
const round = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : value)
const sum = (values) => values.reduce((total, value) => total + value, 0)
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
/** The medians of each numeric key across runs. */
const medians = (runs) => Object.fromEntries(Object.keys(runs[0]).filter((key) => Number.isFinite(runs[0][key])).map((key) => [key, round(median(runs.map((run) => run[key])))]))
/** The top `n` of a name → count table, divided by `per`. */
const top = (table, n = 12, per = 1) => Object.fromEntries(Object.entries(table).sort((a, b) => b[1] - a[1]).slice(0, n).map(([name, value]) => [name, round(value / per)]))

let settings
let BrowserWindowClass

async function audit() {
  const { app, BrowserWindow } = await import("electron")
  BrowserWindowClass = BrowserWindow
  settings = JSON.parse(process.env.MAKO_DESK_AUDIT)
  app.setPath("userData", join(settings.root, "profile"))
  app.dock?.hide()
  app.commandLine.appendSwitch("force-prefers-no-reduced-motion")
  app.on("window-all-closed", () => undefined)
  await app.whenReady()
  if (process.env.MAKO_DESK_AUDIT_LOG) console.log("ready")
  const results = { url: settings.url, react: settings.dev ? "development" : "production", cpu: settings.cpu }
  for (const phase of settings.phases) {
    const run = PHASES[phase]
    assert.ok(run, `No phase ${phase}: ${Object.keys(PHASES).join(", ")}`)
    const started = Date.now()
    results[phase] = await run()
    console.log(`${phase} (${Math.round((Date.now() - started) / 1000)} s) ${JSON.stringify(results[phase])}`)
  }
  if (settings.json) await writeFile(settings.json, `${JSON.stringify(results, null, 2)}\n`)
  if (settings.check) {
    const rows = Object.entries(BUDGETS).filter(([phase]) => results[phase]).flatMap(([phase, limits]) =>
      Object.entries(limits).map(([key, limit]) => ({ name: `${phase} ${key}`, value: results[phase][key], limit, over: !(results[phase][key] <= limit) }))
    )
    const over = rows.filter((row) => row.over)
    for (const each of over) console.error(`${each.name}: ${each.value}, over its ${each.limit}`)
    if (!over.length) console.log("Within every budget.")
    if (settings.report && process.env.GITHUB_STEP_SUMMARY) {
      const lines = [`### The desk's counts: ${over.length ? `${over.length} over budget` : "within every budget"}`, "", "| count | now | budget |", "|---|---|---|", ...rows.map((row) => `| ${row.name} | ${row.value}${row.over ? " (over)" : ""} | ${row.limit} |`)]
      await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`)
    }
    app.exit(over.length && !settings.report ? 1 : 0)
    return
  }
  app.exit(0)
}

/**
 * A fresh window on the mock desk at `query`, instrumented, loaded; `ready` waits for a transcript's turn. Never shown,
 * and painting as if it were (no background throttling), unless `shown`: then it is a desk window as the app makes one,
 * throttled when hidden, and the caller shows it.
 */
async function open(query = "", { ready = true, shown = false, profile = "", walk = false, url = settings.url, css = "" } = {}) {
  const window = new BrowserWindowClass({ width: 1440, height: 900, show: false, ...(!shown && { webPreferences: { backgroundThrottling: false } }) })
  const page = window.webContents
  // Commands to a window that has loaded nothing yet wait for it: load a blank page first.
  await page.loadURL("about:blank")
  page.debugger.attach("1.3")
  const send = (method, params) => page.debugger.sendCommand(method, params)
  await send("Page.enable")
  await send("Page.addScriptToEvaluateOnNewDocument", { source: INSTRUMENT })
  // Counting what renders from the page's first commit: the start's own components, in a load that isn't timed.
  if (walk) await send("Page.addScriptToEvaluateOnNewDocument", { source: "window.__perf.walk = true" })
  // A stylesheet in force from the first frame, for a phase that compares the desk with and without some of its CSS.
  if (css) await send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const sheet = new CSSStyleSheet(); sheet.replaceSync(${JSON.stringify(css)}); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet] })()` })
  await send("Performance.enable", { timeDomain: "threadTicks" })
  // A Mac set to Reduce transparency wears solid chrome where no look was chosen (`sidebarInEffect`):
  // `MAKO_DESK_AUDIT_TRANSPARENCY=allow` reads the page as one on a Mac that isn't, so the default glass is measured.
  if (process.env.MAKO_DESK_AUDIT_TRANSPARENCY === "allow") await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "no-preference" }] })
  if (settings.cpu > 1) await send("Emulation.setCPUThrottlingRate", { rate: settings.cpu })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what, ms = 60_000) => {
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
      await wait(25)
    }
  }
  const metrics = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map((each) => [each.name, each.value]))
  if (process.env.MAKO_DESK_AUDIT_LOG) {
    console.log(`open ${query || "(desk)"}`)
    page.on("console-message", (details) => {
      if (details.level === "error") console.log(`[page] ${details.message}`)
    })
  }
  // With `MAKO_DESK_AUDIT_PROFILE`, a page opened with `profile` is profiled from its navigation (`start`'s first load).
  const startProfile = profile && process.env.MAKO_DESK_AUDIT_PROFILE
  if (startProfile) {
    await send("Profiler.enable")
    await send("Profiler.setSamplingInterval", { interval: 100 })
    await send("Profiler.start")
  }
  await page.loadURL(`${url}${query}`).catch((error) => {
    if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
  })
  // `MAKO_DESK_AUDIT_APPEARANCE=<json>`: every phase on that look (a glass sidebar's moving background, say).
  if (process.env.MAKO_DESK_AUDIT_APPEARANCE) {
    await until("typeof window.__deskPerf === 'function'", "the perf page's hooks")
    await evaluate(`window.__deskPerf().then(({ prefsStore }) => (prefsStore.set({ appearance: ${process.env.MAKO_DESK_AUDIT_APPEARANCE} }), true))`)
  }
  // `MAKO_DESK_AUDIT_PREFS=<json>`: every phase with these preferences (`{"chatStyle":"console"}`, say).
  if (process.env.MAKO_DESK_AUDIT_PREFS) {
    await until("typeof window.__deskPerf === 'function'", "the perf page's hooks")
    await evaluate(`window.__deskPerf().then(({ prefsStore }) => (prefsStore.set(${process.env.MAKO_DESK_AUDIT_PREFS}), true))`)
  }
  if (ready) {
    await until("Boolean(document.querySelector('[data-exchange]'))", "a transcript's turn")
    await evaluate("document.fonts.ready.then(() => true)")
  }
  const close = async () => {
    if (startProfile) await writeFile(join(startProfile, `${profile}.cpuprofile`), JSON.stringify((await send("Profiler.stop")).profile))
    window.destroy()
  }
  /** With `MAKO_DESK_AUDIT_PROFILE=<folder>`, a CPU profile of `run` there as `<name>.cpuprofile`. */
  const profiled = async (name, run) => {
    const folder = process.env.MAKO_DESK_AUDIT_PROFILE
    if (!folder) return run()
    await send("Profiler.enable")
    await send("Profiler.setSamplingInterval", { interval: 100 })
    await send("Profiler.start")
    try {
      return await run()
    } finally {
      const { profile } = await send("Profiler.stop")
      await writeFile(join(folder, `${name}.cpuprofile`), JSON.stringify(profile))
    }
  }
  /**
   * Once the pieces the desk reads after its first transcript (`readDeskPieces`) have landed and their slots have drawn
   * them. They land as fast as the dev server hands them over, so on a slower runner a palette's or a dialog's slot drew
   * inside a measured pass and its commits were counted as the pass's (typing read 1.1 commits a key on CI).
   */
  const settled = async () => {
    await until("performance.getEntriesByName('mako:desk-pieces').length > 0", "the desk's pieces read")
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  }
  return { window, page, send, evaluate, until, metrics, close, profiled, settled }
}

const ROWS = ".thread-jump-scope [data-flip-key]"
/**
 * The long transcript `stream`, `scroll` and `transcript` read: 300 turns of prose and code unless
 * `MAKO_DESK_AUDIT_TURNS` says how many, and `MAKO_DESK_AUDIT_QUERY` adds to the mock's address (`&heavy=1`: every
 * tenth turn with a 3,000-line command output, a 1,200-line file's diff, thinking, a table and a longer fence).
 */
const LONG_TURNS = Number(process.env.MAKO_DESK_AUDIT_TURNS ?? 300)
const LONG_QUERY = process.env.MAKO_DESK_AUDIT_QUERY ?? ""
/** How long `stream`'s answer already is when its measured batches start: none unless `MAKO_DESK_AUDIT_STREAM_PREFILL` says. */
const STREAM_PREFILL = Number(process.env.MAKO_DESK_AUDIT_STREAM_PREFILL ?? 0)

/** The mock desk's Apex open at the end of `turns` earlier turns (300: a long, windowed transcript), its Fins working. */
async function openLong(turns = LONG_TURNS, { shown = false, query = LONG_QUERY, css = "" } = {}) {
  const desk = await open(`&app=apex&turns=${turns}${query}`, { ready: false, shown, css })
  await desk.until(`[...document.querySelectorAll('${ROWS}')].some((row) => row.innerText.includes('Mobile polish'))`, "the Apex's row")
  await wait(800)
  await desk.evaluate(`[...document.querySelectorAll('${ROWS}')].find((row) => row.innerText.includes('Mobile polish')).click(), true`)
  await desk.until("Boolean(document.querySelector('[data-live-conversation$=ead] [data-exchange]'))", "the Apex's turns")
  await desk.settled()
  await wait(1_500)
  return desk
}

// Exercise actual renderer focus changes without taking the person's keyboard away from their app.
async function checkApexMotion(desk) {
  const focus = (enabled) => desk.send("Emulation.setFocusEmulationEnabled", { enabled })
  const running = () => desk.evaluate(`document.getAnimations().filter(a => a.playState === "running" &&
    a.effect.target.closest('[data-shiver], .live-mark[data-kind="fin"]') && /^(live-mark-|shimmer-|shiver-bar-)/.test(a.animationName)).length`)
  await focus(true)
  const active = await running()
  assert.ok(active > 0, "The focused Apex has work in motion")
  await focus(false)
  assert.equal(await running(), 0, "The visible Apex rests on blur")
  await focus(true)
  assert.ok(await running() > 0, "The Apex moves again on focus")
}

async function streamPhase(away) {
  const results = []
  for (const walk of [false, true]) {
    // The mock desk's live conversation: its Apex, at the end of 300 turns.
    const desk = await openLong()
    if (walk) await desk.evaluate("window.__perf.walk = true")
    const before = await desk.metrics()
    const stream = await (walk ? (run) => run() : (run) => desk.profiled("stream", run))(() => desk.evaluate(`(async () => {
      const { acpStore, applyLiveBatch } = await window.__deskPerf()
      const state = acpStore.get()
      const conversation = ${away}
        ? Object.values(state.conversations).find((each) => each.kind === 'live' && each.key !== state.activeKey)
        : state.conversations[state.activeKey] ?? Object.values(state.conversations).find((each) => each.kind === 'live')
      if (!conversation || conversation.kind !== 'live') return { error: 'no live conversation ' + (${away} ? 'off screen' : 'on screen: ' + state.activeKey) }
      const id = conversation.session.id
      const revision = () => acpStore.get().conversations[id].revision ?? 0
      const session = conversation.session
      applyLiveBatch({ id, revision: revision() + 1, updates: [], session: { ...session, status: 'running' } })
      await new Promise((done) => setTimeout(done, 300))
      window.__perf.reset()
      const tasks = []
      const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) tasks.push(entry.duration) })
      observer.observe({ type: 'longtask' })
      const paragraph = (n) => 'Paragraph ' + n + ' of a long answer says what was found and why it matters, in plain words that run on for a few lines so the transcript wraps them as it would a real reply. '.repeat(3) + '\\n\\n'
      const code = '\`\`\`ts\\n' + Array.from({ length: 24 }, (_, line) => 'export const value' + line + ' = compute(' + line + ', { cached: true, retries: 3 })').join('\\n') + '\\n\`\`\`\\n\\n'
      const table = '| File | Lines | What changed |\\n| --- | --- | --- |\\n' + Array.from({ length: 12 }, (_, row) => '| src/file-' + row + '.ts | ' + (row * 17 + 4) + ' | The reader keeps its place while the rows above it settle |').join('\\n') + '\\n\\n'
      const long = [1, 2, 3, 4, 5].map(paragraph).join('') + code + [6, 7].map(paragraph).join('') + table + [8, 9, 10].map(paragraph).join('')
      // \`MAKO_DESK_AUDIT_STREAM_PREFILL\`: the answer already this long when the measured batches start, as late in a long reply.
      let prefill = ''
      for (let n = 11; prefill.length < ${STREAM_PREFILL}; n += 1) prefill += paragraph(n) + (n % 5 === 0 ? code : '')
      if (prefill) {
        applyLiveBatch({ id, revision: revision() + 1, updates: [{ kind: 'text', text: prefill }] })
        await new Promise((done) => setTimeout(done, 2000))
        window.__perf.reset()
      }
      const batches = 240
      const size = Math.ceil(long.length / batches)
      const gaps = [], applies = []
      let previous = 0
      for (let batch = 0; batch < batches; batch += 1) {
        const at = await new Promise((done) => requestAnimationFrame(done))
        if (previous) gaps.push(at - previous)
        previous = at
        const begun = performance.now()
        applyLiveBatch({ id, revision: revision() + 1, updates: [{ kind: 'text', text: long.slice(batch * size, (batch + 1) * size) }] })
        applies.push(performance.now() - begun)
      }
      await new Promise((done) => setTimeout(done, 200))
      const snapshot = window.__perf.snapshot()
      applyLiveBatch({ id, revision: revision() + 1, updates: [], session: { ...session, status: 'ready' } })
      observer.disconnect()
      return { gaps, tasks, batches, snapshot, applies }
    })()`))
    assert.ok(!stream.error, stream.error)
    const after = await desk.metrics()
    desk.close()
    results.push({ walk, stream, task: ((after.TaskDuration - before.TaskDuration) * 1000) / stream.batches, script: ((after.ScriptDuration - before.ScriptDuration) * 1000) / stream.batches, style: ((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000) / stream.batches, layout: ((after.LayoutDuration - before.LayoutDuration) * 1000) / stream.batches })
  }
  const [timed, walked] = results
  return {
    batches: timed.stream.batches,
    commitsPerBatch: round(timed.stream.snapshot.commits / timed.stream.batches),
    componentsPerBatch: round(sum(Object.values(walked.stream.snapshot.rendered)) / walked.stream.batches),
    topRenderedPerBatch: top(walked.stream.snapshot.rendered, 15, walked.stream.batches),
    applyMsP50: round(quantile(timed.stream.applies, 0.5)),
    applyMsP95: round(quantile(timed.stream.applies, 0.95)),
    frameMsP50: round(quantile(timed.stream.gaps, 0.5)),
    frameMsP95: round(quantile(timed.stream.gaps, 0.95)),
    frameMsMax: round(Math.max(...timed.stream.gaps)),
    framesOver33: timed.stream.gaps.filter((gap) => gap > 33.4).length,
    longTasks: timed.stream.tasks.length,
    longTaskMs: round(sum(timed.stream.tasks)),
    taskMsPerBatch: round(timed.task),
    scriptMsPerBatch: round(timed.script),
    styleMsPerBatch: round(timed.style),
    layoutMsPerBatch: round(timed.layout),
    timersPerBatch: top(timed.stream.snapshot.fired, 8, timed.stream.batches),
  }
  }

const PHASES = {
  async start() {
    const runs = []
    let commitsToTurn = []
    for (let run = 0; run < settings.runs; run += 1) {
      const desk = await open("", { ready: false, profile: run === 0 ? "start" : "" })
      await desk.until("window.__perf.firstTurn > 0", "the first turn", 60_000)
      const commits = await desk.evaluate("window.__perf.commits")
      commitsToTurn.push(commits)
      await wait(5_000)
      const read = await desk.evaluate(`(() => {
        const paint = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? -1
        const mock = performance.getEntriesByName('perf:mock-ready')[0]?.startTime ?? 0
        const turn = window.__perf.firstTurn
        const tasks = window.__perf.longTasks
        const before = tasks.filter((task) => task.at < turn)
        const last = tasks.length ? Math.max(...tasks.map((task) => task.at + task.ms)) : paint
        const scripts = performance.getEntriesByType('resource').filter((entry) => entry.initiatorType === 'script' || entry.name.endsWith('.js'))
        return { paint, mock, turn, interactive: Math.max(turn, last), longTasksToTurn: before.length, longTaskMsToTurn: before.reduce((total, task) => total + task.ms, 0), longestToTurn: Math.max(0, ...before.map((task) => task.ms)), longTasks5s: tasks.length, longTaskMs5s: tasks.reduce((total, task) => total + task.ms, 0), scriptsLoaded: scripts.length, scriptKB: scripts.reduce((total, entry) => total + (entry.encodedBodySize || entry.transferSize || 0), 0) / 1024, nodes: document.getElementsByTagName('*').length }
      })()`)
      const metric = await desk.metrics()
      await desk.close()
      runs.push({
        fcpMs: read.paint,
        firstTurnMs: read.turn,
        interactiveMs: read.interactive,
        fcpFromMockMs: read.paint - read.mock,
        firstTurnFromMockMs: read.turn - read.mock,
        mockReadyMs: read.mock,
        longTasksToTurn: read.longTasksToTurn,
        longTaskMsToTurn: read.longTaskMsToTurn,
        longestTaskToTurnMs: read.longestToTurn,
        longTasks5s: read.longTasks5s,
        longTaskMs5s: read.longTaskMs5s,
        scriptMs5s: metric.ScriptDuration * 1000,
        taskMs5s: metric.TaskDuration * 1000,
        layoutMs5s: metric.LayoutDuration * 1000,
        styleMs5s: metric.RecalcStyleDuration * 1000,
        heapMB5s: metric.JSHeapUsedSize / 1048576,
        scriptsLoaded: read.scriptsLoaded,
        scriptKB: read.scriptKB,
        domNodes: read.nodes,
      })
    }
    // What the start renders, to the first turn and a second after it, in a load of its own: the fiber walk costs time.
    const walked = await open("", { ready: false, walk: true })
    await walked.until("window.__perf.firstTurn > 0", "the first turn", 60_000)
    await wait(1_000)
    const rendered = await walked.evaluate("(window.__perf.walk = false, window.__perf.snapshot())")
    walked.close()
    return { ...medians(runs), commitsToFirstTurn: median(commitsToTurn), startComponents: sum(Object.values(rendered.rendered)), startTopRendered: top(rendered.rendered, 15), runs }
  },

  async switch() {
    const desk = await open()
    await desk.settled()
    const names = await desk.evaluate(`[...document.querySelectorAll('${ROWS}')].map((row) => row.innerText.split('\\n')[0]).filter(Boolean)`)
    assert.ok(names.length >= 3, `the rail lists Threads: ${JSON.stringify(names)}`)
    const targets = names.slice(0, 6)
    const timed = []
    /** The click on a row to the first task after the frame that shows another Thread's turns than before. */
    const SWITCH = (name) => `new Promise((done) => {
      const row = [...document.querySelectorAll('${ROWS}')].find((row) => row.innerText.split('\\n')[0] === ${JSON.stringify(name)})
      if (!row) return done(null)
      const shown = () => { for (const turn of document.querySelectorAll('[data-exchange]')) { const box = turn.getBoundingClientRect(); if (box.height > 0 && box.bottom > 0 && box.top < innerHeight && turn.checkVisibility()) return turn } return null }
      const before = shown()
      const commits = window.__perf.commits
      const start = performance.now()
      row.click()
      const look = () => {
        const now = shown()
        if (now && now !== before) {
          const channel = new MessageChannel(); channel.port1.onmessage = () => done({ ms: performance.now() - start, commits: window.__perf.commits - commits }); channel.port2.postMessage(0)
          return
        }
        if (performance.now() - start > 5000) return done({ ms: -1, commits: window.__perf.commits - commits })
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
    })`
    // Twice round: the first visit of each is cold, the second warm.
    for (const round of ["cold", "warm"])
      await desk.profiled(`switch-${round}`, async () => {
        for (const name of targets) {
          const result = await desk.evaluate(SWITCH(name))
          if (result && result.ms >= 0) timed.push({ round, ...result })
          await wait(400)
        }
      })
    // Which components a warm switch renders.
    await desk.evaluate("window.__perf.reset(), window.__perf.walk = true")
    for (const name of targets) {
      await desk.evaluate(SWITCH(name))
      await wait(400)
    }
    const rendered = await desk.evaluate("(window.__perf.walk = false, window.__perf.snapshot())")
    desk.close()
    const cold = timed.filter((each) => each.round === "cold")
    const warm = timed.filter((each) => each.round === "warm")
    return {
      threads: targets.length,
      missed: targets.length * 2 - timed.length,
      coldMsP50: round(median(cold.map((each) => each.ms))),
      coldMsMax: round(Math.max(...cold.map((each) => each.ms))),
      warmMsP50: round(median(warm.map((each) => each.ms))),
      warmMsMax: round(Math.max(...warm.map((each) => each.ms))),
      commitsPerSwitch: round(median(timed.map((each) => each.commits))),
      componentsPerSwitch: round(sum(Object.values(rendered.rendered)) / targets.length),
      topRendered: top(rendered.rendered, 15, targets.length),
    }
  },

  async typing() {
    const desk = await open()
    const field = ".composer-input"
    await desk.until(`Boolean(document.querySelector('${field}'))`, "the composer")
    await desk.settled()
    await desk.evaluate(`document.querySelector('${field}').focus(), true`)
    const draft = "A long draft that goes on for a while, as a careful request does when it explains what to change and why. ".repeat(38)
    await desk.send("Input.insertText", { text: draft })
    await wait(800)
    const KEYS = `window.__keys = []; document.addEventListener('keydown', (event) => { const at = performance.now(); requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => window.__keys.push(performance.now() - at); channel.port2.postMessage(0) }) }, { capture: true }); true`
    await desk.evaluate(KEYS)
    const typeKeys = async (text, gap = 60) => {
      for (const key of text) {
        const code = key === " " ? "Space" : /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key === "@" ? "Digit2" : ""
        const params = { key, code, text: key, unmodifiedText: key, windowsVirtualKeyCode: key === "@" ? 50 : key.toUpperCase().charCodeAt(0), modifiers: key === "@" ? 8 : 0 }
        await desk.send("Input.dispatchKeyEvent", { type: "keyDown", ...params })
        await desk.send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
        await wait(gap)
      }
    }
    const read = async (label) => {
      const keys = await desk.evaluate("window.__keys.splice(0)")
      return { [`${label}KeyMsP50`]: round(quantile(keys, 0.5)), [`${label}KeyMsP95`]: round(quantile(keys, 0.95)), [`${label}KeyMsMax`]: round(Math.max(...keys)) }
    }
    const words = " and then the next part of it"
    await desk.profiled("typing", () => typeKeys(words))
    const plain = await read("draft")
    await desk.evaluate("window.__perf.reset(), window.__perf.walk = true")
    await typeKeys(words)
    const plainRendered = await desk.evaluate("(window.__perf.walk = false, window.__perf.snapshot())")
    await desk.evaluate("window.__keys.splice(0)")
    // A mention: `@` opens the list, and the letters after it filter it.
    await typeKeys(" @")
    await wait(600)
    const listed = await desk.evaluate("Boolean(document.querySelector('[role=listbox], [data-mention-list], [cmdk-list]'))")
    await desk.evaluate("window.__keys.splice(0)")
    await desk.evaluate("window.__perf.reset(), window.__perf.walk = true")
    await typeKeys("compo")
    const mentionRendered = await desk.evaluate("(window.__perf.walk = false, window.__perf.snapshot())")
    await desk.evaluate("window.__keys.splice(0)")
    for (let i = 0; i < 5; i += 1) await desk.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 })
    await typeKeys(" @")
    await wait(600)
    await desk.evaluate("window.__keys.splice(0)")
    await typeKeys("compo")
    const mention = await read("mention")
    desk.close()
    return {
      draftChars: draft.length,
      ...plain,
      draftCommitsPerKey: round(plainRendered.commits / words.length),
      draftComponentsPerKey: round(sum(Object.values(plainRendered.rendered)) / words.length),
      draftTopRendered: top(plainRendered.rendered, 12, words.length),
      mentionListOpen: listed,
      ...mention,
      mentionCommitsPerKey: round(mentionRendered.commits / 5),
      mentionComponentsPerKey: round(sum(Object.values(mentionRendered.rendered)) / 5),
      mentionTopRendered: top(mentionRendered.rendered, 12, 5),
    }
  },

  async palette() {
    const runs = []
    for (let run = 0; run < settings.runs; run += 1) {
      const desk = await open()
      await wait(1_500)
      const OPEN = `new Promise((done) => {
        const start = performance.now()
        const look = () => {
          if (document.querySelector('[data-command-palette] input')) { const channel = new MessageChannel(); channel.port1.onmessage = () => done(performance.now() - start); channel.port2.postMessage(0); return }
          if (performance.now() - start > 10000) return done(-1)
          requestAnimationFrame(look)
        }
        window.__paletteLook = look
        document.addEventListener('keydown', function first() { document.removeEventListener('keydown', first, true); requestAnimationFrame(look) }, true)
      })`
      const times = []
      for (let each = 0; each < 2; each += 1) {
        times.push(await desk.profiled(`palette-${run}-${each}`, async () => {
          const opened = desk.evaluate(OPEN)
          await wait(50)
          const params = { key: "k", code: "KeyK", windowsVirtualKeyCode: 75, modifiers: 4 }
          await desk.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
          await desk.send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
          return opened
        }))
        await wait(400)
        await desk.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
        await desk.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
        await desk.until("!document.querySelector('[data-command-palette] input')", "the palette closed")
        await wait(400)
      }
      desk.close()
      runs.push({ firstOpenMs: times[0], againOpenMs: times[1] })
    }
    return medians(runs)
  },

  async stream() {
    return streamPhase(false)
  },

  /**
   * The same answer streamed into a Fin at work off screen while its Apex is shown, as most of a working desk's batches
   * are: what each batch renders in a window that shows none of it (the rail's rows, the Apex's roster, the composer).
   */
  async streamAway() {
    return streamPhase(true)
  },

  async scroll() {
    const runs = []
    for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
      const desk = await openLong()
      const box = await desk.evaluate("(() => { const r = document.querySelector('[data-live-conversation$=ead] [data-transcript-viewport]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()")
      await desk.evaluate("window.__gaps = []; window.__tasks = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__tasks.push(e.duration) }).observe({ type: 'longtask' }); (() => { let last = 0; const tick = (at) => { if (last) window.__gaps.push(at - last); last = at; if (!window.__stop) requestAnimationFrame(tick) }; requestAnimationFrame(tick) })(); true")
      const before = await desk.metrics()
      await (run === 0 ? (go) => desk.profiled("scroll", go) : (go) => go())(async () => {
        const started = Date.now()
        while (Date.now() - started < 4_000) {
          await desk.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -120 })
          await wait(16)
        }
      })
      await wait(300)
      const after = await desk.metrics()
      const read = await desk.evaluate("(window.__stop = true, { gaps: window.__gaps, tasks: window.__tasks, nodes: document.getElementsByTagName('*').length })")
      desk.close()
      runs.push({ frameMsP50: quantile(read.gaps, 0.5), frameMsP95: quantile(read.gaps, 0.95), frameMsMax: Math.max(...read.gaps), framesOver33: read.gaps.filter((gap) => gap > 33.4).length, longTasks: read.tasks.length, longTaskMs: sum(read.tasks), scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000, layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000, styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000, domNodes: read.nodes })
    }
    return medians(runs)
  },

  /**
   * Opening the long transcript (`LONG_TURNS`, `LONG_QUERY`): a click on the Apex's row to the first task after the
   * frame that paints its turns, with React's commits, the script, style and layout time to that frame and the long
   * tasks in the two seconds after; then, settled, the JS heap after a collection, the DOM's nodes and the bytes of
   * text the transcript's rows hold.
   */
  async transcript() {
    const runs = []
    for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
      const desk = await open(`&app=apex&turns=${LONG_TURNS}${LONG_QUERY}`, { ready: false })
      await desk.until(`[...document.querySelectorAll('${ROWS}')].some((row) => row.innerText.includes('Mobile polish'))`, "the Apex's row")
      await desk.settled()
      await wait(1_500)
      await desk.evaluate("window.__tasks = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__tasks.push({ at: e.startTime, ms: e.duration }) }).observe({ type: 'longtask' }); true")
      const before = await desk.metrics()
      const opening = (run === 0 ? (go) => desk.profiled("transcript-open", go) : (go) => go())
      const opened = await opening(() => desk.evaluate(`new Promise((done) => {
        const row = [...document.querySelectorAll('${ROWS}')].find((row) => row.innerText.includes('Mobile polish'))
        const commits = window.__perf.commits
        const start = performance.now()
        row.click()
        const look = () => {
          if (document.querySelector('[data-live-conversation$=ead] [data-exchange]')) {
            const channel = new MessageChannel(); channel.port1.onmessage = () => done({ start, ms: performance.now() - start, commits: window.__perf.commits - commits }); channel.port2.postMessage(0)
            return
          }
          if (performance.now() - start > 30000) return done({ start, ms: -1, commits: window.__perf.commits - commits })
          requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      })`))
      const painted = await desk.metrics()
      await wait(2_000)
      await desk.send("HeapProfiler.enable")
      await desk.send("HeapProfiler.collectGarbage")
      const heap = await desk.send("Runtime.getHeapUsage")
      const read = await desk.evaluate(`(() => {
        const pane = document.querySelector('[data-live-conversation$=ead]')
        const tasks = window.__tasks.filter((task) => task.at >= ${opened.start})
        return { nodes: document.getElementsByTagName('*').length, paneNodes: pane ? pane.getElementsByTagName('*').length : 0, rows: pane ? pane.querySelectorAll('[data-exchange]').length : 0, textKB: pane ? pane.textContent.length / 1024 : 0, tasks }
      })()`)
      await desk.close()
      runs.push({
        openMs: opened.ms,
        openCommits: opened.commits,
        openScriptMs: (painted.ScriptDuration - before.ScriptDuration) * 1000,
        openStyleMs: (painted.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
        openLayoutMs: (painted.LayoutDuration - before.LayoutDuration) * 1000,
        longTasks: read.tasks.length,
        longTaskMs: sum(read.tasks.map((task) => task.ms)),
        heapMB: heap.usedSize / 1048576,
        domNodes: read.nodes,
        paneNodes: read.paneNodes,
        rowsMounted: read.rows,
        paneTextKB: read.textKB,
      })
    }
    return { turns: LONG_TURNS, query: LONG_QUERY, ...medians(runs) }
  },

  /**
   * Opening what a working turn folds away, on the long transcript with `&heavy=1`: the heavy turn nearest the end
   * scrolled into view, then each closed disclosure in it clicked in turn (the turn's steps, the command, the edit) and
   * each "Show all" after: per click, the click to the first task after the frame that paints it, React's commits, and
   * the page's DOM nodes after.
   */
  async expand() {
    const runs = []
    for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
      const desk = await openLong()
      // Wheeled up as a reader does: the pane follows its end while the Apex works, and a scroll set from script is put back.
      const box = await desk.evaluate("(() => { const r = document.querySelector('[data-live-conversation$=ead] [data-transcript-viewport]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()")
      const HEAVY = "[...document.querySelectorAll('[data-live-conversation$=ead] [data-exchange]')].find((turn) => /Turn \\d*1: /.test(turn.textContent))"
      let found = null
      for (let step = 0; step < 600 && !found; step += 1) {
        await desk.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -240 })
        if (step % 4 === 3) found = await desk.evaluate(`(() => { const turn = ${HEAVY}; if (!turn) return null; turn.scrollIntoView({ block: 'start' }); turn.setAttribute('data-audit-expand', ''); return turn.getAttribute('data-exchange') })()`)
        else await wait(16)
      }
      assert.ok(found, "a heavy turn in the transcript (run with MAKO_DESK_AUDIT_QUERY=&heavy=1)")
      await wait(500)
      const CLICK = (pick) => `new Promise((done) => {
        const turn = document.querySelector('[data-audit-expand]')
        const target = turn && (${pick})(turn)
        if (!target) return done(null)
        const label = target.innerText.split('\\n')[0].slice(0, 60)
        const commits = window.__perf.commits
        const start = performance.now()
        target.click()
        requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => done({ label, ms: performance.now() - start, commits: window.__perf.commits - commits, nodes: document.getElementsByTagName('*').length }); channel.port2.postMessage(0) })
      })`
      const clicks = []
      for (let each = 0; each < 12; each += 1) {
        const opened = await desk.evaluate(CLICK("(turn) => turn.querySelector('button[aria-expanded=false]')"))
        if (!opened) break
        clicks.push(opened)
        await wait(400)
      }
      for (let each = 0; each < 6; each += 1) {
        const shown = await desk.evaluate(CLICK("(turn) => [...turn.querySelectorAll('button')].find((button) => /^Show all/.test(button.innerText))"))
        if (!shown) break
        clicks.push(shown)
        await wait(400)
      }
      desk.close()
      runs.push(clicks)
    }
    const totals = runs.map((clicks) => ({ expandMs: sum(clicks.map((click) => click.ms)), clicks: clicks.length, slowestMs: Math.max(0, ...clicks.map((click) => click.ms)), nodesAfter: clicks.at(-1)?.nodes ?? 0 }))
    return { ...medians(totals), first: runs[0] }
  },

  /**
   * "Show all" on a huge command output, in each look: a 30-turn transcript whose heavy turns print `SHOW_ALL_LINES`
   * lines (60,000 unless `MAKO_DESK_AUDIT_SHOW_ALL_LINES` says, about 3.5 MB), the newest heavy turn opened down to its
   * command's output, then its "Show all N characters" pressed: the press to the first task after the frame that
   * paints it, the DOM nodes it added, the text the output then holds drawn and the JS heap it added (each after a
   * collection). Reader's and Console's.
   */
  async showAll() {
    const lines = Number(process.env.MAKO_DESK_AUDIT_SHOW_ALL_LINES ?? 60_000)
    const looks = {}
    for (const look of ["reader", "console"]) {
      const runs = []
      for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
        const desk = await openLong(30, { query: `&heavy=1&lines=${lines}` })
        await desk.evaluate(`window.__deskPerf().then(({ prefsStore }) => (prefsStore.set({ chatStyle: ${JSON.stringify(look)} }), true))`)
        await wait(500)
        const box = await desk.evaluate("(() => { const r = document.querySelector('[data-live-conversation$=ead] [data-transcript-viewport]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()")
        // Turn 21 is the newest heavy one (every tenth from the first); wheeled up to, as a reader does.
        const HEAVY = "[...document.querySelectorAll('[data-live-conversation$=ead] [data-exchange]')].find((turn) => /Turn 21: /.test(turn.textContent))"
        let found = null
        for (let step = 0; step < 400 && !found; step += 1) {
          await desk.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: box.x, y: box.y, deltaX: 0, deltaY: -240 })
          if (step % 4 === 3) found = await desk.evaluate(`(() => { const turn = ${HEAVY}; if (!turn) return null; turn.scrollIntoView({ block: 'start' }); turn.setAttribute('data-audit-show-all', ''); return true })()`)
          else await wait(16)
        }
        assert.ok(found, "the heavy turn")
        // Read by its text, not by what's drawn: a turn out of view isn't drawn (`content-visibility: auto`), and its
        // `innerText` is empty. On CI's Mac, whose screen leaves the window 653 px tall, opening the turn's fold held the
        // reader's place below it and left the whole turn above the view, so no button read "Show all".
        const SHOW_ALL = "[...document.querySelector('[data-audit-show-all]').querySelectorAll('button')].find((button) => /^Show all [\\d,]+ characters/.test(button.textContent))"
        for (let each = 0; each < 12 && !(await desk.evaluate(`Boolean(${SHOW_ALL})`)); each += 1) {
          // Each closed part brought into view before it's pressed, as a reader opens what they see.
          await desk.evaluate("(() => { const closed = document.querySelector('[data-audit-show-all] button[aria-expanded=false]'); closed?.scrollIntoView({ block: 'center' }); closed?.click(); return true })()")
          await wait(400)
        }
        assert.ok(await desk.evaluate(`Boolean(${SHOW_ALL})`), "the output's Show all")
        await desk.evaluate(`${SHOW_ALL}.scrollIntoView({ block: 'center' }), true`)
        await wait(400)
        await desk.send("HeapProfiler.enable")
        await desk.send("HeapProfiler.collectGarbage")
        const heapBefore = (await desk.send("Runtime.getHeapUsage")).usedSize
        const pressed = await desk.evaluate(`new Promise((done) => {
          const button = ${SHOW_ALL}
          const nodes = document.getElementsByTagName('*').length
          const start = performance.now()
          button.click()
          requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => done({ ms: performance.now() - start, nodes: document.getElementsByTagName('*').length - nodes }); channel.port2.postMessage(0) })
        })`)
        // The text the page holds for the output now: its largest block, all 3.5 MB when it's drawn whole.
        const drawnKB = await desk.evaluate("Math.max(...[...document.querySelector('[data-audit-show-all]').querySelectorAll('pre')].map((pre) => pre.textContent.length)) / 1024")
        await wait(600)
        await desk.send("HeapProfiler.collectGarbage")
        const heapAfter = (await desk.send("Runtime.getHeapUsage")).usedSize
        await desk.close()
        runs.push({ showAllMs: pressed.ms, showAllNodes: pressed.nodes, showAllDrawnKB: drawnKB, showAllHeapMB: (heapAfter - heapBefore) / 1048576 })
      }
      looks[look] = medians(runs)
    }
    return {
      lines,
      readerMs: looks.reader.showAllMs, readerNodes: looks.reader.showAllNodes, readerDrawnKB: looks.reader.showAllDrawnKB, readerHeapMB: looks.reader.showAllHeapMB,
      consoleMs: looks.console.showAllMs, consoleNodes: looks.console.showAllNodes, consoleDrawnKB: looks.console.showAllDrawnKB, consoleHeapMB: looks.console.showAllHeapMB,
    }
  },

  async surfaces() {
    const runs = []
    for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
      const desk = await open()
      await wait(1_500)
      const timeTo = async (selector, act) => {
        const watching = desk.evaluate(`new Promise((done) => {
          const start = performance.now()
          const look = () => {
            if (document.querySelector(${JSON.stringify(selector)})) { const channel = new MessageChannel(); channel.port1.onmessage = () => done(performance.now() - start); channel.port2.postMessage(0); return }
            if (performance.now() - start > 10000) return done(-1)
            requestAnimationFrame(look)
          }
          requestAnimationFrame(look)
        })`)
        await act()
        return watching
      }
      const output = await timeTo("[data-output-panel]", async () => {
        const params = { key: "j", code: "KeyJ", windowsVirtualKeyCode: 74, modifiers: 4 }
        await desk.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
        await desk.send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
      })
      await wait(800)
      const changes = await timeTo("[data-changes-header]", () => desk.evaluate("window.__deskPerf().then(({ stage }) => (stage.open('changes'), true))"))
      desk.close()
      runs.push({ outputMs: output, changesMs: changes })
    }
    return medians(runs)
  },

  async highlight() {
    const runs = []
    for (let run = 0; run < Math.min(settings.runs, 3); run += 1) {
      const desk = await open()
      // The workers' own heaps, through their targets.
      const workers = new Map()
      desk.page.debugger.on("message", (_event, method, params) => {
        if (method === "Target.attachedToTarget" && params.targetInfo.type === "worker") workers.set(params.sessionId, params.targetInfo.url)
      })
      await desk.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
      const read = await desk.evaluate(`(async () => {
        const { codeHighlights } = await window.__deskPerf()
        const time = async (source, language) => { const start = performance.now(); const lines = await codeHighlights.want(source, language); return { ms: performance.now() - start, ok: Boolean(lines) } }
        const nonce = Math.random().toString(36).slice(2)
        const first = await time('const first' + nonce + ' = await load({ id: 1 })\\nexport default first' + nonce, 'typescript')
        const again = await time('const again' + nonce + ' = 2', 'typescript')
        const python = await time('def run_' + nonce + '():\\n    return [x * 2 for x in range(10)]', 'python')
        const rust = await time('fn main_' + nonce + '() { println!("{}", 1); }', 'rust')
        return { firstMs: first.ms, sameLanguageMs: again.ms, pythonMs: python.ms, rustMs: rust.ms, ok: first.ok && python.ok && rust.ok }
      })().catch((error) => ({ error: String(error?.stack ?? error) }))`)
      assert.ok(!read.error, read.error)
      await wait(500)
      let workerHeapMB = 0
      for (const [sessionId, url] of workers) {
        if (!/highlight/.test(url)) continue
        try {
          await desk.page.debugger.sendCommand("HeapProfiler.collectGarbage", {}, sessionId)
          workerHeapMB += (await desk.page.debugger.sendCommand("Runtime.getHeapUsage", {}, sessionId)).usedSize / 1048576
        } catch {}
      }
      desk.close()
      assert.ok(read.ok, "every language highlighted")
      runs.push({ ...read, workerHeapMB, workers: workers.size })
    }
    return medians(runs)
  },

  async idle() {
    return idleOf(await open())
  },

  async appearance() {
    const desk = await openLong(300)
    const names = ["Abyss", "Kelp", "Driftwood", "Ink", "Dusk", "Mako"]
    const runs = []
    for (const mode of ["dark", "light"]) {
      await desk.evaluate(`window.__deskPerf().then(({ prefsStore }) => (prefsStore.set({ theme: ${JSON.stringify(mode)} }), true))`)
      await wait(600)
      for (const name of names) {
        const before = await desk.metrics()
        const read = await desk.evaluate(`window.__deskPerf().then(({ prefsStore }) => new Promise((done) => {
          const commits = window.__perf.commits
          const shell = getComputedStyle(document.documentElement).getPropertyValue('--shell')
          const start = performance.now()
          prefsStore.set({ appearance: { theme: ${JSON.stringify(name)} } })
          requestAnimationFrame(() => {
            const channel = new MessageChannel()
            channel.port1.onmessage = () => done({ ms: performance.now() - start, commits: window.__perf.commits - commits, changed: getComputedStyle(document.documentElement).getPropertyValue('--shell') !== shell || ${JSON.stringify(name)} === 'Mako' })
            channel.port2.postMessage(0)
          })
        }))`)
        // The frame that paints it, and then the half second of the controls' own colour transitions that follow it.
        const painted = await desk.metrics()
        await wait(500)
        const after = await desk.metrics()
        assert.ok(read.changed, `${name} changed the root's tokens`)
        runs.push({
          ms: read.ms, commits: read.commits,
          layouts: painted.LayoutCount - before.LayoutCount, layoutMs: (painted.LayoutDuration - before.LayoutDuration) * 1000,
          styleRecalcs: painted.RecalcStyleCount - before.RecalcStyleCount, styleMs: (painted.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
          afterStyleRecalcs: after.RecalcStyleCount - painted.RecalcStyleCount, afterStyleMs: (after.RecalcStyleDuration - painted.RecalcStyleDuration) * 1000, afterLayouts: after.LayoutCount - painted.LayoutCount,
        })
      }
    }
    const elements = await desk.evaluate("document.querySelectorAll('*').length")
    // The same half second with no switch: what the desk restyles on its own meanwhile.
    const quiet = []
    for (let round = 0; round < 6; round += 1) {
      const start = await desk.metrics()
      await wait(500)
      const end = await desk.metrics()
      quiet.push({ quietStyleRecalcs: end.RecalcStyleCount - start.RecalcStyleCount, quietStyleMs: (end.RecalcStyleDuration - start.RecalcStyleDuration) * 1000, quietLayouts: end.LayoutCount - start.LayoutCount })
    }
    desk.close()
    return { elements, switches: runs.length, ...medians(quiet), ...medians(runs), maxMs: Math.max(...runs.map((run) => run.ms)), maxCommits: Math.max(...runs.map((run) => run.commits)), maxLayouts: Math.max(...runs.map((run) => run.layouts)) }
  },

  async backgrounds() {
    const { app } = await import("electron")
    const { spawn } = await import("node:child_process")
    const readings = {}
    const sample = async (desk, ms) => {
      await wait(2_000)
      const renderer = desk.page.getOSProcessId()
      const pick = (metrics) => ({ gpu: metrics.find((each) => each.type === "GPU")?.cpu, renderer: metrics.find((each) => each.pid === renderer)?.cpu })
      const before = pick(app.getAppMetrics())
      const moved = new Set()
      const started = Date.now()
      while (Date.now() - started < ms) {
        // Pointed at now and then, as a person in front of it would: a scene left alone rests after 30 seconds.
        desk.page.sendInputEvent({ type: "mouseMove", x: 700 + (moved.size % 2), y: 400 })
        await wait(Math.min(20_000, ms - (Date.now() - started)))
        moved.add(await desk.evaluate("Boolean(document.querySelector('.ocean-scene[data-water-moving]'))"))
      }
      const after = pick(app.getAppMetrics())
      const core = (key) => (after[key] && before[key] ? round(((after[key].cumulativeCPUUsage - before[key].cumulativeCPUUsage) * 100_000) / ms) : null)
      return { gpuCore: core("gpu"), rendererCore: core("renderer"), moved: moved.has(true) }
    }
    const quiet = settings.url.replace("plugins=working", "plugins=none")
    // `MAKO_DESK_AUDIT_BACKGROUNDS=Mako,Chicago` measures those alone.
    for (const id of process.env.MAKO_DESK_AUDIT_BACKGROUNDS?.split(",") ?? ["Mako", "Abyss", "Chicago"]) {
      const desk = await open("&events", { shown: true, ready: false, url: quiet })
      await desk.until("Boolean(document.querySelector('[data-rail-threads-heading], [data-exchange]'))", "the desk")
      // `MAKO_DESK_AUDIT_SIDEBAR=glass`: each background frosted behind the whole window too, under clear chrome.
      const sidebar = process.env.MAKO_DESK_AUDIT_SIDEBAR ?? "solid"
      await desk.evaluate(`window.__deskPerf().then(({ prefsStore }) => (prefsStore.set({ theme: 'dark', appearance: { theme: ${JSON.stringify(id)}, style: 'cinematic', motion: true, sidebar: ${JSON.stringify(sidebar)} } }), true))`)
      const params = { key: "n", code: "KeyN", windowsVirtualKeyCode: 78, modifiers: 4 }
      desk.window.setAlwaysOnTop(true, "floating")
      desk.window.show()
      app.focus({ steal: true })
      desk.window.focus()
      await desk.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...params })
      await desk.send("Input.dispatchKeyEvent", { type: "keyUp", ...params })
      await desk.until(`document.querySelector('[data-window-shell] > .window-backdrop')?.dataset.scene === ${JSON.stringify(id)}`, `an empty Thread wearing ${id}`)
      // Out of the composer, as a person looking at the empty Thread would be: typing rests the scene. A window the audit
      // shows from a terminal never has the system's focus, which the scene needs to move: the page is told it has.
      await desk.evaluate("Object.defineProperty(document, 'hasFocus', { value: () => true }), dispatchEvent(new Event('focus')), document.activeElement?.blur(), true")
      // With `MAKO_DESK_AUDIT_SHOTS=<folder>`, the empty Thread wearing it, as `<id>.png`.
      if (process.env.MAKO_DESK_AUDIT_SHOTS) {
        await wait(1_200)
        await writeFile(join(process.env.MAKO_DESK_AUDIT_SHOTS, `${id}.png`), (await desk.page.capturePage()).toPNG())
      }
      const shown = await sample(desk, 60_000)
      const bounds = desk.window.getBounds()
      const env = { ...process.env, MAKO_DESK_AUDIT_COVER: [bounds.x, bounds.y, bounds.width, bounds.height].join(",") }
      const other = spawn(process.execPath, [settings.root], { env, stdio: "ignore" })
      // The desktop app's cover watch says so where it's built; here the page hears what it would say.
      await wait(1_500)
      await desk.evaluate("window.makoMockHost.emit({ type: 'window-covered', covered: true }), true")
      const covered = await sample(desk, 60_000)
      other.kill()
      readings[id] = { shown, covered }
      desk.close()
    }
    return readings
  },

  /**
   * What a settled desk costs Chromium's GPU process and its own renderer, in a window shown on screen as the app shows
   * one (without focus, throttled when hidden as the app's are, and above the person's own windows, which would
   * otherwise cover it as they happen to stand): CPU (% of a core) and idle wake-ups a second from Electron's process
   * metrics, the page's visibility, and its running animations. A quiet desk, then the working Apex: shown, with every
   * animation paused (what the animations cost), covered by another app's window of exactly its bounds (a maximized
   * editor over a maximized desk, which macOS doesn't call covering), hidden, minimized, and pointed at again. With the
   * Mac's cover helper built (`build/mako-sleep-watch`, `build:electron`), the desktop app's cover watch
   * (`window-cover-electron.ts`) tells the page what it reads, as the app does; without it, the page has only the
   * two-minute unattended stand-in, read too. The window is on screen for about one minute, or three without the helper.
   */
  async gpu() {
    const { app } = await import("electron")
    const readings = {}
    const sample = async (desk, label, ms = 10_000) => {
      await wait(2_000)
      const renderer = desk.page.getOSProcessId()
      const pick = (metrics) => ({ gpu: metrics.find((each) => each.type === "GPU")?.cpu, renderer: metrics.find((each) => each.pid === renderer)?.cpu })
      const before = pick(app.getAppMetrics())
      await wait(ms)
      const after = pick(app.getAppMetrics())
      // Percent of one core over the window, from each process's CPU seconds.
      const core = (key) => (after[key] && before[key] ? round(((after[key].cumulativeCPUUsage - before[key].cumulativeCPUUsage) * 100_000) / ms) : null)
      const page = await desk.evaluate("({ visibility: document.visibilityState, focused: document.hasFocus(), animations: document.getAnimations().filter((each) => each.playState === 'running').length })")
      readings[label] = { gpuCore: core("gpu"), gpuWakesPerS: after.gpu?.idleWakeupsPerSecond ?? null, rendererCore: core("renderer"), rendererWakesPerS: after.renderer?.idleWakeupsPerSecond ?? null, ...page }
    }
    const show = (desk) => {
      desk.window.setAlwaysOnTop(true, "floating")
      desk.window.showInactive()
    }
    const quiet = await open("", { shown: true })
    show(quiet)
    await sample(quiet, "quietShown")
    readings.quietLayers = await layerReading(quiet)
    quiet.close()
    const desk = await openLong(20, { shown: true, query: "&events" })
    const opened = Date.now()
    // The desktop app's cover watch, built from its source, on the Mac helper where it's built.
    const helper = resolve("build/mako-sleep-watch")
    let covers
    if (process.platform === "darwin" && existsSync(helper)) {
      const { build } = await import("esbuild")
      const module = join(settings.root, "window-cover.mjs")
      await build({ entryPoints: [resolve("electron/window-cover-electron.ts")], bundle: true, platform: "node", format: "esm", external: ["electron"], outfile: module, logLevel: "warning" })
      const { WindowCovers } = await import(pathToFileURL(module).href)
      covers = new WindowCovers({ helper, send: (_window, covered) => void desk.evaluate(`window.makoMockHost.emit({ type: "window-covered", covered: ${JSON.stringify(covered)} }), true`).catch(() => undefined) })
    }
    show(desk)
    covers?.track(desk.window)
    readings.coverHelper = Boolean(covers)
    await sample(desk, "workingShown")
    readings.workingLayers = await layerReading(desk)
    await desk.evaluate("(() => { const style = document.createElement('style'); style.id = 'audit-paused'; style.textContent = '*, *::before, *::after { animation-play-state: paused !important }'; document.head.append(style); return true })()")
    await sample(desk, "workingShownPaused")
    await desk.evaluate("document.getElementById('audit-paused').remove(), true")
    // Two minutes with neither focus nor input: without the helper, the desk's marks rest (`visible-animation.ts`);
    // with it, a window in view keeps moving.
    if (!covers) {
      await wait(Math.max(0, 125_000 - (Date.now() - opened)))
      await sample(desk, "workingUnattended")
    }
    // Covered by another app's window of its own size: Chromium in Electron still calls the page visible.
    const { spawn } = await import("node:child_process")
    const bounds = desk.window.getBounds()
    const env = { ...process.env, MAKO_DESK_AUDIT_COVER: [bounds.x, bounds.y, bounds.width, bounds.height].join(",") }
    const other = spawn(process.execPath, [settings.root], { env, stdio: "ignore" })
    await sample(desk, "workingCovered")
    other.kill()
    await sample(desk, "workingUncovered")
    desk.window.hide()
    await sample(desk, "workingHidden")
    show(desk)
    desk.window.minimize()
    await sample(desk, "workingMinimized")
    desk.window.restore()
    show(desk)
    // The pointer over it again.
    desk.page.sendInputEvent({ type: "mouseMove", x: 700, y: 400 })
    await sample(desk, "workingPointedAt")
    covers?.dispose()
    desk.close()
    return readings
  },

  /**
   * What the working Apex's motion costs while the person looks at it: the window shown on screen with emulated focus,
   * read three times for ten seconds, then once with every animation paused. A minute on screen.
   */
  async motion() {
    const { app } = await import("electron")
    const desk = await openLong(20, { shown: true })
    // Above the person's own windows, which would otherwise cover it, and hide its page, as they happen to stand.
    desk.window.setAlwaysOnTop(true, "floating")
    desk.window.showInactive()
    const renderer = desk.page.getOSProcessId()
    const pick = () => {
      const metrics = app.getAppMetrics()
      return { gpu: metrics.find((each) => each.type === "GPU")?.cpu, renderer: metrics.find((each) => each.pid === renderer)?.cpu }
    }
    const read = async () => {
      await wait(2_000)
      await desk.evaluate("window.__perf.reset(), true")
      const before = pick()
      const style = await desk.metrics()
      await wait(10_000)
      const after = pick()
      const styled = await desk.metrics()
      const core = (key) => round((after[key].cumulativeCPUUsage - before[key].cumulativeCPUUsage) * 10)
      // What else woke the page: its timers and frames, per second; and what runs on the compositor, by name.
      const page = await desk.evaluate("(() => { const running = document.getAnimations().filter((each) => each.playState === 'running'); return { visibility: document.visibilityState, animations: running.length, running: [...new Set(running.map((each) => each.animationName || each.id || each.constructor.name))], firedPerS: Object.fromEntries(Object.entries(window.__perf.snapshot().fired).map(([name, count]) => [name, count / 10])) } })()")
      return { gpuCore: core("gpu"), gpuWakesPerS: after.gpu.idleWakeupsPerSecond, rendererCore: core("renderer"), rendererTaskMsPerS: round(((styled.TaskDuration - style.TaskDuration) * 1000) / 10), styleCount: styled.RecalcStyleCount - style.RecalcStyleCount, ...page }
    }
    await checkApexMotion(desk)
    const shown = []
    for (let each = 0; each < 3; each += 1) shown.push(await read())
    // With the Apex's answer streaming, a batch every 50 ms, the way a working agent's marks and rows are seen: the
    // same reading, and what the page painted meanwhile, by element.
    await desk.evaluate(`(async () => {
      const { acpStore, applyLiveBatch } = await window.__deskPerf()
      const state = acpStore.get()
      const conversation = state.conversations[state.activeKey]
      if (!conversation || conversation.kind !== 'live') return false
      const id = conversation.session.id
      const revision = () => acpStore.get().conversations[id].revision ?? 0
      applyLiveBatch({ id, revision: revision() + 1, updates: [], session: { ...conversation.session, status: 'running' } })
      let n = 0
      window.__streaming = setInterval(() => applyLiveBatch({ id, revision: revision() + 1, updates: [{ kind: 'text', text: 'Word ' + (n++) + ' of the answer runs on in plain words. ' }] }), 50)
      return true
    })()`)
    // What changes in the rail's rows meanwhile, by the element changed: a row repainted for each batch is its words.
    await desk.evaluate(`(() => { window.__railChanges = {}; window.__railWatch = new MutationObserver((list) => { for (const change of list) { const node = change.target.nodeType === 1 ? change.target : change.target.parentElement; if (!node?.closest('${ROWS}')) continue; const key = change.type + ' ' + node.tagName.toLowerCase() + (node.className && typeof node.className === 'string' ? '.' + node.className.split(' ').slice(0, 2).join('.') : '') + (change.attributeName ? ' @' + change.attributeName : ''); window.__railChanges[key] = (window.__railChanges[key] ?? 0) + 1 } }); window.__railWatch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true }); return true })()`)
    const streaming = { ...(await read()), paints: await paintsOver(desk) }
    streaming.railChanges = await desk.evaluate("(() => { window.__railWatch.disconnect(); return Object.fromEntries(Object.entries(window.__railChanges).sort((a, b) => b[1] - a[1]).slice(0, 8)) })()")
    // The same with the live marks still, to tell what their motion costs while an agent streams.
    await desk.evaluate("(() => { const style = document.createElement('style'); style.id = 'marks-still'; style.textContent = '.live-mark, .live-mark * { animation: none !important; will-change: auto !important }'; document.head.append(style); return true })()")
    const streamingMarksStill = { ...(await read()), paints: await paintsOver(desk) }
    await desk.evaluate("(document.getElementById('marks-still').remove(), clearInterval(window.__streaming), true)")
    await desk.evaluate("(() => { const style = document.createElement('style'); style.id = 'motion-paused'; style.textContent = '*, *::before, *::after { animation-play-state: paused !important }'; document.head.append(style); return true })()")
    const paused = await read()
    desk.close()
    return { ...medians(shown), shown, streaming, streamingMarksStill, paused }
  },

  /**
   * What the GPU process holds, and why, for a plain Thread and for the working Apex, each in a window shown on screen
   * (`layerReading`), with the footprint once the window has closed. `MAKO_DESK_AUDIT_LAYER_VARIANTS='{"name":"css"}'`
   * reads the Apex once for each named stylesheet instead (`""` for none), in force from its first frame, to tell what
   * a style costs: `'{"before":"","noMarks":".live-mark * { animation: none !important }"}'`.
   */
  async layers() {
    const readings = {}
    const show = (desk) => {
      desk.window.setAlwaysOnTop(true, "floating")
      desk.window.showInactive()
    }
    const { app } = await import("electron")
    const quiet = await open("", { shown: true })
    show(quiet)
    readings.thread = await layerReading(quiet)
    // What Chromium draws with here (`chrome://gpu`'s feature status and the GPU's own words), once its GPU process is up.
    const info = await app.getGPUInfo("complete").catch(() => ({}))
    readings.features = { ...app.getGPUFeatureStatus(), skiaBackend: info.auxAttributes?.skiaBackendType ?? info.skiaBackendType ?? null, renderer: info.auxAttributes?.glRenderer ?? null, displayType: info.auxAttributes?.displayType ?? null }
    await quiet.close()
    const variants = JSON.parse(process.env.MAKO_DESK_AUDIT_LAYER_VARIANTS || '{"apex":""}')
    for (const [name, css] of Object.entries(variants)) {
      await wait(3_000)
      readings[`before${name[0].toUpperCase()}${name.slice(1)}ClosedMB`] = (await gpuFootprint())?.gpuFootprintMB
      const desk = await openLong(20, { shown: true, css })
      show(desk)
      readings[name] = await layerReading(desk)
      await desk.close()
    }
    return readings
  },

  /**
   * What one more desk window costs, by process: the person's window alone, then with a hidden 1600×1000 window like
   * the one an agent drives (`openWindow({ agentView })`), then with a second window of its own renderer as the desk
   * opens one today, then with a second window `window.open` made from the first, which shares its renderer.
   */
  async windows() {
    const { app } = await import("electron")
    const first = await open("", { shown: true })
    first.window.showInactive()
    const readings = { alone: await appFootprint() }
    const agent = new BrowserWindowClass({ width: 1600, height: 1000, show: false, enableLargerThanScreen: true, webPreferences: { backgroundThrottling: false } })
    agent.setContentSize(1600, 1000)
    await agent.webContents.loadURL(settings.url)
    await waitFor(() => agent.webContents.executeJavaScript("Boolean(document.querySelector('[data-exchange]'))"), "the agent view's turn")
    readings.agentView = await appFootprint()
    agent.destroy()
    await wait(3_000)
    readings.agentViewClosed = await appFootprint()
    const own = new BrowserWindowClass({ width: 1440, height: 900, show: false })
    own.showInactive()
    await own.webContents.loadURL(settings.url)
    await waitFor(() => own.webContents.executeJavaScript("Boolean(document.querySelector('[data-exchange]'))"), "the second window's turn")
    readings.secondWindow = await appFootprint()
    own.destroy()
    await wait(3_000)
    readings.secondWindowClosed = await appFootprint()
    first.page.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { width: 1440, height: 900, show: false } }))
    const made = new Promise((done) => first.page.once("did-create-window", done))
    await first.evaluate(`Boolean(window.open(${JSON.stringify(settings.url)}, "_blank"))`)
    const opened = await made
    opened.showInactive()
    await waitFor(() => opened.webContents.executeJavaScript("Boolean(document.querySelector('[data-exchange]'))"), "the opened window's turn")
    readings.openedWindow = { ...(await appFootprint()), sharesRenderer: opened.webContents.getOSProcessId() === first.page.getOSProcessId() }
    opened.destroy()
    await first.close()
    const cost = (from, to) => Object.fromEntries(["gpuMB", "rendererMB", "renderers", "totalMB"].map((key) => [key, round(to[key] - from[key])]))
    return { agentViewCost: cost(readings.alone, readings.agentView), secondWindowCost: cost(readings.secondWindowClosed, readings.secondWindow), openedWindowCost: cost(readings.secondWindowClosed, readings.openedWindow), app: app.getVersion(), ...readings }
  },

  /** Idle with a 300-turn transcript open, which windows its rows (`conversation-timeline.tsx`). */
  async idleLong() {
    return idleOf(await openLong())
  },
}

/**
 * The GPU process's physical footprint (`footprint`, what Activity Monitor's Memory column shows), in MB, with the
 * IOSurface and graphics share of it and its largest categories, where the Mac's tool is there.
 */
async function gpuFootprint() {
  const { app } = await import("electron")
  const pid = app.getAppMetrics().find((each) => each.type === "GPU")?.pid
  if (!pid || process.platform !== "darwin") return null
  const { execFile } = await import("node:child_process")
  const once = () => new Promise((done) => execFile("footprint", ["-p", String(pid), "-f", "bytes"], (error, stdout) => done(error ? "" : stdout)))
  // The display's render passes come and go a frame at a time, by tens of MB: the median of five readings a second apart.
  const outs = []
  for (let each = 0; each < 5; each += 1) {
    if (each) await wait(1_000)
    outs.push(await once())
  }
  const totalOf = (text) => Number(/Footprint:\s+(\d+) B/.exec(text)?.[1] ?? NaN)
  const out = outs.sort((a, b) => totalOf(a) - totalOf(b))[2]
  if (process.env.MAKO_DESK_AUDIT_TRACES) {
    const verbose = await new Promise((done) => execFile("footprint", ["-p", String(pid), "-v", "-f", "bytes"], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => done(error ? "" : stdout)))
    await (await import("node:fs/promises")).writeFile(join(process.env.MAKO_DESK_AUDIT_TRACES, `footprint-${Date.now()}.txt`), verbose)
  }
  const total = /Footprint:\s+(\d+) B/.exec(out)
  if (!total) return null
  const MB = 1024 * 1024
  const category = (pattern) => {
    let bytes = 0
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+) B\s+\d+ B\s+\d+ B\s+\d+\s+(.+)$/.exec(line)
      if (match && pattern.test(match[2])) bytes += Number(match[1])
    }
    return round(bytes / MB)
  }
  const categories = out.split("\n").map((line) => /^\s*(\d+) B\s+\d+ B\s+\d+ B\s+\d+\s+(.+)$/.exec(line)).filter(Boolean)
  const largest = Object.fromEntries(categories.sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 6).map((match) => [match[2].trim(), round(Number(match[1]) / MB)]))
  return { gpuFootprintMB: round(Number(total[1]) / MB), gpuIOSurfaceMB: category(/IOSurface/), gpuGraphicsMB: category(/IOAccelerator|IOKit/), gpuLargestMB: largest }
}

/** Polls `check` until it's true. */
async function waitFor(check, what, ms = 60_000) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await wait(50)
  }
}

/**
 * Every process's physical footprint in MB, four seconds after a change: the GPU process (the median of five, as in
 * `gpuFootprint`), the renderers together and how many, and the total with the browser process and the rest.
 */
async function appFootprint() {
  const { app } = await import("electron")
  if (process.platform !== "darwin") return {}
  await wait(4_000)
  const { execFile } = await import("node:child_process")
  const of = (pid) => new Promise((done) => execFile("footprint", ["-p", String(pid), "-f", "bytes"], (error, stdout) => done(error ? 0 : Number(/Footprint:\s+(\d+) B/.exec(stdout)?.[1] ?? 0) / (1024 * 1024))))
  const metrics = app.getAppMetrics()
  const renderers = metrics.filter((each) => each.type === "Tab")
  let rendererMB = 0
  for (const each of renderers) rendererMB += await of(each.pid)
  let otherMB = 0
  for (const each of metrics.filter((one) => one.type !== "Tab" && one.type !== "GPU")) otherMB += await of(each.pid)
  const gpuMB = (await gpuFootprint())?.gpuFootprintMB ?? 0
  return { gpuMB: round(gpuMB), rendererMB: round(rendererMB), renderers: renderers.length, totalMB: round(gpuMB + rendererMB + otherMB) }
}

/**
 * Why the GPU process holds what it does for `desk`, settled four seconds: its footprint, the page's layers and the
 * reasons for them, Chromium's own memory dump, and what the page paints while it sits there.
 */
async function layerReading(desk) {
  await wait(4_000)
  return { ...(await gpuFootprint()), ...(await layerTree(desk)), memory: await memoryDump(desk), paints: await paintsOver(desk) }
}

/**
 * Chromium's own account of its memory (the `memory-infra` tracing dump, what `chrome://tracing` shows), from one
 * detailed dump: the GPU process's shared images (tiles, the window's buffers, render passes) and, of them, the display
 * compositor's by what each is (`VizBufferQueue` is the window's swap chain, `RenderPass*` an element drawn to a
 * surface of its own: an opacity, mask or filter over composited children); and the renderer's tiles, those in use by
 * the layer they're for and those freed but held in its pool.
 */
async function memoryDump(desk) {
  const { contentTracing, app } = await import("electron")
  await contentTracing.startRecording({
    included_categories: ["disabled-by-default-memory-infra"],
    excluded_categories: ["*"],
    memory_dump_config: { triggers: [{ mode: "detailed", periodic_interval_ms: 1_500 }] },
  })
  await wait(2_500)
  const file = await contentTracing.stopRecording(join(settings.root, `memory-${Date.now()}.json`))
  const { readFile, rm } = await import("node:fs/promises")
  const trace = JSON.parse(await readFile(file, "utf8"))
  await rm(file, { force: true })
  const events = Array.isArray(trace) ? trace : trace.traceEvents
  const MB = 1024 * 1024
  const last = (pid) => events.filter((event) => event.ph === "v" && event.pid === pid && event.args?.dumps?.allocators).at(-1)?.args.dumps.allocators
  const size = (value, key = "size") => parseInt(value?.attrs?.[key]?.value ?? "0", 16) / MB
  const top = (table, n) => Object.fromEntries(Object.entries(table).sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, value]) => [key, round(value)]))
  const gpu = last(app.getAppMetrics().find((each) => each.type === "GPU")?.pid)
  const display = {}
  for (const [name, value] of Object.entries(gpu ?? {})) {
    if (!/^gpu\/shared_images\/client_0x0\/mailbox_[^/]+\/element_0$/.test(name)) continue
    const key = `${value.attrs?.["debug label"]?.value ?? "?"} ${value.attrs?.dimensions?.value ?? ""}`
    display[key] = (display[key] ?? 0) + size(value)
  }
  const renderer = last(desk.page.getOSProcessId())
  let tiles = 0
  let free = 0
  const layers = {}
  for (const [name, value] of Object.entries(renderer ?? {})) {
    const match = /^cc\/tile_memory\/provider_\d+\/(?:(.+?)\/)?resource_\d+$/.exec(name)
    if (!match) continue
    tiles += size(value)
    free += size(value, "free_size")
    if (match[1] && !size(value, "free_size")) {
      const layer = match[1].replace(/ class='([^' ]+)[^']*'/, " .$1")
      layers[layer] = (layers[layer] ?? 0) + size(value)
    }
  }
  // The GPU process's own allocators by their first two path segments (Skia's caches, Dawn's, the shared images), to
  // see where what the OS counts for it and the shared images don't name lives.
  const allocators = {}
  for (const [name, value] of Object.entries(gpu ?? {})) {
    if (name.split("/").length !== 2) continue
    allocators[name] = size(value)
  }
  return {
    gpuSharedImagesMB: round(size(gpu?.["gpu/shared_images"])),
    gpuAllocatorsMB: top(allocators, 10),
    displayMB: top(display, 8),
    rendererTilesMB: round(tiles),
    rendererTilesFreeMB: round(free),
    tilesByLayerMB: top(layers, 8),
  }
}

/**
 * What the page paints over `ms` while it sits there: Chromium's Paint events (`devtools.timeline`) by the element each
 * is for, per second, with the area of the last. A mark that moves on the compositor paints nothing; one that paints
 * each step re-rasters the tiles of the layer under it.
 */
async function paintsOver(desk, ms = 3_000) {
  const { contentTracing } = await import("electron")
  await contentTracing.startRecording({ included_categories: ["devtools.timeline", "disabled-by-default-devtools.timeline.invalidationTracking"], excluded_categories: ["*"] })
  await wait(ms)
  const file = await contentTracing.stopRecording(join(settings.root, `paints-${Date.now()}.json`))
  const { readFile, rm } = await import("node:fs/promises")
  const trace = JSON.parse(await readFile(file, "utf8"))
  await rm(file, { force: true })
  const all = Array.isArray(trace) ? trace : trace.traceEvents
  const events = all.filter((event) => event.name === "Paint" && event.args?.data)
  // What asked for each paint: the element invalidated and why, by name.
  const invalidated = {}
  for (const event of all) {
    if (event.name !== "PaintInvalidationTracking" || !event.args?.data) continue
    const { nodeName, reason } = event.args.data
    const key = `${String(nodeName ?? "?").slice(0, 90)} (${reason})`
    invalidated[key] = (invalidated[key] ?? 0) + 1
  }
  const byNode = new Map()
  for (const event of events) {
    const { nodeId, clip } = event.args.data
    const entry = byNode.get(nodeId) ?? { count: 0, area: 0 }
    entry.count += 1
    if (clip?.length === 8) entry.area = Math.round(Math.abs((clip[2] - clip[0]) * (clip[5] - clip[1])))
    byNode.set(nodeId, entry)
  }
  const top = [...byNode].sort((a, b) => b[1].count - a[1].count).slice(0, 10)
  const named = {}
  for (const [nodeId, entry] of top) {
    const { node } = await desk.send("DOM.describeNode", { backendNodeId: nodeId }).catch(() => ({ node: null }))
    const attributes = node ? Object.fromEntries((node.attributes ?? []).reduce((pairs, value, index, all) => (index % 2 ? pairs : [...pairs, [value, all[index + 1]]]), [])) : {}
    const name = node ? `${node.localName || node.nodeName}${attributes.class ? `.${attributes.class.trim().split(/\s+/).slice(0, 3).join(".")}` : ""}` : `node ${nodeId}`
    named[name] ??= { perS: 0, px: 0 }
    named[name].perS = round(named[name].perS + (entry.count * 1000) / ms)
    named[name].px = Math.max(named[name].px, entry.area)
  }
  const invalidations = Object.fromEntries(Object.entries(invalidated).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([key, count]) => [key, round((count * 1000) / ms)]))
  return { paintsPerS: round((events.length * 1000) / ms), top: named, invalidationsPerS: invalidations }
}

/**
 * The page's composited layers, from Chromium's own layer tree (`LayerTree`, what DevTools' Layers panel reads): how
 * many, how many paint content of their own, the backing they ask for (width × height × 4 bytes, in device pixels as
 * Chromium sizes them: an upper bound on their tiles), by the reason each was promoted, and the largest, each with the
 * element it's for.
 */
async function layerTree(desk, top = 12) {
  const layers = await new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error("No layer tree in 10 s")), 10_000)
    const listen = (_event, method, params) => {
      if (method !== "LayerTree.layerTreeDidChange" || !params.layers?.length) return
      clearTimeout(timer)
      desk.page.debugger.off("message", listen)
      done(params.layers)
    }
    desk.page.debugger.on("message", listen)
    // The tree comes with the next frame the compositor draws, and a settled desk may draw none: a pixel that comes
    // and goes asks for one.
    void desk.send("LayerTree.enable").then(() => desk.evaluate("(() => { const dot = Object.assign(document.createElement('div'), { style: 'position:fixed;left:0;top:0;width:1px;height:1px' }); document.body.append(dot); requestAnimationFrame(() => requestAnimationFrame(() => dot.remove())); return true })()"))
  })
  const MB = 1024 * 1024
  const bytes = (layer) => layer.width * layer.height * 4
  await desk.send("DOM.enable").catch(() => undefined)
  await desk.send("DOM.getDocument", { depth: 0 }).catch(() => undefined)
  const drawing = layers.filter((layer) => layer.drawsContent && !layer.invisible)
  const reasonsOf = new Map()
  for (const layer of layers) {
    const reasons = await desk.send("LayerTree.compositingReasons", { layerId: layer.layerId }).catch(() => ({ compositingReasonIds: [] }))
    reasonsOf.set(layer.layerId, reasons.compositingReasonIds ?? [])
  }
  const byReason = {}
  for (const layer of drawing) {
    const reason = reasonsOf.get(layer.layerId).join("+") || "(none)"
    byReason[reason] ??= { layers: 0, MB: 0 }
    byReason[reason].layers += 1
    byReason[reason].MB = round(byReason[reason].MB + bytes(layer) / MB)
  }
  const largest = [...drawing].sort((a, b) => bytes(b) - bytes(a)).slice(0, top)
  const animated = layers.filter((layer) => reasonsOf.get(layer.layerId).some((reason) => /Animation|WillChange|Transform/.test(reason)))
  const described = []
  for (const layer of [...largest, ...animated.filter((layer) => !largest.includes(layer)).slice(0, top)]) {
    let node = ""
    if (layer.backendNodeId) {
      const { node: found } = await desk.send("DOM.describeNode", { backendNodeId: layer.backendNodeId }).catch(() => ({ node: null }))
      if (found) {
        const attributes = Object.fromEntries((found.attributes ?? []).reduce((pairs, value, index, all) => (index % 2 ? pairs : [...pairs, [value, all[index + 1]]]), []))
        node = [found.localName || found.nodeName, attributes.class ? `.${attributes.class.trim().split(/\s+/).slice(0, 3).join(".")}` : "", attributes["data-slot"] ? `[${attributes["data-slot"]}]` : ""].join("")
      }
    }
    described.push({ node, size: `${Math.round(layer.width)}x${Math.round(layer.height)}`, MB: round(bytes(layer) / MB), draws: layer.drawsContent, reasons: reasonsOf.get(layer.layerId) })
  }
  await desk.send("LayerTree.disable")
  return { layers: layers.length, drawing: drawing.length, drawingMB: round(drawing.reduce((total, layer) => total + bytes(layer), 0) / MB), byReason, largest: described }
}

/** Ten seconds of `desk` settled and shown, then ten hidden. */
async function idleOf(desk) {
  await wait(4_000)
  const window = async (label, hidden) => {
    if (hidden !== undefined) await desk.evaluate(`window.__perf.hidden(${hidden}), true`)
    await wait(1_000)
    await desk.evaluate(`window.__perf.stacks = ${settings.dev}, window.__perf.reset(), true`)
    const before = await desk.metrics()
    await wait(10_000)
    const after = await desk.metrics()
    const read = await desk.evaluate("(() => { const s = window.__perf.snapshot(); s.animations = document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a.animationName || a.constructor.name) + ' ' + (a.effect?.target?.className?.toString?.().slice(0, 60) ?? '')); return s })()")
    const reading = {
      [`${label}TaskMsPerS`]: round(((after.TaskDuration - before.TaskDuration) * 1000) / 10),
      [`${label}ScriptMsPerS`]: round(((after.ScriptDuration - before.ScriptDuration) * 1000) / 10),
      [`${label}StyleCount`]: after.RecalcStyleCount - before.RecalcStyleCount,
      [`${label}LayoutCount`]: after.LayoutCount - before.LayoutCount,
      [`${label}Commits`]: read.commits,
      // Every timer, frame and observer callback that ran, and every commit: what woke the page at all.
      [`${label}Wakes`]: read.commits + sum(Object.values(read.fired)),
      [`${label}Fired`]: read.fired,
      [`${label}Animations`]: read.animations,
    }
    if (settings.dev) reading[`${label}Sources`] = read.sources
    return reading
  }
  const shown = await window("shown")
  const hidden = await window("hidden", true)
  desk.close()
  return { ...shown, ...hidden }
}

Object.assign(PHASES, {
  async memory() {
    // Its Apex is live, so each round's answer streams into a conversation the rounds open and close.
    const desk = await openLong(20)
    await wait(2_000)
    await desk.send("HeapProfiler.enable")
    const names = await desk.evaluate(`[...document.querySelectorAll('${ROWS}')].map((row) => row.innerText.split('\\n')[0]).filter(Boolean)`)
    const reading = async (round) => {
      await desk.send("HeapProfiler.collectGarbage")
      await wait(200)
      await desk.send("HeapProfiler.collectGarbage")
      const heap = await desk.send("Runtime.getHeapUsage")
      const counters = await desk.send("Memory.getDOMCounters").catch(() => ({}))
      // Asked once, at the end: the nodes it hands DevTools stay held by it, and asked each round it kept every round's
      // just-closed transcript, which read as a leak of 169 nodes and 23 listeners a round.
      let detached = null
      if (round === ROUNDS) try {
        detached = (await desk.send("DOM.getDetachedDomNodes")).detachedNodes.reduce((total, each) => total + 1 + (each.retainedNodeIds?.length ?? 0), 0)
      } catch {}
      const live = await desk.evaluate("({ urls: window.__perf.urls.size, made: window.__perf.urlsMade, nodes: document.getElementsByTagName('*').length })")
      return { round, heapMB: round2(heap.usedSize / 1048576), nodes: live.nodes, allNodes: counters.nodes ?? null, listeners: counters.jsEventListeners ?? null, documents: counters.documents ?? null, detached, objectURLs: live.urls, objectURLsMade: live.made }
    }
    const round2 = (value) => Math.round(value * 100) / 100
    const ROUNDS = 5
    const rounds = [await reading(0)]
    for (let each = 1; each <= ROUNDS; each += 1) {
      for (const name of names) {
        await desk.evaluate(`(() => { const row = [...document.querySelectorAll('${ROWS}')].find((row) => row.innerText.split('\\n')[0] === ${JSON.stringify(name)}); row?.click(); return true })()`)
        await wait(250)
      }
      // A streamed answer into whatever is open, as a session of work would add.
      const streamed = await desk.evaluate(`(async () => {
        const { acpStore, applyLiveBatch } = await window.__deskPerf()
        const state = acpStore.get()
        // The mock's live conversation, open or not: the rail's last row may be a Thread read from disk.
        const conversation = Object.values(state.conversations).find((each) => each.kind === 'live')
        if (!conversation) return false
        const id = conversation.session.id
        const revision = () => acpStore.get().conversations[id].revision ?? 0
        applyLiveBatch({ id, revision: revision() + 1, updates: [], session: { ...conversation.session, status: 'running' } })
        for (let batch = 0; batch < 60; batch += 1) {
          await new Promise((done) => requestAnimationFrame(done))
          applyLiveBatch({ id, revision: revision() + 1, updates: [{ kind: 'text', text: ' round ${each} words streamed in a batch' + (batch % 10 === 9 ? '\\n\\n' : '') }] })
        }
        applyLiveBatch({ id, revision: revision() + 1, updates: [], session: { ...conversation.session, status: 'ready' } })
        return true
      })()`)
      assert.ok(streamed, "the mock desk has a live conversation to stream into")
      await wait(500)
      rounds.push(await reading(each))
    }
    // What the detached nodes are, by their root's tag and class, for finding who keeps them.
    const detachedRoots = {}
    try {
      for (const { treeNode } of (await desk.send("DOM.getDetachedDomNodes")).detachedNodes) {
        const attributes = treeNode.attributes ?? []
        const at = attributes.indexOf("class")
        const marks = attributes.filter((_, index) => index % 2 === 0 && attributes[index].startsWith("data-")).join(",")
        const name = `${treeNode.nodeName.toLowerCase()}${at >= 0 ? `.${attributes[at + 1].split(" ").slice(0, 3).join(".")}` : ""}${marks ? ` [${marks}]` : ""}`
        detachedRoots[name] = (detachedRoots[name] ?? 0) + 1
      }
    } catch {}
    desk.close()
    const first = rounds[1]
    const last = rounds.at(-1)
    return { threads: names.length, rounds, heapGrowthMBPerRound: round2((last.heapMB - first.heapMB) / (rounds.length - 2)), nodeGrowthPerRound: round2((last.nodes - first.nodes) / (rounds.length - 2)), listenerGrowthPerRound: last.listeners === null ? null : round2((last.listeners - first.listeners) / (rounds.length - 2)), detachedRoots: top(detachedRoots, 15) }
  },
})
