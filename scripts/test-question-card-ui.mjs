import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * An agent's questions over the composer (`question-form.tsx`) and on the phone (`dock.tsx`), on the production
 * components and the mock bridge, from the keyboard alone on the desk (CDP's trusted keys):
 * - three questions as an agent words them ("The agent has 3 questions.", long technical answers, "(Recommended)" in an
 *   answer's words): the head names the harness, a tab per question, every answer a full-width row whose words wrap
 *   left-aligned, the recommendation a quiet tag while the agent hears its words as it wrote them, key caps with no
 *   edge;
 * - the answered state: a pick fills and ticks its row, ticks its tab and moves to the next question with no answer;
 *   ← brings the answered one back as it was; the own-words row takes its number key; the last answer gives Send the
 *   keys, and ⌘↩ sends;
 * - several answers to one question, one question alone, Later (Esc) and Decline;
 * - the phone's card: the tag, no outline on the picked answer, and how many are answered.
 * Each in the dark and the light theme. Pass a dev server's URL to use it; with none it serves its own. Screenshots go to
 * the printed directory, or to `MAKO_QUESTION_CARD_SHOTS`.
 */
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-question-card-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-question-card-ui", main: fileURLToPath(import.meta.url) }))
  const given = process.argv.slice(2).find((arg) => /^https?:/.test(arg))
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_QUESTION_CARD_ROOT: root, MAKO_QUESTION_CARD_URL: given ?? server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server?.close()
  }
  console.log(`Question card UI evidence: ${process.env.MAKO_QUESTION_CARD_SHOTS ?? join(root, "shots")}`)
}

const KEYS = {
  Escape: { code: "Escape", keyCode: 27 },
  Enter: { code: "Enter", keyCode: 13 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
}

const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_QUESTION_CARD_ROOT
  const shots = process.env.MAKO_QUESTION_CARD_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const base = process.env.MAKO_QUESTION_CARD_URL
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true } })
  atSize(window, 1280, 860)
  const page = window.webContents
  page.debugger.attach("1.3")
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code).catch((error) => {
    throw new Error(`${error.message}\n  in: ${code.slice(0, 300)}`)
  })
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what = code, ms = 20_000) => {
    const deadline = Date.now() + ms
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${what}${errors.length ? `; the page said: ${errors.join(" | ")}` : ""}`)
      }
      await pause(40)
    }
  }
  /** The card alone, with room around it, once nothing on it moves. */
  const shoot = async (name, selector) => {
    const end = Date.now() + 2000
    while (Date.now() < end && !(await evaluate("document.getAnimations().every((each) => each.playState !== 'running' || each.effect?.getComputedTiming().iterations === Infinity)"))) await pause(25)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate("document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach((button) => button.click()); true")
    await pause(200)
    const rect = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); const x = Math.max(0, Math.floor(r.x) - 16), y = Math.max(0, Math.floor(r.y) - 16); return { x, y, width: Math.min(innerWidth - x, Math.ceil(r.width) + 32), height: Math.min(innerHeight - y, Math.ceil(r.height) + 32) } })()`)
    await writeFile(join(shots, `${name}.png`), (await capturedPage(page, rect)).toPNG())
  }
  const press = async (key, { meta = false } = {}) => {
    const digit = /^[0-9]$/.test(key)
    const named = KEYS[key]
    const event = digit ? { key, code: `Digit${key}`, windowsVirtualKeyCode: 48 + Number(key), text: key } : { key, code: named.code, windowsVirtualKeyCode: named.keyCode }
    const modifiers = meta ? 4 : 0
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: digit ? "keyDown" : "rawKeyDown", modifiers, ...event })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...event, text: undefined })
  }
  const composer = "[data-composer] textarea"
  const send = async (text) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(composer)}))`, "the composer")
    await evaluate(`document.querySelector(${JSON.stringify(composer)}).focus(); true`)
    await page.debugger.sendCommand("Input.insertText", { text })
    await press("Enter")
  }
  const cardSelector = "[data-ask-card^='question:']"
  const card = `document.querySelector(${JSON.stringify(cardSelector)})`
  const steps = `${card}?.querySelector('[data-ask-steps]')?.dataset.askSteps`
  const answers = () => evaluate("window.mockPermissionAnswers.map((each) => each.response)")
  const checked = () => evaluate(`[...${card}.querySelectorAll('[data-question-option][aria-checked=true]')].map((node) => node.dataset.questionOption)`)
  const tabs = () => evaluate(`[...${card}.querySelectorAll('[data-question-tab]')].map((node) => [node.innerText.trim(), node.getAttribute('aria-selected') === 'true', node.hasAttribute('data-answered')])`)

  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false })

  for (const theme of ["dark", "light"]) {
    await navigate(window, `${base}?mock`)
    await evaluate(`localStorage.setItem("mako.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("mako.prefs.v1") ?? "{}"), theme: ${JSON.stringify(theme)} })); true`)
    await navigate(window, `${base}?mock`)
    await until("Array.isArray(window.mockPermissionAnswers)", "the mock bridge")
    const sent = (await answers()).length

    // 1. Three questions as an agent words them.
    await send("Ask me about the wake barrier")
    await until(`Boolean(${card})`, "the question card over the composer")
    await until(`${steps} === '1/3'`, "the first of three")
    assert.ok(await evaluate(`document.activeElement === ${card}`), "the card takes the keys from an empty composer as it arrives")
    assert.equal(await evaluate(`${card}.querySelector('[data-question-asker]').innerText`), "Claude Code asks 3 questions", "the head names who asks, not the agent's generic title")
    assert.equal(await evaluate(`Boolean(${card}.querySelector('.lucide-shield-question'))`), false, "no shield: a question isn't a security prompt")
    assert.deepEqual(await tabs(), [["Hold digests", true, false], ["Timeout", false, false], ["Scope", false, false]], "a tab per question, the first on screen")
    const rows = await evaluate(`[...${card}.querySelectorAll('[data-question-option]')].map((node) => { const r = node.getBoundingClientRect(), words = node.querySelector('span span').getBoundingClientRect(); return { width: Math.round(r.width), height: r.height, left: Math.round(words.left), align: getComputedStyle(node).textAlign, text: node.innerText, recommended: node.hasAttribute('data-recommended'), cap: getComputedStyle(node, '::before').boxShadow } })`)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].width, rows[1].width, "every answer is the list's full width")
    assert.equal(rows[0].left, rows[1].left, "the words of every answer start at one edge")
    assert.ok(["left", "start"].includes(rows[0].align), `an answer's words are left-aligned: ${rows[0].align}`)
    assert.ok(rows[0].height > 40, "a long answer wraps onto more lines")
    assert.ok(rows[0].recommended && !rows[0].text.includes("(Recommended)") && rows[0].text.trim().endsWith("Recommended"), `the recommendation is a tag, not its words: ${rows[0].text}`)
    assert.ok(rows.every((row) => row.cap === "none"), "the number keys are quiet caps with no edge")
    await shoot(`${theme}-1-three-questions`, cardSelector)
    await press("1")
    await until(`${steps} === '2/3'`, "a pick moving on to the next question")
    assert.deepEqual(await tabs(), [["Hold digests", false, true], ["Timeout", true, false], ["Scope", false, false]], "the answered question's tab is ticked")
    await shoot(`${theme}-2-second-of-three`, cardSelector)
    await press("ArrowLeft")
    await until(`${steps} === '1/3'`, "← back to the answered question")
    assert.equal((await checked()).length, 1, "its pick stands, filled and ticked")
    assert.match((await checked())[0], /^\(Recommended\) Structured waits/)
    await press("ArrowRight")
    await until(`${steps} === '2/3'`, "→ to the second")
    // The own-words row is the list's last, its number after the answers'.
    await press("4")
    await until(`document.activeElement?.matches('[data-question=timeout] [data-question-own] input')`, "4 taking the keys to the own-words row")
    await page.debugger.sendCommand("Input.insertText", { text: "45 minutes" })
    await press("Enter")
    await until(`${steps} === '3/3'`, "Enter in the own words moving on")
    assert.equal(await evaluate(`${card}.querySelector('[data-ask-send]').disabled`), true, "Send waits for every answer")
    await press("2")
    await until("document.activeElement?.matches('[data-ask-send]')", "the last answer giving Send the keys")
    assert.deepEqual(await tabs(), [["Hold digests", false, true], ["Timeout", false, true], ["Scope", true, true]], "every tab ticked")
    assert.equal(await evaluate(`${card}.querySelector('[data-ask-send]').hasAttribute('data-key-inverted')`), true, "Send is the card's one filled button")
    await shoot(`${theme}-3-all-answered`, cardSelector)
    await press("Enter", { meta: true })
    await until(`window.mockPermissionAnswers.length === ${sent + 1}`, "⌘↩ sending the answers")
    assert.deepEqual((await answers())[sent], { kind: "answers", answers: {
      hold: ["(Recommended) Structured waits (ask_question / approvals) + plain-text question detection on idle top-level Threads (with a hold timeout fallback)"],
      timeout: ["45 minutes"],
      scope: ["Every Thread, Fins included"],
    } }, "the agent hears its own words back, its mark included")
    await until(`!${card}`, "the answered card leaving")
    console.log(`PASS (${theme}): three questions: the harness named, tabs ticked as answered, full-width left-aligned answers, a quiet Recommended, ←/→, own words by number, ⌘↩`)

    // 2. Several answers to one question.
    await send("Ask me some questions about the retry change")
    await until(`${steps} === '1/4'`, "a form of four")
    assert.equal(await evaluate(`${card}.querySelector('[data-question-asker]').innerText`), "Before I change the retry logic", "an agent's own title that says more is kept")
    await press("1")
    await until(`${steps} === '2/4'`, "the first pick moving on")
    await press("1")
    await until(`${steps} === '3/4'`, "the second pick moving on")
    await press("1")
    await press("3")
    await pause(300)
    assert.equal(await evaluate(steps), "3/4", "a question of several answers waits for more")
    assert.deepEqual(await checked(), ["Unit tests", "Typecheck"], "1 and 3 both picked")
    assert.equal(await evaluate(`${card}.querySelector('[role=group][aria-labelledby]') !== null`), true, "several answers are a group of checkboxes")
    await shoot(`${theme}-4-several-answers`, cardSelector)
    // Later folds it without answering; Answer brings it back as it was; Decline answers nothing.
    await press("Escape")
    await until("Boolean(document.querySelector('[data-ask-later]'))", "Later folding the card")
    assert.ok(await evaluate(`document.activeElement?.matches(${JSON.stringify(composer)})`), "the composer has the keys again")
    await evaluate("document.querySelector('[data-ask-now]').click(); true")
    await until(`document.activeElement === ${card}`, "Answer bringing the card back")
    assert.equal(await evaluate(steps), "3/4", "where it was")
    await evaluate(`${card}.querySelector('[data-question-decline]').click(); true`)
    await until(`window.mockPermissionAnswers.length === ${sent + 2}`, "Decline answering")
    assert.deepEqual((await answers())[sent + 1], { kind: "choice", optionId: null }, "Decline answers nothing")
    await until(`!${card}`, "the declined card leaving")
    console.log(`PASS (${theme}): several answers to one question, Later and back, Decline`)

    // 3. One question.
    await send("Ask me one question")
    await until(`Boolean(${card})`, "the one question")
    assert.equal(await evaluate(`${card}.querySelectorAll('[data-question-tab]').length`), 0, "one question has no tabs")
    assert.equal(await evaluate(`${card}.querySelector('[data-question-asker]').innerText`), "Claude Code asks")
    assert.equal(await evaluate(`${card}.querySelector('[data-recommended] [data-recommended-tag]')?.innerText`), "Recommended")
    await press("1")
    await until("document.activeElement?.matches('[data-ask-send]')", "the pick giving Send the keys")
    await shoot(`${theme}-5-one-question`, cardSelector)
    await press("Enter", { meta: true })
    await until(`window.mockPermissionAnswers.length === ${sent + 3}`, "⌘↩ sending the one answer")
    assert.deepEqual((await answers())[sent + 2], { kind: "answers", answers: { port: ["5173 (Recommended)"] } })
    console.log(`PASS (${theme}): one question, picked and sent from the keyboard`)

    // 4. The phone.
    window.setContentSize(390, 844)
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await window.loadURL("about:blank")
    await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=questions&theme=${theme}&open=${APEX_THREAD}`)
    await until("Boolean(document.querySelector('.web-ask [role=radio]'))", "the phone's question card")
    const phone = "document.querySelector('.web-ask')"
    assert.match(await evaluate(`${phone}.querySelector('.web-ask-asker').innerText`), /asks 3 questions$/)
    const first = "document.querySelector('.web-ask [role=radio]')"
    assert.ok(!(await evaluate(`${first}.innerText`)).includes("(Recommended)") && (await evaluate(`Boolean(${first}.querySelector('.web-ask-recommended'))`)), "the phone tags the recommendation too")
    await evaluate(`${first}.click(); true`)
    await until(`${first}.getAttribute('aria-checked') === 'true'`, "a tap picking it")
    assert.equal(await evaluate(`getComputedStyle(${first}).boxShadow`), "none", "the picked answer is a deeper tone, not an outline")
    assert.match(await evaluate(`${phone}.querySelector('.web-ask-asker').innerText`), /· 1 answered$/, "the phone says how many are answered")
    assert.equal(await evaluate(`${phone}.querySelector('fieldset[data-answered] legend')?.innerText.trim()`), "Hold digests", "the answered question is ticked")
    assert.equal(await evaluate(`[...${phone}.querySelectorAll('button')].some((node) => node.innerText.trim() === 'Decline')`), true)
    await evaluate("document.activeElement?.blur(); true")
    await shoot(`${theme}-6-phone`, ".web-ask")
    console.log(`PASS (${theme}): the phone's card tags the recommendation, picks without an outline and counts what's answered`)
    window.setContentSize(1280, 860)
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false })
  }

  assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [], "the page said nothing wrong")
  app.exit(0)
}
