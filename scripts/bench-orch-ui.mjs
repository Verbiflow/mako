import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, navigate, withMotion } from "./lib/test-window.mjs"

// What an Apex's Fins cost the desk on the mock bridge (`?mock&app=apex&apexes=none`): the strip, badge and panel under
// churn, a rail of 50 Apexes, and a Fin's ask from its batch to its card. Pass a dev server's URL to use it
// (`node scripts/bench-orch-ui.mjs http://127.0.0.1:20026/`); with none it serves its own. `MAKO_ORCH_UI_BENCH_OUT`
// writes the numbers to a file as well.
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-orch-ui-bench-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-orch-ui-bench", main: fileURLToPath(import.meta.url) }))
  const given = process.argv.slice(2).find((arg) => /^https?:/.test(arg))
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_ORCH_UI_ROOT: root, MAKO_ORCH_UI_URL: given ?? server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_ORCH_UI_ROOT
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  // Each measurement has a window of its own; between them none is open, which isn't the end.
  app.on("window-all-closed", () => undefined)
  const numbers = await bench(BrowserWindow, process.env.MAKO_ORCH_UI_URL, root)
  console.log(`BENCH ${JSON.stringify(numbers)}`)
  if (process.env.MAKO_ORCH_UI_BENCH_OUT) await writeFile(process.env.MAKO_ORCH_UI_BENCH_OUT, `${JSON.stringify(numbers, null, 2)}\n`)
  app.exit(0)
}

/**
 * Counts each commit's renders by area (the rail, the strip, the Agents panel) and by component, the way React
 * DevTools does: a fiber rendered in a commit if it did work (`PerformedWork`) and began anew (`actualStartTime`, which a
 * subtree React skipped keeps). Installed before React loads, in the counting window only: the walk costs frames.
 */
const COMMIT_COUNTER = `
const PERFORMED = 1
const AREAS = { rail: "AgentThreads", strip: "StageStrip", panel: "AgentsPanel" }
const began = new WeakMap()
let tally = { commits: 0, areas: {}, components: {}, renderMs: 0, longestCommitMs: 0 }
const nameOf = (type) => (typeof type === "function" ? type.displayName || type.name : type && typeof type === "object" ? type.displayName || nameOf(type.type) || nameOf(type.render) : undefined)
function walk(fiber, area, touched) {
  for (; fiber; fiber = fiber.sibling) {
    const name = nameOf(fiber.type)
    const root = name && Object.keys(AREAS).find((key) => AREAS[key] === name)
    const here = root || area
    // An area's root sums the time its subtree took in this commit, whenever React went through it.
    if (root && began.get(fiber) !== fiber.actualStartTime) touched[root + "Ms"] = (touched[root + "Ms"] ?? 0) + (fiber.actualDuration ?? 0)
    if (typeof fiber.type !== "string" && fiber.flags & PERFORMED && began.get(fiber) !== fiber.actualStartTime) {
      if (here) touched[here] = (touched[here] ?? 0) + 1
      if (name) tally.components[name] = (tally.components[name] ?? 0) + 1
    }
    began.set(fiber, fiber.actualStartTime)
    walk(fiber.child, here, touched)
  }
}
window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  onCommitFiberRoot(_, root) {
    tally.commits++
    tally.renderMs += root.current.actualDuration ?? 0
    tally.longestCommitMs = Math.max(tally.longestCommitMs, root.current.actualDuration ?? 0)
    const touched = {}
    walk(root.current, undefined, touched)
    for (const area of Object.keys(AREAS)) {
      if (!touched[area] && !touched[area + "Ms"]) continue
      const held = (tally.areas[area] ??= { commits: 0, renders: 0, ms: 0 })
      if (touched[area]) held.commits++
      held.renders += touched[area] ?? 0
      held.ms += touched[area + "Ms"] ?? 0
    }
  },
  onCommitFiberUnmount() {},
  onPostCommitFiberRoot() {},
  checkDCE() {},
}
window.__benchTally = () => JSON.parse(JSON.stringify(tally))
window.__benchReset = () => (tally = { commits: 0, areas: {}, components: {}, renderMs: 0, longestCommitMs: 0 })
`

/** Every frame's gap while it runs, and the longest animation frame Chromium saw. */
const FRAME_WATCH = `(() => {
  const watch = { gaps: [], longest: 0 }
  let last = performance.now()
  let on = true
  const frame = (now) => { watch.gaps.push(now - last); last = now; if (on) requestAnimationFrame(frame) }
  requestAnimationFrame(frame)
  const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) watch.longest = Math.max(watch.longest, entry.duration) })
  observer.observe({ type: "long-animation-frame" })
  window.__frames = () => { on = false; observer.disconnect(); return watch }
  return true
})()`

/** One Fin waiting on its Apex, made the person's with a new ask each time, until its card is there; then back, until it's gone. */
const FIN_ASK_DRAWN = `(async () => {
  const base = window.apexScene.children()
  const index = base.findIndex((agent) => agent.child?.state.kind === "blocked" && agent.child.state.on === "lead")
  const fin = base[index].child
  const there = (present) => new Promise((done) => {
    const check = () => (Boolean(document.querySelector('[data-fin-asks] [data-fin="' + fin.thread + '"]')) === present ? done() : requestAnimationFrame(check))
    check()
  })
  const drawn = []
  const cleared = []
  for (let i = 0; i < 30; i += 1) {
    const asking = { ...base[index], child: { ...fin, state: { ...fin.state, on: "person", ask: { kind: "report", id: "bench-" + i, options: [{ label: "Drop it" }, { label: "Retry once" }], recommended: 1 } } } }
    let began = performance.now()
    window.apexScene.setChildren(base.map((each, at) => (at === index ? asking : each)))
    await there(true)
    drawn.push(performance.now() - began)
    began = performance.now()
    window.apexScene.setChildren(base)
    await there(false)
    cleared.push(performance.now() - began)
  }
  return { drawn, cleared }
})()`

function spread(values) {
  const sorted = values.toSorted((left, right) => left - right)
  const round = (value) => Math.round(value * 10) / 10
  return { p50: round(sorted[Math.floor(sorted.length * 0.5)]), p95: round(sorted[Math.floor(sorted.length * 0.95)]), max: round(sorted.at(-1)) }
}

function frameNumbers({ gaps, longest }) {
  const sorted = gaps.toSorted((left, right) => left - right)
  const round = (value) => Math.round(value * 10) / 10
  return { frames: gaps.length, longestFrameMs: round(sorted.at(-1) ?? 0), p95FrameMs: round(sorted[Math.floor(sorted.length * 0.95)] ?? 0), over33ms: gaps.filter((gap) => gap > 33.4).length, longestAnimationFrameMs: round(longest) }
}

/**
 * The numbers the brief asks for, on the mock: twenty Fins each changing once a second under the Apex's strip,
 * the rail's badge and the Agents panel (commits a second by area, renders a second by component, the longest
 * frame); and a rail of fifty Apexes of twenty Fins each (its first render, and frames scrolling it).
 */
async function bench(BrowserWindow, base, root) {
  const preload = join(root, "commit-counter.cjs")
  await writeFile(preload, COMMIT_COUNTER)
  const open = async (query, counting) => {
    const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false, ...(counting && { preload, contextIsolation: false, sandbox: false }) } })
    atSize(window, 1440, 900)
    // A cold dev server reloads the page once its dependencies are bundled, aborting this load; the wait below holds.
    await navigate(window, `${base}?mock&app=apex&apexes=none${query}`).catch((error) => {
      if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
    })
    const evaluate = (code) => window.webContents.executeJavaScript(code)
    const until = async (code, what) => {
      const deadline = Date.now() + 30_000
      while (!(await evaluate(code))) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
        await new Promise((done) => setTimeout(done, 25))
      }
    }
    return { window, evaluate, until }
  }
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  const SECONDS = 10

  // The Apex open, its Agents panel showing, twenty Fins churning: one moves every 50 ms, so each once a second.
  const churned = async (counting) => {
    const { window, evaluate, until } = await open("", counting)
    await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the Apex's row")
    await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
    await until("Boolean(document.querySelector('[data-composer]'))", "the Apex's composer")
    await evaluate("(document.querySelector('[data-side-rail] [data-surface-id=agents]') ?? [...document.querySelectorAll('button')].find((node) => node.innerText.trim() === 'Agents'))?.click(); true")
    await evaluate("window.__stopChurn = window.apexScene.churn(20, 50); true")
    await wait(2000)
    if (counting) await evaluate("window.__benchReset(); true")
    else await evaluate(FRAME_WATCH)
    await wait(SECONDS * 1000)
    const result = await evaluate(counting ? "window.__benchTally()" : "window.__frames()")
    await evaluate("window.__stopChurn(); true")
    window.destroy()
    return result
  }
  const say = (what) => console.error(`bench: ${what}`)
  say("churn, counting")
  const tally = await churned(true)
  const perSecond = (value) => Math.round((value / SECONDS) * 10) / 10
  const churn = {
    commitsPerSecond: perSecond(tally.commits),
    areas: Object.fromEntries(Object.entries(tally.areas).map(([area, { commits, renders, ms }]) => [area, { commitsPerSecond: perSecond(commits), rendersPerSecond: perSecond(renders), renderMsPerSecond: perSecond(ms) }])),
    // The Fins' own components, then the most rendered of any: where a regression shows first.
    componentRendersPerSecond: Object.fromEntries(["ChildTab", "ApexShiverLine", "ChildRow", "AgentRow"].map((name) => [name, perSecond(tally.components[name] ?? 0)])),
    mostRenderedPerSecond: Object.fromEntries(Object.entries(tally.components).toSorted((left, right) => right[1] - left[1]).slice(0, 12).map(([name, count]) => [name, perSecond(count)])),
    reactRenderMsPerSecond: perSecond(tally.renderMs),
    longestCommitMs: Math.round(tally.longestCommitMs * 10) / 10,
    ...frameNumbers((say("churn, frames"), await churned(false))),
  }

  // Fifty Apexes of twenty: React's work drawing the rail the first time, then frames scrolling it top to bottom.
  const rail = async (counting) => {
    const { window, evaluate, until } = await open("&apexes=50", counting)
    await until("document.querySelectorAll('.thread-jump-scope [data-flip-key]').length > 10", "the rail's rows")
    await wait(1500)
    const boot = counting ? await evaluate("window.__benchTally()") : undefined
    await evaluate("import('/src/state/prefs.ts').then(({setPref}) => setPref('railGrouping', 'recent'))")
    await wait(500)
    const rows = await evaluate("document.querySelectorAll('.thread-jump-scope [data-flip-key]').length")
    await evaluate(FRAME_WATCH)
    const scrolled = await evaluate(`new Promise((done) => {
      let node = document.querySelector('.thread-jump-scope [data-flip-key]')
      while (node && !(node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement
      if (!node) return done(0)
      const end = node.scrollHeight - node.clientHeight
      let at = -1
      const step = () => {
        node.scrollTop = Math.min(end, node.scrollTop + 24)
        if (node.scrollTop > at && node.scrollTop < end - 1) {
          at = node.scrollTop
          requestAnimationFrame(step)
        } else done(node.scrollTop)
      }
      requestAnimationFrame(step)
    })`)
    const frames = await evaluate("window.__frames()")
    window.destroy()
    return { boot, rows, scrolled, frames }
  }
  say("rail, counting")
  const counted = await rail(true)
  say("rail, frames")
  const watched = await rail(false)

  // A Fin's ask that's the person's arriving in the Apex's batch, to its card over the composer drawn; then answered
  // elsewhere, to the card gone. Thirty times, on the Apex at rest.
  say("a Fin's ask, drawn")
  const asked = await (async () => {
    const { window, evaluate, until } = await open("", false)
    await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the Apex's row")
    await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
    await until("Boolean(document.querySelector('[data-fin-asks]'))", "the Fins' asks over the Apex's composer")
    const timed = await evaluate(FIN_ASK_DRAWN)
    window.destroy()
    return timed
  })()
  return {
    finAsk: { samples: asked.drawn.length, drawnMs: spread(asked.drawn), clearedMs: spread(asked.cleared) },
    churn,
    rail: {
      bootCommits: counted.boot.commits,
      bootReactRenderMs: Math.round(counted.boot.renderMs),
      bootLongestCommitMs: Math.round(counted.boot.longestCommitMs * 10) / 10,
      bootRailRenders: counted.boot.areas.rail?.renders ?? 0,
      rows: watched.rows,
      scrolledPx: watched.scrolled,
      ...frameNumbers(watched.frames),
    },
  }
}
