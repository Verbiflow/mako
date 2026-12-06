import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * What an agent asks, one question at a time over the composer (`ask-stepper.tsx`), on the production components and
 * the mock bridge, from the keyboard alone (CDP's trusted keys):
 * - a question form of four: "1 of 4", 1–9 pick an answer, a single-choice question moves on by itself, a
 *   multiple-choice one takes several, → steps, a typed answer, and ⌘↩ sends the answers the agent hears;
 * - Later (Esc) folds the card to a line and gives the composer its keys; Answer brings it back; Decline still
 *   answers nothing, as Cancel did;
 * - a command's approval: 1 allows once;
 * - the same form in the Inbox, its keys pressed there;
 * - a Fin's ask over its own composer and an agent's ask through Mako's tools, each answered with a number key.
 *
 * Pass a dev server's URL to use it; with none it serves its own. Screenshots go to the printed directory, or to
 * `MAKO_ASK_STEPS_SHOTS`.
 */
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-ask-steps-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-ask-steps-ui", main: fileURLToPath(import.meta.url) }))
  const given = process.argv.slice(2).find((arg) => /^https?:/.test(arg))
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_ASK_STEPS_ROOT: root, MAKO_ASK_STEPS_URL: given ?? server.resolvedUrls.local[0] }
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
  console.log(`Ask steps UI evidence: ${process.env.MAKO_ASK_STEPS_SHOTS ?? join(root, "shots")}`)
}

const KEYS = {
  Escape: { code: "Escape", keyCode: 27 },
  Enter: { code: "Enter", keyCode: 13 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_ASK_STEPS_ROOT
  const shots = process.env.MAKO_ASK_STEPS_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const base = process.env.MAKO_ASK_STEPS_URL
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true } })
  atSize(window, 1280, 860)
  const page = window.webContents
  page.debugger.attach("1.3")
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const shoot = async (name) => {
    const end = Date.now() + 2000
    while (Date.now() < end && !(await evaluate("document.getAnimations().every((each) => each.playState !== 'running' || each.effect?.getComputedTiming().iterations === Infinity)"))) await pause(25)
    await evaluate("document.fonts.ready.then(() => true)")
    // The fixture desk's own toasts (a plugin that didn't load) aren't what these pictures are of.
    await evaluate("document.querySelectorAll('[data-sonner-toast] [data-close-button]').forEach((button) => button.click()); true")
    await pause(260)
    await writeFile(join(shots, `${name}.png`), (await capturedPage(page)).toPNG())
  }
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
  /** A trusted key: a digit types its text, the rest by name; `meta` holds ⌘. */
  const press = async (key, { meta = false } = {}) => {
    const digit = /^[0-9]$/.test(key)
    const named = KEYS[key]
    const event = digit
      ? { key, code: `Digit${key}`, windowsVirtualKeyCode: 48 + Number(key), text: key }
      : { key, code: named?.code ?? `Key${key.toUpperCase()}`, windowsVirtualKeyCode: named?.keyCode ?? key.toUpperCase().charCodeAt(0) }
    if (!digit && !named) event.text = key
    const modifiers = meta ? 4 : 0
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: digit || !named ? "keyDown" : "rawKeyDown", modifiers, ...event })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", modifiers, ...event, text: undefined })
  }
  const composer = "[data-composer] textarea"
  const send = async (text) => {
    await until(`Boolean(document.querySelector(${JSON.stringify(composer)}))`, "the composer")
    await evaluate(`document.querySelector(${JSON.stringify(composer)}).focus(); true`)
    await page.debugger.sendCommand("Input.insertText", { text })
    await press("Enter")
  }
  const card = "document.querySelector('[data-ask-card^=\"question:\"]')"
  const steps = `${card}?.querySelector('[data-ask-steps]')?.dataset.askSteps`
  const answers = () => evaluate("window.mockPermissionAnswers.map((each) => each.response)")
  const pressed = (question) => evaluate(`[...document.querySelectorAll('[data-question=${JSON.stringify(question)}] [aria-checked=true]')].map((node) => node.dataset.questionOption)`)

  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false })

  // 1. The question form, from the keyboard.
  await navigate(window, `${base}?mock`)
  await send("Ask me some questions about the retry change")
  await until(`Boolean(${card})`, "the question card over the composer")
  await until(`${steps} === '1/4'`, "1 of 4")
  assert.ok(await evaluate(`document.activeElement === ${card}`), "the card takes the keys from an empty composer as it arrives")
  assert.equal(await evaluate(`${card}.querySelector('[data-ask-send]').disabled`), true, "nothing to send before the answers")
  assert.deepEqual(await evaluate(`[...${card}.querySelectorAll('[data-ask-choice]')].map((node) => [node.dataset.askChoice, node.innerText.trim().split("\\n")])`), [["1", ["Only the retry module", "src/net/retry.ts and its test"]], ["2", ["Every caller", "The webhooks and the sync job too"]]], "each answer has its number, and its words and what it means are its own")
  await shoot("1-question-1-of-4")
  await press("1")
  await until(`${steps} === '2/4'`, "a single-choice pick moving on by itself")
  await press("1")
  await until(`${steps} === '3/4'`, "the second pick moving on")
  await press("1")
  await press("3")
  await pause(300)
  assert.equal(await evaluate(steps), "3/4", "a question of several answers waits for more")
  assert.deepEqual(await pressed("checks"), ["Unit tests", "Typecheck"], "1 and 3 both picked")
  await shoot("2-question-3-of-4-several")
  await press("ArrowLeft")
  await until(`${steps} === '2/4'`, "← back a question")
  assert.deepEqual(await pressed("backoff"), ["Exponential"], "its answer kept")
  await press("ArrowRight")
  await press("ArrowRight")
  await until(`${steps} === '4/4'`, "→ to the last question")
  await until(`document.activeElement?.matches('[data-question=name] input')`, "the typed question taking the keys")
  await page.debugger.sendCommand("Input.insertText", { text: "retry-backoff" })
  await shoot("3-question-4-of-4-typed")
  await press("Enter")
  await until("document.activeElement?.matches('[data-ask-send]')", "Enter on the last question moving to Send")
  assert.equal(await evaluate(`${card}.querySelector('[data-ask-send]').disabled`), false, "Send ready once every question is answered")
  assert.equal(await evaluate(`${card}.querySelector('[data-ask-send]').textContent.trim()`), "Send answers", "Send's words stay its own; ⌘↩ is drawn beside them")
  await shoot("4-question-send")
  await press("Enter", { meta: true })
  await until("window.mockPermissionAnswers.length === 1", "⌘↩ sending the answers")
  assert.deepEqual((await answers())[0], { kind: "answers", answers: { scope: ["Only the retry module"], backoff: ["Exponential"], checks: ["Unit tests", "Typecheck"], name: ["retry-backoff"] } })
  await until(`!${card}`, "the answered card leaving")
  await until("document.body.innerText.includes('Thanks. Going with Only the retry module')", "the agent hearing the answers")
  console.log("PASS: a question form a question at a time: 1–9, moving on by itself, several answers, ←/→, a typed answer, ⌘↩")

  // 2. Later folds it; Answer brings it back; Decline still answers nothing.
  await send("Ask me some questions again")
  await until(`Boolean(${card})`, "a second question card")
  await press("Escape")
  await until("Boolean(document.querySelector('[data-ask-later]'))", "Later folding the card to a line")
  assert.ok(await evaluate(`document.activeElement?.matches(${JSON.stringify(composer)})`), "the composer has the keys again")
  assert.equal((await answers()).length, 1, "Later answers nothing")
  await shoot("5-later")
  await evaluate("document.querySelector('[data-ask-now]').click(); true")
  await until(`document.activeElement === ${card}`, "Answer bringing the card back with the keys")
  await evaluate(`[...${card}.querySelectorAll('button')].find((node) => node.innerText.trim() === 'Decline').click(); true`)
  await until("window.mockPermissionAnswers.length === 2", "Decline answering")
  assert.deepEqual((await answers())[1], { kind: "choice", optionId: null }, "Decline answers nothing, as Cancel did")
  console.log("PASS: Later folds the card and frees the composer, Answer brings it back, Decline still answers nothing")

  // 3. A command's approval: 1 allows it once.
  await send("Ask before running the suite")
  await until("Boolean(document.querySelector('[data-permission]'))", "the approval card")
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-permission] [data-ask-choice]')].map((node) => [node.dataset.askChoice, node.innerText.trim(), getComputedStyle(node).borderTopWidth])"), [["1", "Allow once", "0px"], ["2", "Always allow", "0px"], ["3", "Deny", "0px"]], "numbered, worded, and filled rather than outlined")
  await shoot("6-approval")
  await press("1")
  await until("window.mockPermissionAnswers.length === 3", "1 answering the approval")
  assert.deepEqual((await answers())[2], { kind: "choice", optionId: "allow" })
  console.log("PASS: an approval answered with its number key")

  // 4. The Inbox: the same form, its keys pressed there.
  await send("Ask me some questions for the Inbox")
  await until(`Boolean(${card})`, "the third question card")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-kind=approval]'))", "the question in the Inbox")
  assert.match(await evaluate("document.querySelector('[data-inbox-kind=approval]').innerText"), /4 questions/, "the row says how many questions before it's selected")
  await evaluate("document.querySelector('[data-inbox-kind=approval]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-questions] [data-ask-steps=\"1/4\"]'))", "1 of 4 in the Inbox")
  await evaluate("document.querySelector('[data-inbox-kind=approval]').focus(); true")
  await press("2")
  await until("Boolean(document.querySelector('[data-inbox-questions] [data-ask-steps=\"2/4\"]'))", "2 picking Every caller and moving on")
  await press("3")
  await until("Boolean(document.querySelector('[data-inbox-questions] [data-ask-steps=\"3/4\"]'))", "3 picking Fixed")
  await press("2")
  await press("ArrowRight")
  await until("Boolean(document.querySelector('[data-inbox-questions] [data-ask-steps=\"4/4\"]'))", "→ in the Inbox")
  await evaluate("document.querySelector('[data-inbox-questions] [data-question=name] input').focus(); true")
  await page.debugger.sendCommand("Input.insertText", { text: "lint-only" })
  await shoot("7-inbox-questions")
  await press("Enter", { meta: true })
  await until("window.mockPermissionAnswers.length === 4", "⌘↩ in the Inbox")
  assert.deepEqual((await answers())[3], { kind: "answers", answers: { scope: ["Every caller"], backoff: ["Fixed"], checks: ["Lint"], name: ["lint-only"] } })
  await until("!document.querySelector('[data-inbox-kind=approval]')", "the answered question leaving the Inbox")
  console.log("PASS: the Inbox answers a question form a question at a time, from the keyboard")

  // 5. A Fin's ask over its own composer: 2 picks Friendly.
  await navigate(window, `${base}?mock&app=apex`)
  const row = "[...document.querySelectorAll('[data-asking-fin]')].find((node) => node.innerText.startsWith('Quiet-hours'))"
  // The rail folds an Apex's Fins until asked; its fold opens them.
  await until("Boolean(document.querySelector('[data-apex-fold]'))", "the Apex's row")
  await evaluate("document.querySelector('[data-apex-fold][aria-expanded=false]')?.click(); true")
  await until(`Boolean(${row})`, "the asking Fin's rail row")
  await evaluate(`${row}.click(); true`)
  await until("Boolean(document.querySelector('[data-own-asks]'))", "the Fin's ask over its composer")
  await evaluate("document.querySelector('[data-own-asks]').focus(); true")
  await shoot("8-fin-ask")
  await press("2")
  await until("window.apexScene.responds().some((answer) => answer.option === 1)", "2 answering Friendly through the Apex")
  console.log("PASS: a Fin's ask answered with its number key")

  // 6. An agent's ask through Mako's tools, as a card over the composer: 2 keeps the Thread here.
  await navigate(window, `${base}?mock&app=apex&ask=move`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((node) => node.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((node) => node.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('[data-agent-ask=move]'))", "the agent's ask")
  await evaluate("document.querySelector('[data-agent-ask=move]').focus(); true")
  await shoot("9-agent-ask")
  await press("2")
  await until("window.apexScene.agentAsks().some((answer) => answer.allow === false)", "2 keeping the Thread here")
  console.log("PASS: an agent's ask through Mako's tools answered with its number key")

  assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [], "the page said nothing wrong")
  app.exit(0)
}
