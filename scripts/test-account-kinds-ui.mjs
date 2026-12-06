import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * Settings › Agents › Antigravity offers its other kinds of account beside its Google sign-in and an API key, on the
 * production components over the mock desk: Gemini Enterprise at one click, its card offering Google's page; Agent
 * Platform as a form of only its own fields (a project, a location starting at global, an optional key), Sign in held
 * until the project is typed, its card checking credentials with no page, and the account it adds named by its project
 * and location, which signing in again checks the same way, with no page. Screenshots, dark and light, go to
 * `MAKO_UI_SHOTS` (else the printed scratch folder).
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-account-kinds-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-account-kinds-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code, signal) => resolveExit(electronExit("The account kinds UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  console.log(`Screenshots: ${shots}`)
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 860)
  const page = window.webContents
  page.debugger.attach("1.3")
  const guard = guardElectronCheck({ app, page, name: "The account kinds UI check", ms: 240_000 })
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const send = (method, params) => page.debugger.sendCommand(method, params)
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await new Promise((resolveWait) => setTimeout(resolveWait, 400))
    await frames()
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code, ms = 10_000) => {
    guard.at(label)
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture(`failure-${label.replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}.png`)
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const button = (text) => `[...document.querySelectorAll('[role=dialog] button')].find((node) => node.textContent.trim() === ${JSON.stringify(text)} && node.getBoundingClientRect().width)`
  const click = async (text) => {
    await until(`Boolean(${button(text)})`, `the ${text} button shows`)
    const point = await evaluate(`(() => { const node = ${button(text)}; node.scrollIntoView({ block: "center" }); const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
    await frames()
    for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const submit = `document.querySelector('form[aria-label="Agent Platform"] button[type=submit]')`
  const theme = (name) => evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: '${name}' }); return true })`)
  const row = (text) => `[...document.querySelectorAll('[role=dialog] span')].some((node) => node.textContent === ${JSON.stringify(text)})`

  await navigate(window, `${base}?mock&plugins=none`)
  await until(`document.querySelector('[data-rail-threads-heading]') !== null`, "the rail draws")
  await theme("dark")
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'agents' })); true`)
  await until(`document.querySelector('[role=dialog]:has([data-settings-section])') !== null`, "Settings opens")
  await until(`document.querySelector('[aria-label="Manage Antigravity"]') !== null`, "Antigravity's row shows")
  await evaluate(`(() => { const node = document.querySelector('[aria-label="Manage Antigravity"]'); node.scrollIntoView({ block: "start" }); node.click(); return true })()`)
  await until(`Boolean(${button("Use Agent Platform")})`, "the kinds show")
  await capture("01-antigravity-ways-in-dark.png")
  assert.ok(await evaluate(`Boolean(${button("Sign in with Gemini Enterprise")}) && Boolean(${button("Use an API key")})`),
    "each way in sits beside the Google sign-in and the API key")

  // Agent Platform: only its own fields, Sign in held until the project is typed.
  await click("Use Agent Platform")
  await until(`document.querySelector('form[aria-label="Agent Platform"]') !== null`, "its form opens")
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('form[aria-label="Agent Platform"] label')].map((node) => node.firstChild.textContent)`),
    ["Google Cloud project ID", "Location", "Service account key (optional)"])
  assert.equal(await evaluate(`document.querySelectorAll('form[aria-label="Agent Platform"] input')[1].value`), "global", "the location starts at global")
  assert.equal(await evaluate(`${submit}.disabled`), true, "nothing to sign in with yet")
  await evaluate(`document.querySelector('form[aria-label="Agent Platform"] input').focus(); true`)
  await send("Input.insertText", { text: "my-project" })
  await until(`${submit}.disabled === false`, "Sign in is offered once the project is typed")
  await capture("02-agent-platform-form-dark.png")
  await theme("light")
  await capture("03-agent-platform-form-light.png")
  await theme("dark")
  await evaluate(`${submit}.click(); true`)
  await until(`document.body.textContent.includes('Checking your Agent Platform credentials')`, "its card checks credentials")
  assert.equal(await evaluate(`Boolean(${button("Open sign-in page")})`), false, "no page to open")
  await capture("04-agent-platform-checking-dark.png")
  await until(row("my-project · global"), "the account it adds is named by its project and location", 30_000)
  assert.equal(await evaluate(`document.querySelector('form[aria-label="Agent Platform"]')`), null, "the form closes once it's added")
  await evaluate(`[...document.querySelectorAll('[role=dialog] span')].find((node) => node.textContent === "my-project · global").scrollIntoView({ block: "center" }); true`)
  await capture("05-agent-platform-added-dark.png")
  await theme("light")
  await capture("06-agent-platform-added-light.png")

  // Gemini Enterprise: one click, Google's page offered.
  await click("Sign in with Gemini Enterprise")
  await until(`Boolean(${button("Open sign-in page")})`, "Enterprise's card offers Google's page")
  await capture("07-enterprise-sign-in-light.png")
  await theme("dark")
  await capture("08-enterprise-sign-in-dark.png")
  await click("Cancel")
  await until(`!${button("Open sign-in page")}`, "the Enterprise card goes")

  // Signing the Agent Platform account in again checks its credentials as adding it did: no page, none promised.
  const added = `[...document.querySelectorAll('[role=dialog] span')].find((node) => node.textContent === "my-project · global")`
  const point = await evaluate(`(() => { const node = ${added}; node.scrollIntoView({ block: "center" }); const box = node.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`)
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
  await click("Sign in again")
  await until(`document.body.textContent.includes('Checking your Agent Platform credentials')`, "signing it in again checks its credentials")
  assert.equal(await evaluate(`document.body.textContent.includes('Continue in your browser')`), false, "no browser to continue in")
  assert.equal(await evaluate(`Boolean(${button("Open sign-in page")})`), false, "and no page to open")
  assert.ok(await evaluate(`document.body.textContent.includes('signing my-project · global in with them again')`), "it names the account it signs in again")
  await capture("09-agent-platform-again-dark.png")
  await theme("light")
  await capture("10-agent-platform-again-light.png")
  console.log("PASS: Antigravity's Gemini Enterprise signs in at one click and Agent Platform asks only for its own fields, checks its credentials with no page and lists by project, and signing it in again checks them the same way")
  guard.done()
  app.exit(0)
}
