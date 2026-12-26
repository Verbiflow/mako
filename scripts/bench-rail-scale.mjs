import "./lib/harness-launch-guard.mjs"
import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * What the desk's rail costs over a heavy person's Threads (`src/dev/rail-scale-check.tsx`, 5,400 by default): for each
 * grouping, the React commit time to mount it, to draw one Thread starting work and one finishing (the first changes
 * after a mount), and per change over a run of them as the rail settles (`steady…`), the rows drawn and the page's
 * elements. Each grouping is measured `--runs` times (5) and the median printed, as JSON. Each then fails unless the
 * rail, after a run of every kind of change, draws the same rows as the same world read afresh (`railScale.same`).
 *
 * The fixture is built as the desk ships, with production React (its profiling build, so `<Profiler>` still answers):
 * React's development build spends most of a commit logging each component's changed props to the performance
 * timeline, ten times what the rail itself costs, and timed that instead. `--dev` serves it from Vite's dev server.
 *
 * `--budget` fails when a median is over its budget (`RAIL_BUDGETS`): `npm run test:rail-scale-budget`.
 *
 * `--profile <dir>` also writes a CPU profile of each grouping's run of changes of one kind (`--kind`, grows by
 * default), `<dir>/<grouping>-<kind>.cpuprofile`, for DevTools or a script to say where the time goes.
 *
 *   node scripts/bench-rail-scale.mjs [--threads 5400] [--runs 5] [--groupings apexes,project,recent] [--dev] [--budget]
 *     [--profile <dir>] [--kind grows|busy|marks|live|search]
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void bench().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const root = await mkdtemp(join(tmpdir(), "mako-rail-scale-"))
  const server = await serveFixture(root, process.argv.includes("--dev"), process.argv.includes("--profile"))
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-rail-scale", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_SCALE_ROOT: root, MAKO_SCALE_URL: server.resolvedUrls.local[0], MAKO_SCALE_ARGS: JSON.stringify(process.argv.slice(2)) }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
}

/**
 * The fixture's page: built with production React into `root` and previewed, or from the dev server with `dev`.
 * Unminified for a profile, so its functions keep their names.
 */
async function serveFixture(root, dev, named) {
  const vite = await import("vite")
  const server = { host: "127.0.0.1", port: 0 }
  if (dev) {
    const running = await vite.createServer({ cacheDir: join(root, "cache"), logLevel: "error", server: { ...server, hmr: false, watch: null } })
    return running.listen()
  }
  const outDir = join(root, "fixture")
  await vite.build({
    logLevel: "error",
    mode: "production",
    cacheDir: join(root, "cache"),
    resolve: { alias: [{ find: /^react-dom\/client$/, replacement: "react-dom/profiling" }] },
    build: { outDir, emptyOutDir: true, minify: !named, copyPublicDir: false, rollupOptions: { input: resolve("scripts/rail-scale.html") } },
  })
  return vite.preview({ logLevel: "error", build: { outDir }, preview: { ...server, strictPort: false } })
}

async function bench() {
  const { app, BrowserWindow } = await import("electron")
  const args = JSON.parse(process.env.MAKO_SCALE_ARGS)
  const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
  const threads = Number(option("threads", "5400"))
  const runs = Number(option("runs", "5"))
  const groupings = option("groupings", "apexes,apex-fins,project,recent").split(",")
  app.setPath("userData", join(process.env.MAKO_SCALE_ROOT, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  await page.loadURL(new URL(`/scripts/rail-scale.html?threads=${threads}`, process.env.MAKO_SCALE_URL).toString())
  const end = Date.now() + 120_000
  while (!(await page.executeJavaScript("Boolean(window.railScale)"))) {
    if (Date.now() > end) throw new Error("The rail fixture didn't load")
    await new Promise((done) => setTimeout(done, 200))
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const results = []
  for (const grouping of groupings) {
    const samples = []
    // One run first to warm the code, never counted.
    await page.executeJavaScript(`railScale.measure(${JSON.stringify(grouping)})`)
    for (let run = 0; run < runs; run += 1) {
      const sample = await page.executeJavaScript(`railScale.measure(${JSON.stringify(grouping)})`)
      // Then the rail as it settles over a working day: many changes in a row, each waiting out its frames.
      const steady = await page.executeJavaScript(`railScale.burst(${JSON.stringify(grouping)}, 10)`)
      samples.push({
        ...sample,
        steadyMarkMs: steady.marks.commitMs / (steady.marks.changes * 2),
        steadyLiveMs: steady.live.commitMs / steady.live.changes,
        steadyGrowMs: steady.grows.commitMs / steady.grows.changes,
        steadyBusyGrowMs: steady.busy.commitMs / steady.busy.changes,
        steadyKeystrokeMs: steady.search.commitMs / steady.search.changes,
        steadyMarkWallMs: steady.marks.wallMs / (steady.marks.changes * 2),
        steadyLiveWallMs: steady.live.wallMs / steady.live.changes,
        steadyGrowWallMs: steady.grows.wallMs / steady.grows.changes,
        steadyBusyGrowWallMs: steady.busy.wallMs / steady.busy.changes,
        steadyKeystrokeWallMs: steady.search.wallMs / steady.search.changes,
      })
    }
    const pick = (key) => Math.round(median(samples.map((sample) => sample[key])) * 100) / 100
    // What the rail keeps from change to change must draw what it draws read afresh (`railScale.same`).
    const same = await page.executeJavaScript(`railScale.same(${JSON.stringify(grouping)})`)
    if (same.differs) throw new Error(`${grouping}: after its changes the rail draws row ${same.differs.at} as\n  ${same.differs.kept}\nand read afresh as\n  ${same.differs.afresh}`)
    if (option("profile")) await profile(page, grouping, option("kind", "grows"), option("profile"))
    results.push({ asked: grouping, grouping: samples[0].grouping, threads, mountCommitMs: pick("mountCommitMs"), mountWallMs: pick("mountWallMs"), startWorkMs: pick("startWorkMs"), finishWorkMs: pick("finishWorkMs"), liveStartMs: pick("liveStartMs"), liveFinishMs: pick("liveFinishMs"), rowGrowsMs: pick("rowGrowsMs"), rowGrowsWallMs: pick("rowGrowsWallMs"), keystrokeMs: pick("keystrokeMs"), steadyMarkMs: pick("steadyMarkMs"), steadyLiveMs: pick("steadyLiveMs"), steadyGrowMs: pick("steadyGrowMs"), steadyBusyGrowMs: pick("steadyBusyGrowMs"), steadyKeystrokeMs: pick("steadyKeystrokeMs"), steadyMarkWallMs: pick("steadyMarkWallMs"), steadyLiveWallMs: pick("steadyLiveWallMs"), steadyGrowWallMs: pick("steadyGrowWallMs"), steadyBusyGrowWallMs: pick("steadyBusyGrowWallMs"), steadyKeystrokeWallMs: pick("steadyKeystrokeWallMs"), rows: pick("rows"), domNodes: pick("domNodes") })
  }
  console.log(JSON.stringify(results, null, 2))
  if (!args.includes("--budget")) return
  if (threads !== BUDGET_THREADS) throw new Error(`The rail's budgets are for ${BUDGET_THREADS} Threads`)
  const over = results.flatMap((result) => Object.entries(RAIL_BUDGETS).flatMap(([key, budget]) =>
    result[key] > budget ? [`${result.grouping}: ${key} ${result[key]} ms, over its ${budget} ms`] : []))
  if (over.length) throw new Error(`The rail is over budget:\n${over.join("\n")}`)
  console.log(`Every grouping within the rail's budgets at ${threads} Threads`)
}

/**
 * A CPU profile of 40 changes of `kind` on the rail mounted in `grouping`, sampled every 100 µs, written to `dir`: a
 * run of them first, unprofiled, so what the first of each does once (a row climbing on its first write) isn't in it.
 */
async function profile(page, grouping, kind, dir) {
  const { mkdir } = await import("node:fs/promises")
  await page.executeJavaScript(`railScale.burst(${JSON.stringify(grouping)}, 40, ${JSON.stringify(kind)})`)
  page.debugger.attach("1.3")
  await page.debugger.sendCommand("Profiler.enable")
  await page.debugger.sendCommand("Profiler.setSamplingInterval", { interval: 100 })
  await page.debugger.sendCommand("Profiler.start")
  await page.executeJavaScript(`railScale.burst(${JSON.stringify(grouping)}, 40, ${JSON.stringify(kind)}, true)`)
  const { profile: taken } = await page.debugger.sendCommand("Profiler.stop")
  page.debugger.detach()
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${grouping}-${kind}.cpuprofile`), JSON.stringify(taken))
}

/**
 * What the rail may cost at 5,400 Threads (`--budget`), the median of its runs in any grouping, in React commit ms.
 * Each is about 1.3 to 1.5 times its slowest grouping on a busy Mac (2026-12-23, load 20 to 45), so a run on a loaded
 * machine passes and a change that makes a mark or a row's growth pass over every Thread again, or rebuilds the rows,
 * does not. A row's growth, resting or at work, is held closer, at 1.2 times: the rail before it kept each row's
 * reads (1.5 times its cost now) is over it.
 */
const BUDGET_THREADS = 5400
const RAIL_BUDGETS = {
  mountCommitMs: 18,
  startWorkMs: 3,
  finishWorkMs: 2.5,
  liveStartMs: 3,
  liveFinishMs: 2.5,
  keystrokeMs: 13,
  steadyMarkMs: 1.8,
  steadyLiveMs: 2.4,
  steadyGrowMs: 2.3,
  steadyBusyGrowMs: 2.3,
  steadyKeystrokeMs: 2.6,
}
