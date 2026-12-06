import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * Changes, turn by turn, and test files folded out of its list, on `scripts/changes-steps.html`
 * (src/dev/changes-steps-check.tsx): seven turns of a conversation, opened on turn 3. "Turn 3 of 7" sits in the turn's
 * bar between Earlier and Later; the buttons, `[` and `]` in the stream (which keeps the keys) and the window's
 * Earlier and Later turn commands step; Earlier stops at the first turn. The view menu folds test files out of the
 * Review stream and the Files list, one quiet line counting them with Show. Light and dark; `--shots <dir>` also
 * writes the screenshots there. Run by hand: `npm run test:changes-steps-ui`.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const shots = args.includes("--shots") ? resolve(args[args.indexOf("--shots") + 1]) : ""
  const root = testScratch("mako-changes-steps-ui-")
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  if (shots) await mkdir(shots, { recursive: true })
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-changes-steps-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: new URL("scripts/changes-steps.html", server.resolvedUrls.local[0]).href, MAKO_UI_TEST_SHOTS: shots }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The changes steps UI check", code, signal)))
    })
  } finally {
    await server.close()
  }
}

async function check() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const url = process.env.MAKO_UI_TEST_URL
  const shots = process.env.MAKO_UI_TEST_SHOTS
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const width = 640
  const height = 900
  const window = new BrowserWindow({ width, height, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The changes steps UI check", ms: 240_000 })
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}. Page: ${(await evaluate("document.body.innerText").catch(() => "")).slice(0, 600)}`)
      }
      await pause(50)
    }
  }
  const click = async (selector) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); true`)
  }
  /** A real press, for controls that open on the pointer (menus). */
  const pointer = async (selector) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(selector)}))`, selector)
    const { x, y } = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 })
  }
  const press = async (key, code) => {
    for (const type of ["keyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key, code, text: type === "keyDown" && key.length === 1 ? key : undefined, windowsVirtualKeyCode: { "[": 219, "]": 221, Escape: 27 }[key] ?? 0 })
  }
  const capture = async (name) => {
    if (!shots) return
    // No tooltip or hover left from the controls pressed on the way.
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: height - 1 })
    await evaluate("document.activeElement?.blur(); true")
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const steps = () => evaluate("document.querySelector('[data-turn-steps]')?.dataset.turnSteps ?? null")
  // The stream draws only the headers in view: every file folded, each header shows, then they open again.
  const files = async () => {
    await click("[data-changes] button[aria-label='Fold every file']")
    await until("Boolean(document.querySelector(\"[data-changes] button[aria-label='Unfold every file']\"))", "every file folded")
    await pause(200)
    const paths = await evaluate("[...document.querySelectorAll('[data-review-file]')].map((el) => el.dataset.reviewFile).sort()")
    await click("[data-changes] button[aria-label='Unfold every file']")
    return paths
  }
  const count = (n) => `document.querySelector('[data-review-stream]')?.dataset.fileCount === '${n}'`
  const setPref = (key, value) => evaluate(`import('/src/state/prefs.ts').then((m) => { m.setPref(${JSON.stringify(key)}, ${JSON.stringify(value)}); return true })`)

  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false })
    await navigate(window, `${url}?theme=${theme}`)
    await until(`document.querySelector('[data-turn-steps]') && ${count(4)} && document.querySelector('[data-review-file]')`, "turn 3 and its files")

    // Turn 3 of 7, in the turn's bar, the scope menu naming the same turn.
    assert.equal(await steps(), "3/7")
    assert.equal(await evaluate("document.querySelector('[data-turn-steps] [role=status]').textContent"), "Turn 3 of 7")
    assert.match(await evaluate("document.querySelector('[data-changes] button[aria-label^=\"Showing:\"]').textContent"), /Turn 3/, "the scope menu numbers turns the same way")
    assert.deepEqual(await files(), ["src/ledger/__tests__/summary.ts", "src/ledger/entry.ts", "src/ledger/summary.ts", "tests/fixtures/march.json"])
    await capture(`turn-steps-${theme}.png`)

    // Later, then the keys in the stream: [ back, ] twice on. The stream keeps the keys across each step.
    await click("[data-turn-step=later]")
    await until(`document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '4/7' && ${count(3)}`, "turn 4")
    await evaluate("document.querySelector('[data-review-stream]').focus(); true")
    await press("[", "BracketLeft")
    await until(`document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '3/7' && ${count(4)}`, "[ steps back to turn 3")
    await until("Boolean(document.activeElement?.closest('[data-review-stream]'))", "the stream keeps the keys")
    await press("]", "BracketRight")
    await until("document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '4/7'", "] steps to turn 4")
    await until("Boolean(document.activeElement?.closest('[data-review-stream]'))", "the stream keeps the keys again")
    await press("]", "BracketRight")
    await until("document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '5/7'", "] steps to turn 5")
    assert.deepEqual(await files(), ["src/ledger/entry.test.ts", "src/ledger/entry.ts", "src/ledger/money.ts"], "turn 5's files")

    // The window's commands go through the same steps; Earlier stops at the first turn, Later at the last.
    for (const expected of ["4/7", "3/7", "2/7", "1/7"]) {
      assert.equal(await evaluate("import('/src/state/review-scope.ts').then((m) => m.stepReviewTurn(-1))"), true)
      await until(`document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '${expected}'`, `the earlier turn command reaches ${expected}`)
    }
    assert.equal(await evaluate("import('/src/state/review-scope.ts').then((m) => m.stepReviewTurn(-1))"), false, "nothing before the first turn")
    assert.equal(await evaluate("document.querySelector('[data-turn-step=earlier]').disabled"), true, "Earlier is off on the first turn")
    assert.equal(await evaluate("document.querySelector('[data-turn-step=later]').disabled"), false)

    // Test files folded out of the list from the view menu: the stream lists turn 1's source alone and counts the rest.
    await pointer("[data-changes-view]")
    await pointer("[data-changes-tests=folded]")
    await until("document.querySelector('[data-folded-tests]')?.dataset.foldedTests === '1'", "turn 1's test folded")
    assert.deepEqual(await files(), ["src/ledger/entry.ts"])
    assert.match(await evaluate("document.querySelector('[data-folded-tests]').innerText"), /1 test file folded\s*Show/)
    for (const expected of ["2/7", "3/7"]) {
      await evaluate("import('/src/state/review-scope.ts').then((m) => m.stepReviewTurn(1))")
      await until(`document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '${expected}'`, `the later turn command reaches ${expected}`)
    }
    await until("document.querySelector('[data-turn-steps]')?.dataset.turnSteps === '3/7' && document.querySelector('[data-folded-tests]')?.dataset.foldedTests === '2'", "turn 3, its tests folded")
    assert.deepEqual(await files(), ["src/ledger/entry.ts", "src/ledger/summary.ts"], "the fixtures folder and __tests__ fold too")
    assert.match(await evaluate("document.querySelector('[data-turn-counts]').innerText"), /4 files/, "the turn still counts every file")
    await capture(`turn-steps-tests-folded-${theme}.png`)

    // Show lists them again.
    await click("[data-folded-tests] [data-show-tests]")
    await until(`!document.querySelector('[data-folded-tests]') && ${count(4)}`, "the tests listed again")

    // The Files list on what isn't committed, folded: its sources, one line for the tests, the header counting all.
    await navigate(window, `${url}?theme=${theme}&layout=files`)
    await until("document.querySelectorAll('[data-change-path]').length === 9", "the Files list")
    await setPref("foldTestFiles", true)
    await until("document.querySelector('[data-folded-tests]')?.dataset.foldedTests === '2'", "the Files list's tests folded")
    const listed = await evaluate("[...document.querySelectorAll('[data-change-path]')].map((el) => el.dataset.changePath)")
    assert.equal(listed.length, 7)
    assert.ok(!listed.includes("tests/export/csv.test.ts") && !listed.includes("src/ledger/entry.test.ts"), JSON.stringify(listed))
    await capture(`files-tests-folded-${theme}.png`)
    await setPref("foldTestFiles", false)
    await until("!document.querySelector('[data-folded-tests]') && document.querySelectorAll('[data-change-path]').length === 9", "every file listed again")
  }
  app.exit(0)
}
