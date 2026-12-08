import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate } from "./lib/test-window.mjs"

// Settings › Fins' "Cloud spend a day", on the mock bridge: the person's ceiling on the cloud's daily spend, which the
// account holds its default plan's starts to (mako-backend's `identity/default-plan.ts`). $20 until they set one; a
// new number is kept as they leave the field or press Return, as the `cloud.dailySpendCents` preference that follows
// their account, and the Cloud row reads it back; a number that isn't one is marked and never kept, and Escape puts
// back what's kept. Light and dark. Screenshots land in <out> when it's given, else in a scratch folder kept only when
// the check fails.
//
//   npm run test:cloud-spend-ui [-- <out>]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-spend-ceiling-ui-", { given: process.argv[2] && resolve(process.argv[2]) })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } })
  await server.listen()
  await mkdir(join(root, "electron"), { recursive: true })
  await writeFile(join(root, "electron", "package.json"), JSON.stringify({ name: "mako-spend-ceiling-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_CLOUD_SPEND_SHOTS: root, MAKO_CLOUD_SPEND_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [join(root, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The cloud spend UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
  if (process.argv[2]) console.log(`Cloud spend screenshots: ${root}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_CLOUD_SPEND_SHOTS
  const base = process.env.MAKO_CLOUD_SPEND_URL.replace(/\/?$/, "/")
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } }), 1280, 820)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The cloud spend UI check", ms: 120_000 })
  // A script the page threw on is named in the failure, with the step it was on.
  const evaluate = (code) => page.executeJavaScript(code).catch((error) => { throw new Error(`the page threw running ${code.slice(0, 160)}`, { cause: error }) })
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  // A page still loading, or reloading as Vite optimizes a dependency it just met, fails a script: that reads as not yet.
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  // Every shot is of the one section, so no value is written into the page's scripts.
  const section = "[aria-label='Fins at once']"
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(300)
    const rect = await evaluate(`(() => { const r = document.querySelector("${section}")?.getBoundingClientRect(); return r && { x: Math.max(0, Math.floor(r.x) - 16), y: Math.max(0, Math.floor(r.y) - 16), width: Math.ceil(r.width) + 32, height: Math.ceil(r.height) + 32 } })()`)
    await writeFile(join(out, name), (await capturedPage(page, rect)).toPNG())
  }

  const sectionText = () => evaluate(`document.querySelector("${section}")?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  const field = "[data-cloud-spend]"
  const value = () => evaluate(`document.querySelector('${field}').value`)
  const kept = () => evaluate("window.mako.preferences().then((values) => values['cloud.dailySpendCents'] ?? null)")
  /** Types into the field as a person does, through React's own value setter, until the field holds it as an edit. */
  const type = async (next) => {
    await typed(next)
    await until(`document.querySelector('${field}')?.hasAttribute('data-takes-escape') === true`, `${next} held as an edit`)
  }
  const typed = (next) => evaluate(`(() => { const input = document.querySelector('${field}'); input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(${Number(next)})); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const key = (name) => evaluate(`(() => { document.querySelector('${field}').dispatchEvent(new KeyboardEvent('keydown', { key: '${name === "Enter" ? "Enter" : "Escape"}', bubbles: true, cancelable: true })); return true })()`)
  // Leaving the field as focus moves on: the window draws unfocused, so its blur is sent as the event itself.
  const leave = () => evaluate(`(() => { document.querySelector('${field}').dispatchEvent(new FocusEvent('focusout', { bubbles: true })); return true })()`)
  const cloudRowText = `[...document.querySelectorAll("[aria-label='Fins at once'] [role=listitem]")].find((row) => row.innerText.startsWith('Cloud\\n'))?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`
  const cloudRow = () => evaluate(cloudRowText)

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    guard.at(`Settings › Fins, ${theme}`)
    await navigate(page, `${base}?mock&app=apex&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await until(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: '${theme === "light" ? "light" : "dark"}' }); return document.documentElement.classList.contains('light') === ${theme === "light"} })`, `the ${theme} theme`)
    guard.at(`Settings › Fins opened, ${theme}`)
    await until(`Boolean(document.querySelector('${field}')) || (window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'fins' })), false)`, "the cloud spend field")
    assert.equal(await value(), "20", "Mako's $20 until the person sets one")
    assert.match(await sectionText(), /Cloud spend a day Your ceiling for Fins, automations and API runs there, each UTC day \$/)
    assert.match(await cloudRow(), /8 at once · \$20\.00 a day/)
    await capture(`fins-at-once-${theme}.png`)
    if (theme !== "dark") continue

    guard.at("a new ceiling")
    await type("35.5")
    await key("Enter")
    await until("window.mako.preferences().then((values) => values['cloud.dailySpendCents'] === 3550)", "the ceiling kept on Return")
    assert.equal(await value(), "35.50", "shown as kept")
    await until("import('/src/state/fin-defaults.ts').then(({ loadFinDefaults }) => loadFinDefaults()).then(() => true)", "the Fin reading again")
    await until(`(${cloudRowText}).includes('$35.50')`, "the Cloud row read again")
    assert.match(await cloudRow(), /8 at once · \$35\.50 a day/, "the account's plan reads it back")
    await capture("ceiling-kept-dark.png")

    guard.at("a number that isn't one")
    await type("-3")
    assert.equal(await evaluate(`document.querySelector('${field}').getAttribute('aria-invalid')`), "true", "marked")
    await capture("ceiling-invalid-dark.png")
    await leave()
    await until(`document.querySelector('${field}').value === '35.50'`, "back as kept")
    assert.equal(await kept(), 3550, "never kept")

    guard.at("Escape")
    await type("90")
    await key("Escape")
    await until(`document.querySelector('${field}').value === '35.50'`, "Escape puts it back")
    await pause(500)
    assert.equal(await evaluate(`Boolean(document.querySelector('${field}'))`), true, "Escape on an edit leaves Settings open")
    await leave()
    assert.equal(await kept(), 3550)

    guard.at("nothing a day")
    await type("0")
    await leave()
    await until("window.mako.preferences().then((values) => values['cloud.dailySpendCents'] === 0)", "a ceiling of nothing kept")
    assert.equal(await value(), "0")
  }
  guard.done()
  console.log("PASS: Settings › Fins' cloud spend a day: $20 by default, kept on Return or leaving, a bad number never kept, Escape")
  app.exit(0)
}
