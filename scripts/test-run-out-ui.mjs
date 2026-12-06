import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, wheelIntoView, withMotion } from "./lib/test-window.mjs"

// When a plan runs out mid-work, on the mock bridge (`docs/multiple-accounts.md`): Mako never moves work by itself and
// never asks up front. A window with nothing chosen and two harnesses signed in asks nothing and reads no Fin defaults
// at start: they load when Settings or the limit line asks, and then read Ask me, the default. The Thread's own lines
// say the person's move ("Continued on Codex · you chose it when …", "Back on Claude"), and once the plan reset,
// "Claude has room again" with "Back to Claude" between turns. The two-way control (Ask me, Wait for the reset) stands
// under Your models in Settings › Models on the desk and on the phone's Models page (`scripts/phone-models.html`).
// Light and dark. Screenshots land in <out> when it's given, else in a scratch folder kept only when the check fails.
//
//   npm run test:run-out-ui [-- <out>]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-run-out-ui-", { given: process.argv[2] && resolve(process.argv[2]) })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } })
  await server.listen()
  await mkdir(join(root, "electron"), { recursive: true })
  await writeFile(join(root, "electron", "package.json"), JSON.stringify({ name: "mako-run-out-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_RUN_OUT_SHOTS: root, MAKO_RUN_OUT_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [join(root, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The run-out UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
  if (process.argv[2]) console.log(`Run-out screenshots: ${root}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_RUN_OUT_SHOTS
  const base = process.env.MAKO_RUN_OUT_URL.replace(/\/?$/, "/")
  app.setPath("userData", join(out, "electron", "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } }), 1280, 820)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The run-out UI check", ms: 180_000 })
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        const png = (await capturedPage(page)).toPNG()
        await writeFile(join(out, "timed-out.png"), png)
        if (process.env.MAKO_TEST_EVIDENCE) {
          await mkdir(join(process.env.MAKO_TEST_EVIDENCE, "run-out"), { recursive: true })
          await writeFile(join(process.env.MAKO_TEST_EVIDENCE, "run-out", "timed-out.png"), png)
        }
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { x: Math.max(0, Math.floor(r.x) - 16), y: Math.max(0, Math.floor(r.y) - 16), width: Math.ceil(r.width) + 32, height: Math.ceil(r.height) + 32 } })()`)
  const capture = async (name, selector) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    const rect = selector ? await box(selector) : undefined
    await writeFile(join(out, name), (await capturedPage(page, rect)).toPNG())
  }
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  const setTheme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(next)} }))`)
    await until(`document.documentElement.classList.contains('light') === ${next === "light"}`, `the ${next} theme`)
  }
  const reading = () => evaluate("import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => { const r = finDefaultsStore.get().reading; return r && { onRunOut: r.onRunOut, chosen: r.onRunOutChosen ?? false } })")
  // Nothing chosen yet, as on a first run after an upgrade: the mock's reading without the choice.
  const unchosen = "import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => { const r = finDefaultsStore.get().reading; const next = { ...r, onRunOut: 'ask' }; delete next.onRunOutChosen; finDefaultsStore.set({ reading: next }); return true })"
  const signedIn = "import('/src/state/providers.ts').then(({ providerStore }) => Object.values(providerStore.get().profiles).filter((p) => p.available && !p.signInRequired && !p.pending).length)"

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    atSize(window, 1280, 820)

    guard.at(`never a question, ${theme}`)
    // 1. Never a question: two harnesses signed in, as on a first run after an upgrade, in every window. Nothing at
    // start asks for the Fin defaults: Settings and the limit line load them (`loadFinDefaults`) when they draw.
    await navigate(page, `${base}?mock&app=apex&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await setTheme(theme)
    await until(`${signedIn}.then((n) => n >= 2)`, "two harnesses signed in")
    await pause(800)
    assert.equal(await evaluate("Boolean(document.querySelector('[role=dialog]'))"), false, "no question at start")
    assert.equal(await reading(), undefined, "the Fin defaults wait for Settings or the limit line to ask")
    await page.reload()
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk again")
    await pause(800)
    assert.equal(await evaluate("Boolean(document.querySelector('[role=dialog]'))"), false, "a window opened again asks nothing either")

    guard.at(`the Thread's lines, ${theme}`)
    // 2. The Thread's lines: where it went and why, back at the reset, and under wait or ask the way back offered.
    const conversation = await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get())?.key)")
    assert.ok(conversation, "a Thread open")
    await evaluate(`window.apexScene.note(${JSON.stringify(conversation)}, "Continued on Codex", "you chose it when personal@example.com hit its 5-hour limit")`)
    await evaluate(`window.apexScene.note(${JSON.stringify(conversation)}, "Back on Claude", "its limit reset")`)
    await evaluate(`import('/src/state/fin-defaults.ts').then(({ chooseRunOut }) => chooseRunOut('ask'))`)
    await evaluate(`window.apexScene.limitBack(${JSON.stringify(conversation)}, "Claude", Date.now() - 1000)`)
    // Read again as the window opens the Thread: away to another and back.
    await evaluate(`import('/src/state/acp.ts').then(({ acp, acpStore }) => { const other = Object.keys(acpStore.get().conversations).find((key) => key !== ${JSON.stringify(conversation)}); if (other) acp.open(other); return Boolean(other) })`)
    await pause(300)
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(conversation)}); return true })`)
    await until("Boolean(document.querySelector('[data-limit-back]'))", "the way back offered")
    assert.match(await text("[data-limit-back]"), /Claude has room again.*Back to Claude/)
    await evaluate(`(() => { const nodes = [...document.querySelectorAll('*')].filter((n) => n.children.length <= 3 && /^(Continued on Codex|Back on Claude)/.test(n.innerText ?? '')); nodes.forEach((n, i) => n.setAttribute('data-run-out-line', String(i))); return nodes.length })()`)
    await until("document.querySelectorAll('[data-run-out-line]').length >= 2", "the two transcript lines")
    // With the wheel, as a reader goes there: moved by script, the transcript would still follow its end, and go back there.
    await wheelIntoView(page, "document.querySelector('[data-run-out-line=\"0\"]')")
    await capture(`thread-lines-${theme}.png`, "[data-run-out-line='0']")
    await capture(`back-offer-${theme}.png`, "[data-limit-back]")
    if (theme === "dark") {
      await evaluate("[...document.querySelectorAll('[data-limit-back] button')].find((b) => b.innerText.includes('Back to Claude')).click(); true")
      await until(`window.apexScene.backs().includes(${JSON.stringify(conversation)})`, "the press to reach the host")
      await until("!document.querySelector('[data-limit-back]')", "the line gone once back")
    }

    guard.at(`Settings › Models, ${theme}`)
    // 3. Settings › Models, the desk's control under Your models; gone from Settings › Fins. Opening Settings reads the
    // Fin defaults; with nothing chosen, as after an upgrade, Ask me is in effect until the person picks.
    await navigate(page, `${base}?mock&app=apex&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk once more")
    assert.equal(await reading(), undefined, "nothing read before Settings opens")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'fins' })); true")
    await until("document.body.innerText.includes('Fins at once')", "Settings › Fins")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-run-out]'))"), false, "Fins no longer holds it")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'models' })); true")
    await until("Boolean(document.querySelector('[data-run-out]')) && document.querySelectorAll('[data-model-row]').length > 0", "Settings › Models")
    await until("import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => Boolean(finDefaultsStore.get().reading))", "the reading Settings asked for")
    await evaluate(unchosen)
    await until("document.querySelector('[data-run-out]').dataset.runOut === 'ask'", "Ask me in effect with nothing chosen")
    assert.deepEqual(await reading(), { onRunOut: "ask", chosen: false }, "ask in effect until the person picks another")
    await evaluate("document.querySelector('[data-run-out]').scrollIntoView({ block: 'center' }); true")
    assert.match(await text("[data-run-out]"), /When a model runs out.*Ask me Wait for the reset/)
    assert.equal(await evaluate("document.querySelectorAll('[data-fin-move-on-limit]').length"), 0, "the old switch is gone")
    await evaluate("[...document.querySelectorAll('[data-run-out] button')].find((b) => b.innerText === 'Ask me').click(); true")
    await until("document.querySelector('[data-run-out]').dataset.runOut === 'ask'", "ask chosen")
    assert.deepEqual(await reading(), { onRunOut: "ask", chosen: true })
    await capture(`settings-models-${theme}.png`, "[data-run-out]")

    guard.at(`the phone's Models page, ${theme}`)
    // 4. The phone's Models page: the same choice, written to the account.
    atSize(window, 400, 860)
    await navigate(page, `${base}scripts/phone-models.html?theme=${theme}`)
    await until("Boolean(document.querySelector('[data-run-out]'))", "the phone's choice")
    await evaluate("document.querySelector('[data-run-out]').closest('section').setAttribute('data-phone-run-out', ''); document.querySelector('[data-phone-run-out]').scrollIntoView({ block: 'center' }); true")
    await evaluate("[...document.querySelectorAll('[data-phone-run-out] button')].find((b) => b.innerText === 'Wait for the reset').click(); true")
    await until("window.accountPreferences()['limits.onRunOut'] === 'wait'", "the account's choice")
    assert.equal(await evaluate("window.accountPreferences()['fins.moveOnLimit']"), false, "and the switch older builds read")
    assert.match(await text("[data-phone-run-out]"), /Work waits quietly until the plan resets/)
    await capture(`phone-models-${theme}.png`, "[data-phone-run-out]")
  }
  guard.done()
  console.log("PASS: never a question, the Thread's lines and way back, Settings › Models on the desk and the phone")
  const { app: done } = await import("electron")
  done.exit(0)
}
