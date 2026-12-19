import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Another device's Threads in the desk's rail while that device is away (`?app=away-device`, `mock-away-device.ts`).
 * "Studio Mac" lists four Threads from its checkout of `api`, which this device has too, so they're filed under this
 * device's `api` heading. Then the Studio goes quiet, as when its Mako quits or it sleeps: its Threads stay listed,
 * under the same heading, each marked as on a device that's away, and none of them goes anywhere. Back, nothing moves.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-away-device-rail-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-away-device-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_AWAY_ROOT: root, MAKO_AWAY_EVIDENCE: evidence, MAKO_AWAY_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Away device rail evidence: ${evidence}`)
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_AWAY_ROOT
  const evidence = process.env.MAKO_AWAY_EVIDENCE
  const base = process.env.MAKO_AWAY_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => {
    console.error("Away device rail verification exceeded its 120-second limit")
    app.exit(1)
  }, 120_000)
  const window = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 800)
  const page = window.webContents
  page.on("console-message", (details) => {
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))")
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await wait(30)
    }
  }
  /** Each of the Studio's rows the rail draws: its title, the heading it's under, and whether it's marked away. */
  const studioRows = async () => {
    await byProject()
    await until(`Boolean(document.querySelector('[data-folder-toggle]'))`, "By project")
    return evaluate(`(() => {
      const heading = new Map()
      for (const toggle of document.querySelectorAll('[data-folder-toggle]'))
        for (const row of toggle.closest('[data-flip-key]')?.parentElement?.querySelectorAll('[data-thread-row]') ?? [])
          heading.set(row, toggle.getAttribute('data-folder-toggle'))
      return [...document.querySelectorAll('[data-thread-row][data-conversation-id^="a7a70000"]')]
        .filter((node) => node.getClientRects().length > 0)
        .map((node) => ({ id: node.getAttribute('data-conversation-id'), heading: heading.get(node) ?? null, away: Boolean(node.querySelector('[data-offline]')) }))
    })()`)
  }

  await navigate(window, `${base}?mock&cloud=signed-in&app=away-device&theme=dark`)
  await until(`document.querySelectorAll('[data-thread-row][data-conversation-id^="a7a70000"]').length === 4`, "the Studio's four Threads in the rail")
  // By project: its rows join this device's `api` once their owner proves the link.
  // The account's preferences can arrive after boot and say the grouping again: say By project each time it's read.
  const byProject = () => evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.get().railGrouping === "project" || prefsStore.set({ railGrouping: "project" }), true))`)
  await byProject()
  const filed = `(() => { const keys = [...document.querySelectorAll('[data-folder-toggle]')].map((node) => node.getAttribute('data-folder-toggle')); return keys.some((key) => /you\\/api/.test(key)) && !keys.some((key) => /someone/.test(key)) })()`
  await until(filed, "the Studio's api filed under this device's")
  const before = await studioRows()
  console.log("online:", JSON.stringify(before))
  await capture("rail-online")

  await evaluate("window.awayScene.away(), true")
  await wait(1_500)
  const away = await studioRows()
  console.log("away:", JSON.stringify(away))
  await capture("rail-away")
  assert.ok(before.length > 0 && before.every((row) => row.heading === "/Users/you/api"), "online, the Studio's Threads are under this device's api")
  assert.deepEqual(away.map((row) => [row.id, row.heading]), before.map((row) => [row.id, row.heading]), "away, every one stays, under the heading it was under")
  assert.ok(away.every((row) => row.away), "each marked as on a device that's away")

  await evaluate("window.awayScene.back(), true")
  await wait(1_500)
  const back = await studioRows()
  assert.deepEqual(back.map((row) => [row.id, row.heading]), before.map((row) => [row.id, row.heading]), "back, nothing moved")
  assert.ok(back.every((row) => !row.away))
  console.log("Away device: its Threads stay listed under their heading, marked away, and back where they were")
  clearTimeout(watchdog)
}
