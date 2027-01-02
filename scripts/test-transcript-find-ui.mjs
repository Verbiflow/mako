import assert from "node:assert/strict"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { guardElectronCheck, runElectronCheck } from "./lib/electron-check.mjs"
import { atSize, capturedPage, navigate, press, wheelIntoView, wheelUntil } from "./lib/test-window.mjs"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The transcript's own find (⌘F on a Mac, Ctrl+F elsewhere) on a huge output shown whole, which draws only the lines
 * near its view (`WindowedLines`): on the mock desk's long Apex, a heavy turn's 20,000-line command output opened and
 * shown whole, in Console and in Reader. A line far below what's drawn is found, drawn, scrolled into view and lit;
 * Enter and Shift+Enter step through the matches and wrap, and the bar's count, a live region, says which; ordinary
 * transcript text is found too; Escape closes it and puts the lights out. ⌘A inside the output and a copy hold every
 * line, drawn or not. Screenshots go to `MAKO_UI_SHOTS` (else the printed scratch folder).
 */

const LINES = 20_000
/** `MAKO_UI_PLATFORM=Win32` (or `Linux x86_64`) has the page read as another system's: Ctrl+F, not ⌘F, is its key. */
const PLATFORM = process.env.MAKO_UI_PLATFORM
const MAC = PLATFORM ? /mac/i.test(PLATFORM) : process.platform === "darwin"

if (process.versions.electron) {
  void checkFind().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-transcript-find-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false }, logLevel: "warn" })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-transcript-find-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    process.exitCode = await runElectronCheck("The transcript find UI check", [root], { env, ms: 300_000 })
  } finally {
    await server.close()
  }
}

async function checkFind() {
  const { app, BrowserWindow, clipboard } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  console.log(`Screenshots: ${shots}`)
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1280, 860)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The transcript find UI check", ms: 280_000 })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label, ms = 15_000) => {
    guard.at(label)
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}`)
      await new Promise((done) => setTimeout(done, 30))
    }
  }
  const capture = async (name) => {
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const key = (keyCode, modifiers = []) => {
    page.sendInputEvent({ type: "keyDown", keyCode, modifiers })
    page.sendInputEvent({ type: "keyUp", keyCode, modifiers })
  }
  const findKey = () => key("F", [MAC ? "meta" : "control"])
  const FIND = MAC ? "⌘F" : "Ctrl+F"
  const loops = { count: 0 }
  // A ResizeObserver loop the page ends early is said on its console.
  page.on("console-message", (details) => {
    if (/ResizeObserver loop/.test(details.message)) loops.count += 1
  })

  // Commands to a window that has loaded nothing yet wait for it: a blank page first.
  await page.loadURL("about:blank")
  page.debugger.attach("1.3")
  if (PLATFORM) await page.debugger.sendCommand("Page.enable")
  if (PLATFORM) await page.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: `Object.defineProperty(Navigator.prototype, "platform", { get: () => ${JSON.stringify(PLATFORM)} })` })
  await navigate(window, `${process.env.MAKO_UI_TEST_URL}?mock&plugins=none&app=apex&turns=30&heavy=1&lines=${LINES}`)
  if (PLATFORM) assert.equal(await evaluate("navigator.platform"), PLATFORM, "the page reads the platform asked for")
  const ROW = "[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish'))"
  await until(`Boolean(${ROW})`, "the Apex's row", 60_000)
  await evaluate(`${ROW}.click(), true`)
  const VIEWPORT = "document.querySelector('[data-live-conversation$=ead] [data-transcript-viewport]')"
  await until(`Boolean(${VIEWPORT}?.querySelector('[data-exchange]'))`, "the Apex's turns", 30_000)

  for (const look of ["console", "reader"]) {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => (prefsStore.set({ chatStyle: ${JSON.stringify(look)} }), true))`)
    // Turn 21 is the newest heavy turn: its command printed LINES lines.
    const TURN = `[...${VIEWPORT}.querySelectorAll('[data-exchange]')].find((turn) => /Turn 21: /.test(turn.textContent))`
    await wheelUntil(page, VIEWPORT, `Boolean(${TURN})`, { deltaY: -1200, timeout: 60_000 })
    await wheelIntoView(page, TURN, { block: "start" })
    const SHOW_ALL = `[...(${TURN}?.querySelectorAll('button') ?? [])].find((button) => /^Show all [\\d,]+ characters/.test(button.innerText))`
    const OUTPUT = `${TURN}?.querySelector('[data-windowed-output]')`
    // Shown whole in the first look, the output stays so in the next.
    if (!(await evaluate(`Boolean(${OUTPUT})`))) {
      for (let each = 0; each < 12 && !(await evaluate(`Boolean(${SHOW_ALL})`)); each += 1) {
        await evaluate(`(() => { ${TURN}?.querySelector('button[aria-expanded=false]')?.click(); return true })()`)
        await new Promise((done) => setTimeout(done, 300))
      }
      await until(`Boolean(${SHOW_ALL})`, `${look}: the output's Show all`)
      await wheelIntoView(page, SHOW_ALL)
      await evaluate(`${SHOW_ALL}.click(), true`)
    }
    // Opening a fold can end a ResizeObserver loop early (the transcript's rows settle); showing all and finding don't.
    const loopsBefore = loops.count
    await until(`Boolean(${OUTPUT})`, `${look}: the output drawn in parts`)
    const drawn = await evaluate(`(() => { const box = ${OUTPUT}; return { parts: box.querySelectorAll('[data-output-part]').length, rows: box.querySelectorAll('[data-tree-row]').length, text: box.textContent.length, far: box.textContent.includes('case-15000.test.ts') } })()`)
    assert.ok(drawn.parts > 0 && drawn.parts <= 4, `${look}: a few parts drawn, not all (${drawn.parts})`)
    if (look === "console") assert.ok(drawn.rows > 0 && drawn.rows <= 256, `${look}: a few hundred rows at most (${drawn.rows})`)
    assert.equal(drawn.far, false, `${look}: line 15,000 isn't drawn before the search`)
    // Scrolled to its end, the output draws its last lines, and still only the parts near its view.
    await evaluate(`(() => { const box = ${OUTPUT}; box.scrollTop = box.scrollHeight; return true })()`)
    await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
    await until(`(() => { const box = ${OUTPUT}; return box.textContent.includes('case-${LINES - 1}.test.ts') && box.scrollTop + box.clientHeight >= box.scrollHeight - 2 })()`, `${look}: the last lines drawn at the end`)
    const last = await evaluate(`(() => {
      const box = ${OUTPUT}
      const range = document.createRange()
      const text = [...box.querySelectorAll('[data-output-part]')].at(-1)
      range.selectNodeContents(text)
      const at = range.getBoundingClientRect(), frame = box.getBoundingClientRect()
      return { parts: box.querySelectorAll('[data-output-part]').length, bottomShown: at.bottom <= frame.bottom + 2 && at.bottom >= frame.top }
    })()`)
    assert.ok(last.parts <= 4 && last.bottomShown, `${look}: the end drawn and shown with few parts (${JSON.stringify(last)})`)
    await evaluate(`(() => { const box = ${OUTPUT}; box.scrollTop = 0; return true })()`)
    await until(`(${OUTPUT}).textContent.includes('case-0.test.ts')`, `${look}: back at the start`)
    console.log(`PASS (${look}): Show all of ${LINES.toLocaleString()} lines draws ${drawn.parts} parts (${drawn.text.toLocaleString()} characters)`)

    // The find key from the transcript opens the bar with its field focused.
    await wheelIntoView(page, OUTPUT)
    await evaluate(`${VIEWPORT}.focus(), true`)
    findKey()
    await until("document.activeElement?.closest('[data-transcript-find]') !== null && document.activeElement?.getAttribute('aria-label') === 'Find in conversation'", `${look}: the find field focused`)
    assert.equal(await evaluate("document.querySelector('[data-transcript-find]').getAttribute('role')"), "search")
    // Pressed again in the field, the key is left to the browser (a page in a browser opens its own find).
    await evaluate("(() => { window.__findKeyLeft = undefined; document.querySelector('[data-transcript-find] input').addEventListener('keydown', (event) => setTimeout(() => { window.__findKeyLeft = !event.defaultPrevented }), { once: true }); return true })()")
    findKey()
    await until("window.__findKeyLeft !== undefined", `${look}: the find key pressed in the field`)
    assert.equal(await evaluate("window.__findKeyLeft"), true, `${look}: the find key in the field is the browser's`)
    const COUNT = "document.querySelector('[data-transcript-find-count]')"
    assert.equal(await evaluate(`${COUNT}.getAttribute('aria-live')`), "polite", "the count is announced")

    // A line far past what's drawn: found, drawn, scrolled into the output's view and the transcript's, and lit.
    await evaluate("(() => { const field = document.querySelector('[data-transcript-find] input'); field.focus(); field.select(); return true })()")
    page.insertText("CASE-15000.test")
    await until(`${COUNT}.textContent === '1 of 1'`, `${look}: one match far down the output`)
    const lit = `(() => {
      const current = [...(CSS.highlights.get('mako-find-current') ?? [])]
      if (current.length !== 1) return { count: current.length }
      const range = current[0]
      const at = range.getBoundingClientRect(), box = (${OUTPUT}).getBoundingClientRect(), view = (${VIEWPORT}).getBoundingClientRect()
      // Clear of the find bar over the transcript's top and the jump button and cards over its bottom.
      const clear = at.top >= view.top + view.height * 0.15 - 1 && at.bottom <= view.bottom - view.height * 0.3 + 1
      return { count: 1, text: range.toString(), inBox: at.top >= box.top - 1 && at.bottom <= box.bottom + 1, inView: at.top >= view.top - 1 && at.bottom <= view.bottom + 1, clear, drawn: (${OUTPUT}).contains(range.startContainer) }
    })()`
    await until(`(${lit}).inView === true`, `${look}: the match scrolled into view`)
    const far = await evaluate(lit)
    assert.deepEqual(far, { count: 1, text: "case-15000.test", inBox: true, inView: true, clear: true, drawn: true }, `${look}: the far match is drawn, in view and lit`)
    await capture(`find-far-${look}.png`)
    console.log(`PASS (${look}): ${FIND} finds line 15,000, which wasn't drawn, scrolls it into view and lights it`)

    // Eleven matches (case-1500, case-15000…15009): Enter steps on, Shift+Enter back, and both wrap.
    await evaluate("(() => { const field = document.querySelector('[data-transcript-find] input'); field.focus(); field.select(); return true })()")
    page.insertText("case-1500")
    await until(`${COUNT}.textContent === '1 of 11'`, `${look}: eleven matches`)
    const at = async (said, step) => {
      key(...step)
      await until(`${COUNT}.textContent === '${said}'`, `${look}: ${said}`)
      await until(`(${lit}).inView === true`, `${look}: ${said} in view`)
      return evaluate(`(${lit}).text`)
    }
    assert.equal(await at("11 of 11", ["Enter", ["shift"]]), "case-1500", "Shift+Enter from the first wraps to the last")
    assert.equal(await at("1 of 11", ["Enter"]), "case-1500", "Enter from the last wraps to the first")
    assert.equal(await at("2 of 11", ["Enter"]), "case-1500", "Enter steps to the next")
    assert.equal(await evaluate("[...CSS.highlights.get('mako-find')].length > 0"), true, "the other drawn matches are lit")
    await press(page, "[data-transcript-find] [aria-label='Previous match']")
    await until(`${COUNT}.textContent === '1 of 11'`, `${look}: the previous button steps back`)
    console.log(`PASS (${look}): Enter, Shift+Enter and the buttons step through 11 matches and wrap; the count says where`)

    // Ordinary transcript text: a prompt's words.
    await evaluate("(() => { const field = document.querySelector('[data-transcript-find] input'); field.focus(); field.select(); return true })()")
    page.insertText("Turn 21: ")
    await until(`/^1 of \\d+$/.test(${COUNT}.textContent)`, `${look}: a prompt's words`)
    await until(`(${lit}).count === 1 && !(${OUTPUT})?.contains([...CSS.highlights.get('mako-find-current')][0].startContainer)`, `${look}: lit in the prompt`)
    const prompt = await evaluate(`(() => { const range = [...CSS.highlights.get('mako-find-current')][0]; const at = range.getBoundingClientRect(), view = (${VIEWPORT}).getBoundingClientRect(); return { text: range.toString(), inView: at.top >= view.top - 1 && at.bottom <= view.bottom + 1 } })()`)
    assert.deepEqual(prompt, { text: "Turn 21: ", inView: true })
    console.log(`PASS (${look}): ordinary transcript text is found and lit`)

    // WebKit can return an empty rect even after a skipped peer disclosure opens. Model that one
    // measurement in Chromium so the test fails if Find scrolls to zero and loses the selected turn.
    await evaluate(`(() => {
      const box = document.createElement("div")
      box.id = "peer-scroll"
      box.style.cssText = "height:100px;overflow:auto"
      box.innerHTML = '<div style="height:800px"></div><div data-exchange="peer" style="content-visibility:auto"><details data-peer-messages><summary>2 messages</summary><p>Receipt withheld</p></details></div>'
      const host = ${TURN}
      host.prepend(box)
      box.scrollTop = 200
      const measure = Range.prototype.getBoundingClientRect
      Range.prototype.getBoundingClientRect = function () {
        if (box.contains(this.startContainer) && box.lastElementChild.style.contentVisibility === 'auto' && box.scrollTop === 200) return new DOMRect()
        return measure.call(this)
      }
      window.restorePeer = () => { Range.prototype.getBoundingClientRect = measure; box.remove() }
      document.querySelector('[data-transcript-find] input').select()
      return true
    })()`)
    try {
      page.insertText("Receipt withheld")
      await until(`(() => {
        const hit = [...CSS.highlights.get('mako-find-current')][0]
        if (hit?.toString() !== "Receipt withheld") return false
        const box = document.querySelector("#peer-scroll")
        const turn = hit.startContainer.parentElement.closest("[data-exchange]")
        const at = hit.getBoundingClientRect(), frame = box.getBoundingClientRect()
        return turn?.dataset.exchange === "peer" && turn.style.contentVisibility === "auto" &&
          turn.querySelector("details").open && at.height > 0 && at.top >= frame.top && at.bottom <= frame.bottom
      })()`, `${look}: the same peer message is open, visible and lit after scrolling`)
    } finally {
      await evaluate("window.restorePeer(), true")
    }

    // Escape closes the bar, the lights go out and the focus goes back.
    key("Escape")
    await until("document.querySelector('[data-transcript-find]') === null", `${look}: the bar closes`)
    assert.equal(await evaluate("(CSS.highlights.get('mako-find')?.size ?? 0) + (CSS.highlights.get('mako-find-current')?.size ?? 0)"), 0, "no match stays lit")
    console.log(`PASS (${look}): Escape closes the bar and puts its lights out`)

    // ⌘A in the output selects it all; a copy holds every line, drawn or not.
    const saved = clipboard.readText()
    try {
      clipboard.writeText("")
      await evaluate(`(${OUTPUT}).focus(), true`)
      key("A", [MAC ? "meta" : "control"])
      await until("!document.getSelection().isCollapsed", `${look}: the output selected`)
      page.copy()
      const deadline = Date.now() + 5_000
      while (clipboard.readText().length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 30))
      const copied = clipboard.readText()
      const lines = copied.split("\n")
      assert.equal(lines.length, LINES, `${look}: the copy holds all ${LINES} lines`)
      assert.match(lines[15_000], /case-15000\.test\.ts/, "line 15,000 among them")
      assert.match(lines.at(-1), new RegExp(`case-${LINES - 1}\\.test\\.ts`), "and the last")
      // A selection inside the drawn lines copies just those characters.
      const part = await evaluate(`(() => {
        const row = (${OUTPUT}).querySelector('[data-output-part]')
        const text = row.firstChild instanceof Text ? row.firstChild : row.querySelector('[data-tree-row]').firstChild
        const range = document.createRange(); range.setStart(text, 5); range.setEnd(text, 12)
        const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range)
        return range.toString()
      })()`)
      clipboard.writeText("")
      page.copy()
      while (clipboard.readText().length === 0 && Date.now() < deadline + 5_000) await new Promise((done) => setTimeout(done, 30))
      assert.equal(clipboard.readText(), part, `${look}: a short selection copies as it reads`)
    } finally {
      clipboard.writeText(saved)
    }
    console.log(`PASS (${look}): ${MAC ? "⌘A" : "Ctrl+A"} in the output and a copy hold all ${LINES.toLocaleString()} lines`)
    await evaluate("document.getSelection().removeAllRanges(), true")
    assert.equal(loops.count, loopsBefore, `${look}: no ResizeObserver loop from the windowed output or the find bar`)
  }
  // A matching label is in the window, but its body and its DOM row are both gone.
  await navigate(window, `${process.env.MAKO_UI_TEST_URL}?mock&app=long-thread&questions=240`)
  // The bridge starts before the desk has listed the Thread that open looks up.
  await until(`Promise.all([import('/src/dev/mock-long-thread.ts'), import('/src/state/acp-state.ts')])
    .then(([{ LONG_CONVERSATION: id }, { acpStore }]) => Boolean(acpStore.get().conversations[id]))`, "the long Thread listed")
  await evaluate(`(async () => {
    const { LONG_CONVERSATION: id } = await import('/src/dev/mock-long-thread.ts')
    const { acpStore } = await import('/src/state/acp-state.ts')
    const { acp } = await import('/src/state/acp.ts')
    const { personNow } = await import('/src/state/screen-origin.ts')
    window.coldFind = () => acpStore.get().conversations[id]
    acp.open(personNow(), id)
  })()`)
  await until("window.coldFind()?.hydrated", "the newest page")
  await evaluate(`import('/src/state/live-recovery.ts').then(({ loadLiveHistoryTo }) => loadLiveHistoryTo(window.coldFind().key, { blocks: 0, base: 0 }))`)
  // The opening sweep can run before the rest of the window arrives. Give the complete window its own sweep.
  await evaluate(`import('/src/state/live-residency.ts').then(({ watchLiveResidency }) => {
    window.stopColdFind = watchLiveResidency(undefined, 64 * 1024)
  })`)
  const target = "acp-request-10a90000-0219-4000-8000-000000000000"
  await until(`window.coldFind().releasedTurns?.some(turn => turn.id === "${target}")`, "question 220 released")
  await evaluate("window.stopColdFind()")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-exchange="${target}"]'))`), false)
  await evaluate("document.querySelector('[data-transcript-viewport]').focus(), true")
  findKey()
  await until("document.activeElement?.getAttribute('aria-label') === 'Find in conversation'", "cold Find focused")
  await page.insertText("(220)")
  await until(`(() => {
    const [hit] = CSS.highlights.get("mako-find-current") ?? []
    if (hit?.toString() !== "(220)" || hit.startContainer.parentElement.closest("[data-exchange]")?.dataset.exchange !== "${target}") return false
    const view = document.querySelector("[data-transcript-viewport]").getBoundingClientRect()
    const at = hit.getBoundingClientRect()
    return at.height > 0 && at.top >= view.top && at.bottom <= view.bottom
  })()`, "the exact prompt lit in the viewport")
  assert.ok(await evaluate("window.coldFind().releasedTurns.length > 200"), "Find leaves distant answers released")
  console.log("PASS: Find reaches an evicted prompt without loading every cold turn")
  guard.done()
  app.exit(0)
}
