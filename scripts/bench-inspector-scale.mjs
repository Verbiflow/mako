import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * What the inspector's Changes costs over a large change set (`src/dev/inspector-scale-check.tsx`, 13,000 changed files
 * by default): for each layout, the React commit time to mount it, to take a status push that changed nothing, one
 * that changed one file, one that added a file, and to fold and unfold a folder, and the page's elements. Each is
 * measured `--runs` times (5) and the median printed, as JSON.
 *
 * Built as the desk ships, with production React (its profiling build, so `<Profiler>` still answers); `--dev` serves
 * it from Vite's dev server instead, whose React spends most of a commit logging props.
 *
 * `--profile <prefix>` writes a CPU profile of each layout's runs to `<prefix>-<layout>-<view>.cpuprofile`.
 *
 * `--budget` fails when a median is over its budget (`INSPECTOR_BUDGETS`): `npm run test:inspector-scale-budget`.
 *
 *   node scripts/bench-inspector-scale.mjs [--files 13000] [--runs 5] [--layouts files:tree,files:folders,review:tree] [--dev] [--budget]
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void bench().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const root = await mkdtemp(join(tmpdir(), "mako-inspector-scale-"))
  const server = await serveFixture(root, process.argv.includes("--dev"))
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-inspector-scale", main: fileURLToPath(import.meta.url) }))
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
    // A profile names lines of the built page: it stays for reading them.
    if (process.argv.includes("--profile")) console.error(`The profiled build is in ${root}`)
    else await rm(root, { recursive: true, force: true })
  }
}

/** The fixture's page: built with production React into `root` and previewed, or from the dev server with `dev`. */
async function serveFixture(root, dev) {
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
    build: { outDir, emptyOutDir: true, minify: !process.argv.includes("--profile"), copyPublicDir: false, rollupOptions: { input: resolve("scripts/inspector-scale.html") } },
  })
  return vite.preview({ logLevel: "error", build: { outDir }, preview: { ...server, strictPort: false } })
}

async function bench() {
  const { app, BrowserWindow } = await import("electron")
  const args = JSON.parse(process.env.MAKO_SCALE_ARGS)
  const option = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback)
  const files = Number(option("files", "13000"))
  const runs = Number(option("runs", "5"))
  const layouts = option("layouts", "files:tree,files:folders,review:tree").split(",").map((each) => each.split(":"))
  app.setPath("userData", join(process.env.MAKO_SCALE_ROOT, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  await page.loadURL(new URL(`/scripts/inspector-scale.html?files=${files}`, process.env.MAKO_SCALE_URL).toString())
  const end = Date.now() + 120_000
  while (!(await page.executeJavaScript("Boolean(window.inspectorScale)"))) {
    if (Date.now() > end) throw new Error("The inspector fixture didn't load")
    await new Promise((done) => setTimeout(done, 200))
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  const results = []
  for (const [layout, view] of layouts) {
    const call = `inspectorScale.measure(${JSON.stringify(layout)}, ${JSON.stringify(view)})`
    // One run first to warm the code, never counted.
    await page.executeJavaScript(call)
    const samples = []
    const profile = option("profile", "")
    if (profile) {
      page.debugger.attach("1.3")
      await page.debugger.sendCommand("Profiler.enable")
      await page.debugger.sendCommand("Profiler.setSamplingInterval", { interval: 100 })
      await page.debugger.sendCommand("Profiler.start")
    }
    for (let run = 0; run < runs; run += 1) samples.push(await page.executeJavaScript(call))
    if (profile) {
      const { profile: taken } = await page.debugger.sendCommand("Profiler.stop")
      await writeFile(`${profile}-${layout}-${view}.cpuprofile`, JSON.stringify(taken))
      page.debugger.detach()
    }
    const result = { layout, view, files }
    for (const key of Object.keys(samples[0])) if (typeof samples[0][key] === "number" && key !== "files") result[key] = Math.round(median(samples.map((sample) => sample[key])) * 100) / 100
    results.push(result)
  }
  console.log(JSON.stringify(results, null, 2))
  if (!args.includes("--budget")) return
  if (files !== BUDGET_FILES) throw new Error(`The inspector's budgets are for ${BUDGET_FILES} files`)
  const over = results.flatMap((result) => Object.entries(INSPECTOR_BUDGETS[`${result.layout}:${result.view}`] ?? {}).flatMap(([key, budget]) =>
    result[key] > budget ? [`${result.layout}:${result.view}: ${key} ${result[key]} ms, over its ${budget} ms`] : []))
  if (over.length) throw new Error(`The inspector is over budget:\n${over.join("\n")}`)
  console.log(`Every layout within the inspector's budgets at ${files} files`)
}

/**
 * What the inspector's Changes may cost at 13,000 changed files (`--budget`), the median of its runs in any layout, in
 * React commit ms. Each is about 1.6 times its slowest layout on a busy Mac (2026-12-22), so a run on a loaded machine
 * passes and a push that sorts and nests every path again, or rebuilds every Review item, does not: on main before
 * this bench, a push cost the Files tree 15.5 ms and Review 32.6, and folding a folder 15.
 */
const BUDGET_FILES = 13_000
const INSPECTOR_BUDGETS = {
  "files:tree": { mountCommitMs: 22, samePushMs: 6, onePushMs: 6, addPushMs: 14, foldMs: 5, unfoldMs: 5 },
  "files:folders": { mountCommitMs: 15, samePushMs: 5, onePushMs: 5, addPushMs: 8, foldMs: 5, unfoldMs: 5 },
  "review:tree": { mountCommitMs: 27, samePushMs: 15, onePushMs: 15, addPushMs: 15, foldMs: 5, unfoldMs: 5 },
}
