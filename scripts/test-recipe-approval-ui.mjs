import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, withMotion } from "./lib/test-window.mjs"

// A committed recipe nobody approved, on the mock desk (`?app=approval`): one card above the Thread's composer with
// every command it runs, what it sets and copies, and Approve, its one answer; the strip offers no setup meanwhile.
// Approving takes the card away and the app appears. An edit made since an approval says so (`?app=approval-changed`).
// Light and dark. Screenshots land in <out> when it's given, else in a scratch folder kept only when the check fails.
//
//   npm run test:recipe-approval-ui [-- <out>]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-recipe-approval-ui-", { given: process.argv[2] && resolve(process.argv[2]) })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } })
  await server.listen()
  await mkdir(join(root, "electron"), { recursive: true })
  await writeFile(join(root, "electron", "package.json"), JSON.stringify({ name: "mako-recipe-approval-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_RECIPE_APPROVAL_SHOTS: root, MAKO_RECIPE_APPROVAL_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [join(root, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The recipe approval UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
  if (process.argv[2]) console.log(`Recipe approval screenshots: ${root}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_RECIPE_APPROVAL_SHOTS
  const base = process.env.MAKO_RECIPE_APPROVAL_URL.replace(/\/?$/, "/")
  app.setPath("userData", join(out, "electron", "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } }), 1280, 820)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The recipe approval UI check", ms: 120_000 })
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    await writeFile(join(out, name), (await capturedPage(page)).toPNG())
  }
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  const setTheme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(next)} }))`)
    await until(`document.documentElement.classList.contains('light') === ${next === "light"}`, `the ${next} theme`)
  }

  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    guard.at(`the card, ${theme}`)
    await page.loadURL(`${base}?mock&app=approval&theme=${theme}`)
    await until("document.querySelector('[data-recipe-approval]') !== null", "the approval card")
    await setTheme(theme)
    const card = await text("[data-recipe-approval]")
    assert.match(card, /This project's recipe wants to run commands/)
    assert.match(card, /change \.mako\/recipe\.json/, "it names the file")
    assert.match(card, /setup npm ci/, "setup first")
    assert.match(card, /cleanup docker compose down/, "every command, cleanup too")
    assert.match(card, /sets .*DATABASE_URL=/)
    assert.match(card, /copies \.env\.local/)
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-recipe-approval] button')].map((b) => b.innerText.trim()).filter(Boolean)"), ["Approve"], "Approve is its one answer")
    assert.equal(await evaluate("document.querySelector('[data-app-action=\"set-up\"]') === null && !(document.querySelector('[data-app-control]')?.innerText ?? '').includes('Set up')"), true, "the strip offers no setup while it waits")
    const input = await evaluate("(() => { const box = document.querySelector('[data-composer] [contenteditable=true], [data-composer] textarea')?.getBoundingClientRect(); return box ? box.height : 0 })()")
    assert.ok(input >= 18, `the composer keeps room to type under the card (${input}px)`)
    await capture(`recipe-approval-${theme}.png`)

    guard.at(`approve, ${theme}`)
    await evaluate("(document.querySelector('[data-recipe-approve]').click(), true)")
    await until("document.querySelector('[data-recipe-approval]') === null", "the card goes once approved")
    await until("document.querySelector('[data-app-control]') !== null", "the app appears")

    guard.at(`changed, ${theme}`)
    await page.loadURL(`${base}?mock&app=approval-changed&theme=${theme}`)
    await until("document.querySelector('[data-recipe-approval]') !== null", "the changed recipe's card")
    await setTheme(theme)
    assert.match(await text("[data-recipe-approval]"), /This project's recipe changed since you approved it/)
    await capture(`recipe-approval-changed-${theme}.png`)
  }
  guard.done()
  console.log("PASS: one card with every command and Approve, no setup offered meanwhile, gone once approved; an edit says it changed")
  const { app: done } = await import("electron")
  done.exit(0)
}
