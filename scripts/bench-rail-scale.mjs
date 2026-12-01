import { spawn } from "node:child_process"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * What the desk's rail costs over a heavy person's Threads (`src/dev/rail-scale-check.tsx`, 5,400 by default): for each
 * grouping, the React commit time to mount it, to draw one Thread starting work and one finishing, the rows drawn and
 * the page's elements. Each grouping is measured `--runs` times (5) and the median printed, as JSON.
 *
 *   node scripts/bench-rail-scale.mjs [--threads 5400] [--runs 5] [--groupings apexes,project,recent]
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void bench().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = await mkdtemp(join(tmpdir(), "mako-rail-scale-"))
  const server = await createServer({ cacheDir: join(root, "cache"), logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } })
  await server.listen()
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
  }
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
    for (let run = 0; run < runs; run += 1) samples.push(await page.executeJavaScript(`railScale.measure(${JSON.stringify(grouping)})`))
    const pick = (key) => median(samples.map((sample) => sample[key]))
    results.push({ asked: grouping, grouping: samples[0].grouping, threads, mountCommitMs: pick("mountCommitMs"), mountWallMs: pick("mountWallMs"), startWorkMs: pick("startWorkMs"), finishWorkMs: pick("finishWorkMs"), rows: pick("rows"), domNodes: pick("domNodes") })
  }
  console.log(JSON.stringify(results, null, 2))
}
