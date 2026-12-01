import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// When a plan runs out mid-work, on the mock bridge: the one onboarding question (asked while nothing is chosen and two
// harnesses are signed in; Skip chooses Continue; Done the one picked), the three-way control under Your models in
// Settings › Models on the desk and on the phone's Models page (`scripts/phone-models.html`), and the Thread's own lines:
// "Moved to Codex", "Back on Claude", and under wait or ask, "Back to Claude" between turns once the plan reset.
// Light and dark, into <out>.
//
//   node scripts/test-run-out-ui.mjs <out> [--port 20034]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "run-out-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20034
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-run-out-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_RUN_OUT_SHOTS: out, MAKO_RUN_OUT_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Run-out screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_RUN_OUT_SHOTS
  const base = process.env.MAKO_RUN_OUT_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await page.capturePage()).toPNG())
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
    await writeFile(join(out, name), (await page.capturePage(rect)).toPNG())
  }
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  const setTheme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(next)} }))`)
    await until(`document.documentElement.classList.contains('light') === ${next === "light"}`, `the ${next} theme`)
  }
  const reading = () => evaluate("import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => { const r = finDefaultsStore.get().reading; return r && { onRunOut: r.onRunOut, chosen: r.onRunOutChosen ?? false } })")
  // Nothing chosen yet, as on a first run after an upgrade: the mock's reading without the choice.
  const unchosen = "import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => { const r = finDefaultsStore.get().reading; const next = { ...r, onRunOut: 'continue' }; delete next.onRunOutChosen; finDefaultsStore.set({ reading: next }); return true })"
  const signedIn = "import('/src/state/providers.ts').then(({ providerStore }) => Object.values(providerStore.get().profiles).filter((p) => p.available && !p.signInRequired && !p.pending).length)"

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    window.setSize(1280, 820)

    // 1. The question.
    await page.loadURL(`${base}?mock&app=apex&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await setTheme(theme)
    await until(`${signedIn}.then((n) => n >= 2)`, "two harnesses signed in")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-run-out-question]'))"), false, "chosen already: never asked")
    await until("import('/src/state/fin-defaults.ts').then(({ finDefaultsStore }) => Boolean(finDefaultsStore.get().reading))", "the reading")
    await evaluate(unchosen)
    await until("Boolean(document.querySelector('[data-run-out-question]'))", "the question")
    const asked = await text("[data-run-out-question]")
    assert.match(asked, /When a plan runs out in the middle of work/)
    assert.match(asked, /Continue on your next tool .+ picks up where .+ stopped/, asked)
    assert.match(asked, /Wait for the reset/)
    assert.match(asked, /Ask me each time/)
    assert.match(asked, /Skip Done$/)
    assert.equal(await evaluate("document.querySelector('[data-run-out-option=continue]').getAttribute('aria-checked')"), "true", "continue is picked to start with")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-run-out-question] *')].filter((n) => parseFloat(getComputedStyle(n).borderTopWidth) > 0 || parseFloat(getComputedStyle(n).borderBottomWidth) > 0).length"), 0, "no borders anywhere in it")
    await capture(`question-${theme}.png`, "[data-run-out-question]")
    if (theme === "dark") {
      await evaluate("document.querySelector('[data-run-out-option=wait]').click(); true")
      await until("document.querySelector('[data-run-out-option=wait]').getAttribute('aria-checked') === 'true'", "wait picked")
      await capture("question-wait-picked-dark.png", "[data-run-out-question]")
      await evaluate("document.querySelector('[data-run-out-done]').click(); true")
      await until("!document.querySelector('[data-run-out-question]')", "the question gone")
      assert.deepEqual(await reading(), { onRunOut: "wait", chosen: true }, "Done keeps what was picked")
    } else {
      await evaluate("document.querySelector('[data-run-out-skip]').click(); true")
      await until("!document.querySelector('[data-run-out-question]')", "the question gone")
      assert.deepEqual(await reading(), { onRunOut: "continue", chosen: true }, "Skip chooses continue, and isn't asked again")
    }
    await page.reload()
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk again")
    await pause(800)
    assert.equal(await evaluate("Boolean(document.querySelector('[data-run-out-question]'))"), false, "answered: not asked again")

    // 2. The Thread's lines: where it went and why, back at the reset, and under wait or ask the way back offered.
    const conversation = await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get())?.key)")
    assert.ok(conversation, "a Thread open")
    await evaluate(`window.apexScene.note(${JSON.stringify(conversation)}, "Moved to Codex", "Claude (personal) is at its limit until 3:00 PM")`)
    await evaluate(`window.apexScene.note(${JSON.stringify(conversation)}, "Back on Claude", "its limit reset")`)
    await evaluate(`import('/src/state/fin-defaults.ts').then(({ chooseRunOut }) => chooseRunOut('ask'))`)
    await evaluate(`window.apexScene.limitBack(${JSON.stringify(conversation)}, "Claude", Date.now() - 1000)`)
    // Read again as the window opens the Thread: away to another and back.
    await evaluate(`import('/src/state/acp.ts').then(({ acp, acpStore }) => { const other = Object.keys(acpStore.get().conversations).find((key) => key !== ${JSON.stringify(conversation)}); if (other) acp.open(other); return Boolean(other) })`)
    await pause(300)
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(conversation)}); return true })`)
    await until("Boolean(document.querySelector('[data-limit-back]'))", "the way back offered")
    assert.match(await text("[data-limit-back]"), /Claude's limit reset.*Back to Claude/)
    await evaluate(`(() => { const nodes = [...document.querySelectorAll('*')].filter((n) => n.children.length <= 3 && /^(Moved to Codex|Back on Claude)/.test(n.innerText ?? '')); nodes.forEach((n, i) => n.setAttribute('data-run-out-line', String(i))); nodes[0]?.scrollIntoView({ block: 'center' }); return nodes.length })()`)
    await until("document.querySelectorAll('[data-run-out-line]').length >= 2", "the two transcript lines")
    await capture(`thread-lines-${theme}.png`, "[data-run-out-line='0']")
    await capture(`back-offer-${theme}.png`, "[data-limit-back]")
    if (theme === "dark") {
      await evaluate("[...document.querySelectorAll('[data-limit-back] button')].find((b) => b.innerText.includes('Back to Claude')).click(); true")
      await until(`window.apexScene.backs().includes(${JSON.stringify(conversation)})`, "the press to reach the host")
      await until("!document.querySelector('[data-limit-back]')", "the line gone once back")
    }

    // 3. Settings › Models, the desk's control under Your models; gone from Settings › Fins.
    await page.loadURL(`${base}?mock&app=apex&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk once more")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'fins' })); true")
    await until("document.body.innerText.includes('Fins at once')", "Settings › Fins")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-run-out]'))"), false, "Fins no longer holds it")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'models' })); true")
    await until("Boolean(document.querySelector('[data-run-out]')) && document.querySelectorAll('[data-model-row]').length > 0", "Settings › Models")
    await evaluate("document.querySelector('[data-run-out]').scrollIntoView({ block: 'center' }); true")
    assert.match(await text("[data-run-out]"), /When a model runs out.*Continue with the next Wait for the reset Ask me/)
    assert.equal(await evaluate("document.querySelectorAll('[data-fin-move-on-limit]').length"), 0, "the old switch is gone")
    await evaluate("[...document.querySelectorAll('[data-run-out] button')].find((b) => b.innerText === 'Ask me').click(); true")
    await until("document.querySelector('[data-run-out]').dataset.runOut === 'ask'", "ask chosen")
    assert.deepEqual(await reading(), { onRunOut: "ask", chosen: true })
    await capture(`settings-models-${theme}.png`, "[data-run-out]")

    // 4. The phone's Models page: the same choice, written to the account.
    window.setSize(400, 860)
    await page.loadURL(`${base}scripts/phone-models.html?theme=${theme}`)
    await until("Boolean(document.querySelector('[data-run-out]'))", "the phone's choice")
    await evaluate("document.querySelector('[data-run-out]').closest('section').setAttribute('data-phone-run-out', ''); document.querySelector('[data-phone-run-out]').scrollIntoView({ block: 'center' }); true")
    await evaluate("[...document.querySelectorAll('[data-phone-run-out] button')].find((b) => b.innerText === 'Wait for the reset').click(); true")
    await until("window.accountPreferences()['limits.onRunOut'] === 'wait'", "the account's choice")
    assert.equal(await evaluate("window.accountPreferences()['fins.moveOnLimit']"), false, "and the switch older builds read")
    assert.match(await text("[data-phone-run-out]"), /Work pauses until the plan resets/)
    await capture(`phone-models-${theme}.png`, "[data-phone-run-out]")
  }
  console.log("PASS: the question, the Thread's lines and way back, Settings › Models on the desk and the phone")
  const { app: done } = await import("electron")
  done.exit(0)
}
