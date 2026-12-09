import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { frames, navigate, press } from "./lib/test-window.mjs"

/**
 * A page an agent wrote, drawn inline in a turn, settles at one height and stays there (`page-frame.ts`). Each page
 * of `src/dev/page-fit-fixtures.ts` is drawn in the real transcript, its frame's height read every frame and as the
 * watch ends, and every report it posts kept, for 180 frames inline, with the transcript's scrollbars drawn as a Mac
 * set to always show them draws them, and shown whole. A page whose layout follows its viewport (`100vh`, a canvas sized to the window or its
 * width, a panel of `calc(100vh - …)`) settles within two reports of its first and never moves again; a page of
 * content is fitted to exactly its content, and one that grows follows it. Each run's frame heights over time are
 * written as `<page>-<mode>.json` into the printed directory.
 *
 *   node scripts/test-page-fit-ui.mjs [--record-only] [--pages a,b]
 *   MAKO_UI_SMOKE=1 node scripts/test-page-fit-ui.mjs       two pages, inline, as CI's smoke set runs it
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
  const root = testScratch("mako-page-fit-ui-", { given: process.env.MAKO_PAGE_FIT_EVIDENCE })
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-page-fit-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0], MAKO_PAGE_FIT_RECORD_ONLY: args.includes("--record-only") ? "1" : "", MAKO_PAGE_FIT_PAGES: option("--pages") ?? "" }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The page fit UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
  console.log(`UI evidence: ${root}`)
}

/**
 * How long a page is watched after its first report, in its frames: past any loading it does, and long enough to see a
 * loop (180 frames, 3 s at 60 Hz). Counted in frames rather than waited out as a time, since a page that loops between
 * its height and its frame does so frame by frame, and on a slowed machine (`MAKO_UI_CPU_THROTTLE`) 3 s would hold fewer.
 */
const WATCH_FRAMES = 180
/**
 * `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): one page that fills its viewport
 * and one of content, each inline with overlay scrollbars, settles at one height.
 */
const SMOKE_PAGES = ["scene-vh", "notes"]
/** The tallest a page draws in the conversation before "Show all" (`PAGE_CAP` in inline-page.tsx). */
const CAP = 560
const MIN = 120

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  const recordOnly = process.env.MAKO_PAGE_FIT_RECORD_ONLY === "1"
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1100, height: 900, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The page fit UI check", ms: 300_000 })
  page.on("console-message", (event) => {
    if (event.level === "error") console.error(`page: ${event.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  /**
   * The page watched for `WATCH_FRAMES` of its frames, each one's height recorded by the fixture page, or for 6 s where
   * frames come slower than that: a hidden window on a Linux runner drew about one a second (2026-12-09), where 180
   * would take three minutes a watch. The frame is read once more as each watch ends (`take`).
   */
  const watch = () => Promise.race([frames(page, WATCH_FRAMES), new Promise((done) => setTimeout(done, 6_000))])
  // The page's viewport (the frame inside its hairline) every frame, and each report the page posts, as the fixture page
  // records them from its start (`page-fit-check.tsx`): a page can report before the window's load reaches the check.
  // The frame is read once more as the watch ends, so the height judged is the one it holds then: a hidden window's
  // frames came about once a second on a Linux runner, and the last one read showed 340 where the frame, sized to the
  // page's last report about a second before the watch ended, held 368 (growing-chart, 2026-12-09).
  const take = () => evaluate(`(() => { const trace = window.__pageFit; const frame = document.querySelector("[data-page-frame]"); const now = { t: Math.round(performance.now() - trace.start), height: frame ? frame.clientHeight : null }; if (trace.frames.at(-1)?.height !== now.height) trace.frames.push(now); const taken = { frames: trace.frames.slice(), reports: trace.reports.slice() }; trace.frames.length = 0; trace.reports.length = 0; trace.frames.push(now); return taken })()`)
  // What the page's own content comes to, read inside its frame.
  const inside = async (code) => {
    const frames = page.mainFrame.framesInSubtree.filter((frame) => frame !== page.mainFrame)
    assert.equal(frames.length, 1, "one page frame")
    return frames[0].executeJavaScript(code)
  }
  const { PAGE_FIT_FIXTURES } = await loadFixtures(base)
  const smoke = process.env.MAKO_UI_SMOKE === "1"
  const only = process.env.MAKO_PAGE_FIT_PAGES ? process.env.MAKO_PAGE_FIT_PAGES.split(",") : smoke ? SMOKE_PAGES : Object.keys(PAGE_FIT_FIXTURES)
  const summary = []
  const failures = []
  for (const name of only) {
    const fixture = PAGE_FIT_FIXTURES[name]
    for (const scrollbars of smoke ? ["overlay"] : ["overlay", "drawn"]) {
      guard.at(`${name} ${scrollbars}`)
      await navigate(page, `${base}/scripts/page-fit-browser.html?page=${name}${scrollbars === "drawn" ? "&scrollbars=drawn" : ""}`)
      await until(`window.__pageFit?.reports.length > 0`, `${name}: the first report`)
      await watch()
      const inline = await take()
      const runs = [{ mode: `inline-${scrollbars}`, ...inline }]
      const whole = !smoke && (await evaluate(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Show all")`))
      if (whole) {
        await press(page, "button", { text: /^Show all$/ })
        await watch()
        runs.push({ mode: `whole-${scrollbars}`, ...(await take()) })
      }
      const content = await inside(`Math.ceil(document.documentElement.getBoundingClientRect().height)`)
      for (const run of runs) {
        // From the first report on: before it the frame holds a placeholder, which no report chose.
        const from = run.reports[0]?.t ?? 0
        const heights = run.frames.filter((frame) => frame.height !== null && frame.t >= from).map((frame) => frame.height)
        if (!heights.length) heights.push(run.frames.at(-1).height)
        const final = heights.at(-1)
        // Each time the frame's height turned back on itself: a loop, however slow.
        let turns = 0
        for (let at = 2; at < heights.length; at++) if (Math.sign(heights[at] - heights[at - 1]) * Math.sign(heights[at - 1] - heights[at - 2]) < 0) turns++
        const lastMove = run.frames.at(-1).t
        const result = { page: name, mode: run.mode, fills: fixture.fills, reports: run.reports.length, changes: heights.length - 1, turns, final, content, lastMoveMs: lastMove, heights: heights.slice(0, 12).join(" ") + (heights.length > 12 ? ` … (${heights.length})` : "") }
        summary.push({ ...result, frames: run.frames, posted: run.reports })
        await writeFile(join(root, `${name}-${run.mode}.json`), JSON.stringify(run, null, 1))
        console.log(JSON.stringify(result))
        if (recordOnly) continue
        // Every page is drawn before any is judged, so one run shows them all.
        const expect = (ok, what) => ok || failures.push(`${name} ${run.mode}: ${what} (${result.heights}; reports ${JSON.stringify(run.reports)})`)
        expect(turns === 0, "its frame never turns back on itself")
        if (fixture.fills) {
          // A report that only says the page has now loaded doesn't count: its height is the one before.
          const heightReports = run.reports.filter((report, at) => report.fills || report.height !== run.reports[at - 1]?.height).length
          expect(heightReports <= 3, `settles within two reports of its first, not ${heightReports}`)
          expect(heights.length - 1 <= 3, "takes at most two heights after its first")
        } else if (run.mode.startsWith("inline")) expect(final === Math.max(MIN, Math.min(content, CAP)), `is fitted to its content's ${content}, not ${final}`)
        else expect(final === content, `shown whole is its content's ${content}, not ${final}`)
      }
    }
  }
  await writeFile(join(root, "summary.json"), JSON.stringify(summary, null, 1))
  assert.deepEqual(failures, [], "every page settles at one height")
  guard.done()
  app.exit(0)
}

/** The fixtures, from the dev server that serves the check's page. */
async function loadFixtures(base) {
  const source = await (await fetch(`${base}/src/dev/page-fit-fixtures.ts`)).text()
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`)
}
