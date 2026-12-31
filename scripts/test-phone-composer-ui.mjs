import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, press, wheelIntoView, withMotion } from "./lib/test-window.mjs"

/**
 * The phone's live Session through its production pieces (`LiveSession`, the dock, the composer) on the mock bridge
 * (`src/dev/phone-composer-check.tsx`), at an iPhone's size with trusted touch input:
 *
 * - The mic held stops listening when the finger lifts; tapped, it listens on.
 * - Listening redraws nothing while no words arrive: the meter's samples don't render the composer.
 * - The Queue/Steer choice closes when it's no longer offered, and a later working turn doesn't open it again.
 * - An answer's words can be selected; a long press beside them still offers Copy answer and Fork, the desk's words.
 * - "Switched to" lines come from the Session's record, so a reload draws the same ones.
 * - The queue's actions, the steps line and the edit's Cancel are 44 px targets.
 * - The queue's count is said once, by the queue; a phone's transcript keeps no rail of turns, nor a gutter for one.
 * - The model and its effort are one chip in the control row ("GPT-5.6 Sol High"), the access in words under the box
 *   (Full access in the caution hue), both opening
 *   one sheet: the harness's models, the chosen one's effort levels and nothing for a model without, the access as its
 *   last row. A choice made there goes with the next message; an access change the owner refuses says why. A flick
 *   down closes it.
 * - A large file attached is on its way at once, and Send holds the message with it: it says when the computer is off or
 *   full, one failed file is tried again alone, and the message goes once it's there. Taken back, both are in the field.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument; `--port` serves the page
 * on that port (default: any free one). `MAKO_PHONE_PART=files` or `new` runs that part alone.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void checkPhone().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const args = process.argv.slice(2)
  const portAt = args.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(args.splice(portAt, 2)[1])
  const root = testScratch("mako-phone-composer-ui-")
  const evidence = args[0] ? resolve(args[0]) : root
  await mkdir(evidence, { recursive: true })
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port, strictPort: port !== 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-phone-composer-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_PHONE_ROOT: root, MAKO_PHONE_EVIDENCE: evidence, MAKO_PHONE_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkPhone() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_PHONE_ROOT
  const evidence = process.env.MAKO_PHONE_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => app.exit(1), 180_000)
  const window = new BrowserWindow({ width: 393, height: 852, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 393, 852)
  const page = window.webContents
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = (count = 2) => evaluate(`new Promise(resolve => { let left = ${count}; const step = () => --left > 0 ? requestAnimationFrame(step) : resolve(true); requestAnimationFrame(step) })`)
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const until = async (code, label = code) => {
    const deadline = Date.now() + 10_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out: ${label}`)
      }
      await wait(30)
    }
  }
  /** Every finite animation on the page finished, or 800 ms gone. */
  const settled = async () => {
    await frames(3)
    await evaluate("Promise.race([Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => undefined))), new Promise(done => setTimeout(done, 800))]).then(() => true)")
  }
  const capture = async (name) => {
    await settled()
    await writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
  }
  const centre = (selector) => evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { width: r.width, height: r.height } })()`)
  /** A touch event; `at` (ms since 1970) is when the finger made it, the event's `timeStamp` as a phone stamps it. */
  const touch = (type, point, at) => page.debugger.sendCommand("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [], ...(at !== undefined && { timestamp: at / 1000 }) })
  /**
   * A finger on `point`, held `held` of the page's frames (48 is 800 ms at 60 Hz) or until `until` (a page expression)
   * holds, then lifted, each touch stamped with the finger's own time as the flick's are: a runner busy as the press
   * lands handles the lift late, which isn't how long the finger stayed.
   */
  const hold = async (point, { held, until: done }) => {
    const down = Date.now()
    await touch("touchStart", point, down)
    if (done) await until(done, `held until ${done}`)
    else await frames(held)
    await touch("touchEnd", undefined, done ? Date.now() : down + (held * 1000) / 60)
    await frames(2)
  }
  /** Empties the composer's field, as deleting its words would. */
  const clear = async () => {
    await evaluate(`(() => { const field = document.querySelector('.web-composer-input'); const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(field, ''); field.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
    await until("document.querySelector('.web-composer-input').value === ''", "an empty field")
  }
  /** Back to the newest turn, as the way back does. */
  const toEnd = async () => {
    await evaluate("(() => { const scroller = document.querySelector('[aria-label=\"Conversation transcript\"]'); scroller.scrollTop = scroller.scrollHeight; return true })()")
    await until("(() => { const scroller = document.querySelector('[aria-label=\"Conversation transcript\"]'); return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1 })()", "the transcript at its end")
    await settled()
  }
  const typeText = (text) => page.debugger.sendCommand("Input.insertText", { text })
  /** Each page starts from the fixture's own record: no choice kept by the one before. */
  const fresh = async () => {
    if ((await evaluate("location.protocol")) === "http:") await evaluate("localStorage.clear(), true")
  }
  const phone = async (theme, scene = "") => {
    await fresh()
    await navigate(window, `${new URL("scripts/phone-composer.html", process.env.MAKO_PHONE_URL).href}?theme=${theme}${scene}`)
    await until("document.querySelectorAll('[data-answer]').length >= 3 && Boolean(document.querySelector('.web-composer-input'))", "the phone's transcript and composer")
    await evaluate("document.fonts.ready.then(() => true)")
  }

  const sheet = '[role="dialog"][aria-label="Model and access"]'
  /**
   * The chip as it reads: the model and its effort, as the desktop's composer reads them, and whether the access on the
   * status line under the box is the caution-coloured full access.
   */
  const chip = () => evaluate(`(() => {
    const chip = document.querySelector('[data-thread-chip="settings"]')
    const words = chip.querySelector('.truncate')
    const access = document.querySelector('[data-composer-status] [data-thread-chip="access"]')
    return { model: words.textContent, effort: chip.querySelector('.web-settings-chip-effort')?.textContent ?? null, risky: access?.dataset.access === 'full' && Boolean(access.querySelector('[data-risky-mark]')), cut: words.scrollWidth > words.clientWidth, spoken: chip.getAttribute('aria-label'), access: access?.textContent ?? null }
  })()`)
  /** The effort levels the sheet offers, and the one chosen. */
  const efforts = () => evaluate(`(() => {
    const row = document.querySelector('${sheet} [data-effort]')
    if (!row) return null
    return { kind: row.dataset.effort, values: [...row.querySelectorAll('[role="radio"]')].map(node => node.dataset.value), chosen: row.querySelector('[aria-checked="true"]')?.dataset.value ?? null, note: row.querySelector('.web-settings-effort-note')?.textContent ?? null }
  })()`)
  /**
   * A tap on what `selector` names, once what's moving has come to rest, as a finger would aim, failing if it moved
   * between aim and tap (`press` in `lib/test-window.mjs`); `holdFrames` keeps the finger down that many frames.
   */
  const tap = async (selector, holdFrames = 0) => {
    await settled()
    await press(page, selector, { touch: true, holdFrames })
    await frames(2)
  }
  const focusDraft = () => evaluate("(() => { const field = document.querySelector('.web-composer-input'); field.focus({ preventScroll: true }); field.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); return true })()")
  const openSheet = async () => {
    await focusDraft()
    await tap('[data-thread-chip="settings"]')
    await until(`Boolean(document.querySelector('${sheet}'))`, "the settings sheet")
    await settled()
  }
  /**
   * A finger flicked down from the sheet's top: 240 px in 84 ms, each event stamped when the finger made it. A runner
   * that stalls between two sends no longer slows the flick: the sheet reads the finger's time, not the page's.
   */
  const flickDown = async () => {
    await settled()
    const from = await centre(`${sheet} .web-settings-head`)
    const began = Date.now()
    await touch("touchStart", from, began)
    for (let step = 1; step <= 6; step += 1) {
      await wait(14)
      await touch("touchMove", { x: from.x, y: from.y + step * 40 }, began + step * 14)
    }
    await touch("touchEnd", undefined, began + 6 * 14)
    await until(`!document.querySelector('${sheet}')`, "the sheet closing on a flick")
  }

  /**
   * A Thread's status line while the field has the on-screen keyboard up: folded away, the transcript keeping its 44 px,
   * and back as the field lets go. The page says the keyboard is up as `useKeyboardInset` does (`data-keyboard`); a
   * test's window has no on-screen keyboard to raise.
   */
  const checkFold = async () => {
    await phone("dark")
    const status = "document.querySelector('.web-composer > [data-composer-status]')"
    const height = () => evaluate(`Math.round(${status}.getBoundingClientRect().height)`)
    assert.equal(await height(), 44, "the status line at rest")
    // A hidden test window holds its focus events until it's shown: the field's focus is said as the browser says it.
    await evaluate(`(() => { document.documentElement.setAttribute('data-keyboard', ''); const field = document.querySelector('.web-composer-input'); field.focus({ preventScroll: true }); field.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); return true })()`)
    await until(`Math.round(${status}.getBoundingClientRect().height) === 0 && getComputedStyle(${status}).opacity === '0'`, "the status line folded under the keyboard")
    await capture("composer-keyboard-iphone-dark.png")
    const draft = "Check the retry budget and preserve the pending payment. ".repeat(12)
    await evaluate("document.documentElement.style.setProperty('--app-height', '460px'), true")
    await typeText(draft)
    await until(`document.querySelector('.web-composer-input').value === ${JSON.stringify(draft)}`, "the long draft stays whole")
    const field = await box(".web-composer-input")
    assert.ok(field.height >= 44 && field.height <= 84, "long draft scrolls within the visible screen")
    await evaluate("document.documentElement.style.removeProperty('--app-height'), true")
    await clear()
    await evaluate("(() => { const field = document.querySelector('.web-composer-input'); field.blur(); field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); document.documentElement.removeAttribute('data-keyboard'); return true })()")
    await until(`Math.round(${status}.getBoundingClientRect().height) === 44`, "the status line back as the field lets go")
    await focusDraft()
    assert.notEqual(await evaluate(`getComputedStyle(${status}).transitionDuration`), "0s", "the focused composer can fold the status line")
    // Under reduced motion it goes and comes at once.
    await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] })
    assert.ok((await evaluate(`getComputedStyle(${status}).transitionDuration`)).split(",").every((each) => each.trim() === "0s"), "no transition under reduced motion")
    await evaluate(`(() => { document.documentElement.setAttribute('data-keyboard', ''); const field = document.querySelector('.web-composer-input'); field.focus({ preventScroll: true }); field.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); return true })()`)
    assert.equal(await height(), 0, "folded at once under reduced motion")
    await evaluate("(() => { const field = document.querySelector('.web-composer-input'); field.blur(); field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); document.documentElement.removeAttribute('data-keyboard'); return true })()")
    await page.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] })
    console.log("Fold: a Thread's status line folds while the keyboard is up and comes back on blur; at once under reduced motion")
  }

  /** The one chip and its sheet, on Codex (every model with effort) and on Grok (ending on a model without). */
  const checkSettings = async () => {
    // The bar keeps what a thumb needs: add, mention, the responder chip, the mic and send.
    await phone("dark", "&mode=before")
    const idle = await box(".web-composer")
    assert.ok(idle.height <= 64, "one line at rest")
    for (const selector of ["[data-add-files]", ".web-composer-mic", '[data-thread-chip="access"]']) {
      const size = await box(selector)
      assert.ok(size.width >= 44 && size.height >= 44, selector + " has a thumb target at rest")
    }
    await focusDraft()
    const bar = await evaluate("[...document.querySelector('.web-composer-bar').querySelectorAll('button')].filter(node => node.offsetParent).map(node => node.dataset.threadChip ? 'chip' : node.dataset.sendAction ? 'send' : node.getAttribute('aria-label'))")
    assert.deepEqual(bar, ["Add photos or files", "Mention a model or harness", "chip", "Dictate", "send"], `the composer's bar: ${JSON.stringify(bar)}`)
    let read = await chip()
    assert.deepEqual([read.model, read.effort, read.risky, read.cut], ["GPT-5.6 Sol", "High", false, false], `the chip reads the model and its effort, whole: ${JSON.stringify(read)}`)
    assert.equal(read.access, "Ask before acting", "the access in words on the status line under the box")
    // The desktop's composer (`composer-frame.tsx`): one framed box holding the field and one control row, then the
    // status line under it, the send the desktop's own sea square.
    const frame = await evaluate(`(() => {
      const box = document.querySelector('.web-composer .composer-box')
      const status = document.querySelector('.web-composer [data-composer-status]')
      return { box: Boolean(box), field: Boolean(box?.querySelector('.web-composer-input')), controls: Boolean(box?.querySelector('[data-composer-controls] [data-send-action]')), statusUnder: Boolean(status) && box.compareDocumentPosition(status) === Node.DOCUMENT_POSITION_FOLLOWING && !box.contains(status), send: Boolean(document.querySelector('[data-send-action].composer-send')), corners: getComputedStyle(box).borderRadius }
    })()`)
    assert.deepEqual(frame, { box: true, field: true, controls: true, statusUnder: true, send: true, corners: "0px" }, `the desktop's composer frame: ${JSON.stringify(frame)}`)
    const accessReach = await evaluate(`(() => { const node = document.querySelector('[data-thread-chip="access"]'); const r = node.getBoundingClientRect(); const x = r.left + r.width / 2; return r.height >= 44 && [r.top + 1, r.bottom - 1].every(y => node.contains(document.elementFromPoint(x, y))) })()`)
    assert.ok(accessReach, "the access takes a touch 44 px tall")
    assert.equal(read.spoken, "Model and access: GPT-5.6 Sol, High reasoning, Ask before acting")
    const reach = await evaluate(`(() => { const chip = document.querySelector('[data-thread-chip="settings"]'); const r = chip.getBoundingClientRect(); const x = r.left + r.width / 2; return [r.top - 3, r.bottom + 3].every(y => chip.contains(document.elementFromPoint(x, y))) })()`)
    assert.ok(reach, "the chip takes a touch 44 px tall")
    await evaluate("document.activeElement?.blur(), true")
    await capture("composer-iphone-dark.png")

    await phone("dark")
    read = await chip()
    assert.deepEqual([read.model, read.effort, read.risky, read.access], ["GPT-5.6 Sol", "High", true, "Full access"], `under Full access the status line says so in the caution hue: ${JSON.stringify(read)}`)
    assert.equal(await evaluate(`document.querySelector('[data-thread-chip="access"]').dataset.access`), "full", "full access is the one the status line colours")
    // Pressed, the access opens the one sheet with its row already open.
    await tap('[data-thread-chip="access"]')
    await until(`document.querySelector('${sheet} [data-access-row]')?.getAttribute('aria-expanded') === 'true'`, "the sheet opened at the access")
    await flickDown()
    await evaluate("document.activeElement?.blur(), true")
    await capture("composer-full-access-iphone-dark.png")

    // The sheet: Codex's models, the chosen one's levels, the access as its last row.
    await openSheet()
    assert.deepEqual(await efforts(), { kind: "choose", values: ["low", "medium", "high", "xhigh", "max", "ultra"], chosen: "high", note: null }, "GPT-5.6 Sol's levels")
    assert.equal(await evaluate(`document.querySelector('${sheet} [aria-checked="true"][data-model]')?.dataset.model`), "gpt-5.6-sol")
    for (const target of ['[data-model]', '[data-effort] [role="radiogroup"]', '[data-access-row]']) {
      const size = await box(`${sheet} ${target}`)
      assert.ok(size.height >= 44, `${target} is ${size.height} px tall`)
    }
    // A segment takes a touch anywhere on the track's height, its inset around the thumb included.
    const segmentReach = await evaluate(`(() => { const track = document.querySelector('${sheet} [data-effort] [role="radiogroup"]'); const r = track.getBoundingClientRect(); const segment = track.querySelector('[data-value="low"]').getBoundingClientRect(); const x = segment.left + segment.width / 2; return [r.top + 1, r.bottom - 1].every(y => document.elementFromPoint(x, y)?.dataset.value === 'low') })()`)
    assert.ok(segmentReach, "an effort segment takes a touch the track's full 44 px")
    await capture("sheet-iphone-dark.png")

    // Another model: its own levels, at once, and the chip follows; then a level of its own.
    await tap(`${sheet} [data-model="gpt-5.6-luna"]`)
    await until(`document.querySelector('${sheet} [data-effort] [role="radio"]:last-child')?.dataset.value === 'medium'`, "GPT-5.6 Luna's levels")
    assert.deepEqual((await efforts()).values, ["low", "medium"], "only the levels GPT-5.6 Luna offers")
    await tap(`${sheet} [data-effort] [data-value="medium"]`)
    await until(`document.querySelector('${sheet} [data-effort] [aria-checked="true"]')?.dataset.value === 'medium'`, "Medium chosen")
    read = await chip()
    assert.deepEqual([read.model, read.effort], ["GPT-5.6 Luna", "Medium"], `the chip follows the sheet: ${JSON.stringify(read)}`)

    // The access: one row saying what it allows; tapped, the other levels open under it.
    assert.match(await evaluate(`document.querySelector('${sheet} [data-access-row]').textContent`), /Full access.*Nothing waits for approval/)
    await tap(`${sheet} [data-access-row]`)
    await until(`document.querySelector('${sheet} [data-access-row]').getAttribute('aria-expanded') === 'true'`, "the access opened")
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('${sheet} [data-access-mode]')].map(node => node.dataset.accessMode)`), ["read-only", "auto"])
    await capture("sheet-access-iphone-dark.png")
    await tap(`${sheet} [data-access-mode="auto"]`)
    await until("document.querySelector('[data-thread-chip=\"access\"]')?.dataset.access !== 'full'", "the status line's caution gone with Full access")
    assert.match(await evaluate(`document.querySelector('${sheet} [data-access-row]').textContent`), /^Ask before acting/)

    // Refused by the owner, the access stays where the Session is and says why.
    await evaluate("window.phoneCheck.refuseAccess('This session keeps the access it started with.'), true")
    await tap(`${sheet} [data-access-row]`)
    await until(`document.querySelector('${sheet} [data-access-row]').getAttribute('aria-expanded') === 'true'`, "the access opened again")
    await tap(`${sheet} [data-access-mode="full-access"]`)
    await until("[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.textContent.includes('Not switched to Full access') && node.textContent.includes('keeps the access it started with'))", "the refusal, saying why")
    assert.equal((await chip()).risky, false, "a refused change leaves the chip where the Session is")
    await evaluate("window.phoneCheck.refuseAccess(undefined), true")

    // A flick down closes it; the next message goes with what was chosen.
    await flickDown()
    await evaluate("document.querySelector('.web-composer-input').focus(), true")
    // A mention names another harness and model without changing what the sheet chose.
    await typeText("Compare harness:claude and @astra")
    await until("document.querySelector('[data-model-menu] [role=option]')?.textContent.includes('GPT-6 Astra')", "the matching model")
    await tap('[data-model-menu] [role=option]')
    await until("document.querySelectorAll('[data-model-reference]').length === 2", "both mention chips")
    assert.equal(await evaluate("window.phoneCheck.sent.length"), 0, "a mention alone sends nothing")
    await tap('[data-send-action="send"]')
    await until("window.phoneCheck.sent.length === 1", "the next message sent")
    const [message] = await evaluate("window.phoneCheck.sent")
    assert.equal(message.text, "Compare harness:claude and model:codex/gpt-6-astra")
    assert.deepEqual([message.tuning?.model, message.tuning?.options?.effort], ["gpt-5.6-luna", "medium"], `the next message goes with the sheet's choice: ${JSON.stringify(message)}`)
    console.log(`Settings: one chip (${read.model} ${read.effort}), the levels each model offers, sent with the next message`)

    // Grok, its last model without effort: no suffix, and the sheet says so where the levels were.
    await phone("dark", "&harness=grok")
    read = await chip()
    assert.deepEqual([read.model, read.effort, read.risky], ["Grok 4.6", null, false], `a model without effort reads as itself: ${JSON.stringify(read)}`)
    await openSheet()
    assert.deepEqual(await efforts(), { kind: "absent", values: [], chosen: null, note: "Grok 4.6 has no effort setting" })
    await capture("no-effort-iphone-dark.png")
    await tap(`${sheet} [data-model="grok-4.7"]`)
    await until(`document.querySelector('${sheet} [data-effort]')?.dataset.effort === 'choose'`, "Grok 4.7's levels")
    assert.deepEqual((await efforts()).values, ["low", "high"], "only the levels Grok 4.7 offers")
    console.log("Settings: a model without effort has no control and no suffix")

    // The same four, light.
    await phone("light", "&mode=before")
    await evaluate("document.activeElement?.blur(), true")
    await capture("composer-iphone-light.png")
    await phone("light")
    await evaluate("document.activeElement?.blur(), true")
    await capture("composer-full-access-iphone-light.png")
    await openSheet()
    await capture("sheet-iphone-light.png")
    await tap(`${sheet} [data-access-row]`)
    await until(`document.querySelector('${sheet} [data-access-row]').getAttribute('aria-expanded') === 'true'`, "the access opened")
    await capture("sheet-access-iphone-light.png")
    await phone("light", "&harness=grok")
    await openSheet()
    await capture("no-effort-iphone-light.png")
  }

  // A page first: emulating a window that has drawn nothing yet crashes Electron.
  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 393, height: 852, deviceScaleFactor: 3, mobile: true })
  await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 })

  /** 10. A large file: on its way from the pick, held with its message, refused in words, tried again, taken back. */
  const receiving = (change) => evaluate(`window.phoneCheck.receiving(${JSON.stringify(change)}), true`)
  const pick = (name, bytes, type = "video/quicktime") => evaluate(`(() => {
    const input = document.querySelector('.web-composer input[type=file]')
    const carried = new DataTransfer()
    carried.items.add(new File([crypto.getRandomValues(new Uint8Array(65536)), new Uint8Array(${bytes})], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }))
    input.files = carried.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)

  /**
   * New, its message handled by an Apex: once it went, to the Apex or to the new Thread the person asked for instead, the
   * next New opens empty, here and after a reload; one that didn't go keeps its words and its file.
   */
  async function checkRouted() {
    const task = "Retry the webhook charges that failed overnight"
    const page = `${new URL("scripts/phone-composer.html", process.env.MAKO_PHONE_URL).href}?theme=dark&start`
    const drawn = () => evaluate("({ words: document.querySelector('.web-composer-input').value, files: [...document.querySelectorAll('.web-composer [data-file]')].map(node => node.dataset.file) })")
    const offered = async (name, bytes, type) => {
      await pick(name, bytes, type)
      await until(`document.querySelector('.web-composer [data-file="${name}"]')`, `${name} attached`)
      await evaluate("document.querySelector('.web-composer-input').focus(), true")
      await typeText(task)
      await until("!document.querySelector('.web-composer [data-send-action]').disabled", "New can start")
      await evaluate("document.querySelector('.web-composer [data-send-action]').click(), true")
      await until("document.querySelector('[data-web-route-to]')", "the Apex offered")
      assert.deepEqual(await drawn(), { words: task, files: [name] }, "the words and the file wait in the field for the answer")
    }
    const again = async (count, what) => {
      await until(`window.phoneCheck.started.length === ${count} && !document.querySelector('.web-composer')`, what)
      await evaluate("window.phoneCheck.startAgain(), true")
      await until("document.querySelector('.web-composer-input')", "New again")
      await frames(4)
      assert.deepEqual(await drawn(), { words: "", files: [] }, `${what}: the next New is empty`)
    }
    const to = '[data-web-route-to="Payments"]'
    await fresh()
    await navigate(window, page)
    await until("document.querySelector('.web-composer-input')", "New")
    await offered("charge.png", 512, "image/png")
    await evaluate("window.phoneCheck.refuseMessages('Payments is restarting'), true")
    await evaluate(`document.querySelector('${to}').click(), true`)
    await until("document.body.textContent.includes('Payments is restarting')", "why it didn't go")
    assert.deepEqual(await drawn(), { words: task, files: ["charge.png"] }, "one that didn't go keeps its words and its file")
    await evaluate("window.phoneCheck.refuseMessages(undefined), true")
    await evaluate("document.querySelector('.web-composer [data-send-action]').click(), true")
    await until(`document.querySelector('${to}')`, "the Apex offered again")
    await evaluate(`document.querySelector('${to}').click(), true`)
    await again(1, "sent to the Apex")
    await offered("webhook.png", 512, "image/png")
    await evaluate("document.querySelector('[data-web-route-new]').click(), true")
    await again(2, "started as a new Thread")
    await offered("charges.mov", 4 * 1024 * 1024)
    await evaluate(`document.querySelector('${to}').click(), true`)
    await again(3, "a large file sent to the Apex")
    assert.deepEqual(await evaluate("window.phoneCheck.started"), ["Payments", "New Thread", "Payments"])
    await navigate(window, page)
    await until("document.querySelector('.web-composer-input')", "New after a reload")
    await frames(12)
    assert.deepEqual(await drawn(), { words: "", files: [] }, "nothing kept for the next page either")
    console.log("New: a message an Apex takes, or a new Thread beside its offer, leaves nothing behind; one that didn't go stays")
  }

  async function checkFiles() {
    await phone("dark")
    const words = (part) => until(`(document.querySelector('[data-files-words]')?.textContent ?? '').includes(${JSON.stringify(part)})`, `the held message says ${part}`)
    const tap = async (selector) => hold(await centre(selector), { held: 4 })
    const write = async (text) => {
      await evaluate("document.querySelector('.web-composer-input').focus(), true")
      await typeText(text)
    }
    await receiving({ pieceMs: 250 })
    await pick("clip.mov", 24 * 1024 * 1024)
    await until(`document.querySelector('.web-composer [data-file="clip.mov"] [data-standing="sending"], .web-composer [data-file="clip.mov"][data-standing="sending"]')`, "the file on its way before Send")
    await write("What goes wrong here?")
    const remove = await box(".web-composer .web-attachment-remove")
    assert.ok(remove.width >= 44 && remove.height >= 44, "the remove action has its own thumb target")
    assert.equal((await box(".web-composer .web-attachment")).height, 44)
    await capture("file-attached-iphone-dark.png")
    await tap(".web-composer [data-send-action]")
    await until("document.querySelector('[data-held-message]') && document.querySelector('.web-composer-input').value === ''", "Send takes the message from the field at once")
    await words("Sending")
    assert.equal(await evaluate("window.phoneCheck.sent.length"), 0, "nothing goes before its file")
    await capture("file-held-iphone-dark.png")
    await receiving({ off: true })
    await words("Studio")
    await words("come back")
    await receiving({ off: false, refuse: "This computer needs more space" })
    await until("document.querySelector('[data-held-message] [data-standing=\"failed\"]')", "a full disk fails the file")
    const again = await box('[data-held-message] button[aria-label^="Try "]')
    assert.ok(again.width >= 44 && again.height >= 44, `Try again is a finger's size: ${JSON.stringify(again)}`)
    await capture("file-failed-iphone-dark.png")
    await receiving({ refuse: "", pieceMs: 2 })
    await tap('[data-held-message] button[aria-label^="Try "]')
    await until("window.phoneCheck.sent.length === 1 && !document.querySelector('[data-held-message]')", "tried again, the message goes")
    const [sent] = await evaluate("window.phoneCheck.sent")
    assert.deepEqual({ text: sent.text, files: sent.files.length }, { text: "What goes wrong here?", files: 1 })
    await receiving({ pieceMs: 400 })
    await pick("again.mov", 12 * 1024 * 1024)
    await write("Once more")
    await tap(".web-composer [data-send-action]")
    await until("document.querySelector('[data-held-message]')", "held again")
    await settled()
    await tap('button[aria-label="Take this message back"]')
    await until("document.querySelector('.web-composer-input').value === 'Once more' && document.querySelectorAll('.web-composer .web-attachment').length === 1 && !document.querySelector('[data-held-message]')", "words and file back in the field")
    assert.equal(await evaluate("window.phoneCheck.sent.length"), 1, "taken back, it never went")
    // Sent as it is, it goes again; and so does a video with no words after another with none.
    const send = () => tap(".web-composer [data-send-action]")
    const heldMessages = (count) => until(`document.querySelectorAll('[data-held-message]').length === ${count} && !document.querySelector('.web-composer .web-attachment')`, `${count} held`)
    await send()
    await heldMessages(1)
    await pick("silent.mov", 12 * 1024 * 1024)
    await until("document.querySelector('.web-composer [data-file=\"silent.mov\"]')", "a video with no words")
    await send()
    await heldMessages(2)
    await pick("silent-too.mov", 12 * 1024 * 1024)
    await until("document.querySelector('.web-composer [data-file=\"silent-too.mov\"]')", "another with none")
    await send()
    await heldMessages(3)
    await receiving({ pieceMs: 2 })
    await until("window.phoneCheck.sent.length === 4 && !document.querySelector('[data-held-message]')", "all three go")
    // A small picture goes inside its message: two of them, one after the other, with no words either, and a double press
    // sends the one message once.
    const twice = () => evaluate("(() => { const button = document.querySelector('.web-composer [data-send-action]'); button.click(); button.click(); return true })()")
    for (const count of [5, 6]) {
      await pick("dot.txt", 16, "text/plain")
      await until("document.querySelector('.web-composer [data-file=\"dot.txt\"]') && !document.querySelector('.web-composer [data-send-action]').disabled", "a small file")
      await twice()
      await until(`window.phoneCheck.sent.length === ${count} && !document.querySelector('.web-composer .web-attachment')`, `small file ${count - 4} sent`)
    }
    await write("Twice pressed")
    await twice()
    await until("window.phoneCheck.sent.length === 7", "a double press sends")
    await frames(12)
    const went = await evaluate("window.phoneCheck.sent.map(({ text, files }) => `${text}|${files.length}`)")
    assert.deepEqual(went, ["What goes wrong here?|1", "Once more|1", "|1", "|1", "|1", "|1", "Twice pressed|0"], "each once, in order")
    await pick("beach.heic", 1024, "image/heic")
    await until("document.querySelector('.web-composer [data-file=\"beach.heic\"]')?.textContent.includes('beach.heic') && !document.querySelector('.web-composer .web-attachment img')", "a photo this browser can't draw shows its name")
    console.log("Files: on their way from the pick, held with the message, refused in words, tried again, taken back and sent again as it was")
  }

  try {
    if (process.env.MAKO_PHONE_PART === "files") return await checkFiles()
    if (process.env.MAKO_PHONE_PART === "new") return await checkRouted()
    await phone("dark")
    assert.equal(await evaluate("matchMedia('(pointer: coarse)').matches"), true, "the page reads as under a finger")

    // 1. "Switched to" lines from the record: the access and the model changed before the third turn.
    const switched = () => evaluate("[...document.querySelectorAll('[data-switched]')].map(node => node.textContent)")
    await until("document.querySelectorAll('[data-switched]').length >= 2", "the record's switch lines")
    const drawn = await switched()
    assert.ok(drawn.includes("Switched to Full access"), `the access switch is drawn: ${JSON.stringify(drawn)}`)
    assert.ok(drawn.some((words) => words.startsWith("Switched to") && /GPT-5.6 Sol/.test(words)), `the model switch is drawn: ${JSON.stringify(drawn)}`)
    console.log(`Switch lines from the record: ${drawn.join(", ")}`)

    // 2. An answer's words are the platform's to select; beside them, a long press offers Copy answer and Fork.
    assert.notEqual(await evaluate(`getComputedStyle([...document.querySelectorAll('[data-answer]')].at(-1)).userSelect`), "none", "an answer's words can be selected")
    const word = await evaluate(`(() => {
      const host = [...document.querySelectorAll('[data-answer]')].at(-1)
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const at = walker.currentNode.data.indexOf('backoff')
        if (at === -1) continue
        host.closest('[aria-label="Conversation transcript"]')?.scrollBy(0, 0)
        const range = document.createRange(); range.setStart(walker.currentNode, at + 1); range.setEnd(walker.currentNode, at + 2)
        const r = range.getClientRects()[0]
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
      }
      throw new Error('No word to press')
    })()`)
    await hold(word, { held: 48 })
    assert.equal(await evaluate("Boolean(document.querySelector('[data-reply-menu]'))"), false, "a long press on words doesn't open the reply's sheet")
    const beside = await evaluate(`(() => {
      const host = [...document.querySelectorAll('[data-answer]')].at(-1)
      const line = [...host.querySelectorAll('p')].find(node => node.textContent === 'What changed:')
      const r = line.getBoundingClientRect()
      const range = document.createRange(); range.selectNodeContents(line)
      const words = range.getBoundingClientRect()
      return { x: Math.round((words.right + r.right) / 2), y: Math.round(r.top + r.height / 2) }
    })()`)
    await hold(beside, { until: "Boolean(document.querySelector('[data-reply-menu=\"copy\"]'))" })
    await until("Boolean(document.querySelector('[data-reply-menu=\"copy\"]'))", "Copy offered by a long press beside the words")
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await until("!document.querySelector('[data-reply-menu]')", "the sheet closing")
    // With the wheel, as a reader goes there (`wheelIntoView`): moved by script, the transcript would still follow its
    // end, and go back there before the picture.
    await wheelIntoView(page, "[...[...document.querySelectorAll('[data-answer]')].at(-1).querySelectorAll('p')].find(node => node.textContent.startsWith('The retry fix holds'))")
    await evaluate(`(() => {
      const host = [...document.querySelectorAll('[data-answer]')].at(-1)
      const block = [...host.querySelectorAll('p')].find(node => node.textContent.startsWith('The retry fix holds'))
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
      const nodes = []
      while (walker.nextNode()) nodes.push(walker.currentNode)
      const first = nodes[0], last = nodes.at(-1)
      const start = first.data.indexOf('The backoff')
      getSelection().setBaseAndExtent(first, start, last, last.data.indexOf('gets six tries') + 'gets six tries'.length)
      return true
    })()`)
    assert.match(await evaluate("getSelection().toString()"), /^The backoff now doubles/)
    await capture("answer-selected-iphone-dark.png")
    await evaluate("getSelection().removeAllRanges(), true")
    // Under the newest answer, the desk's footer words (`exchange.tsx`): Copy answer and Fork, never words of its own.
    const said = await evaluate("[...document.querySelectorAll('[data-reply-actions] [data-reply-action]')].map((node) => [node.dataset.replyAction, node.innerText.trim()])")
    assert.ok(said.length > 0 && said.every(([action, words]) => (action === "copy" && words === "Copy answer") || (action === "fork" && words === "Fork")), `the answer's actions in the desk's words: ${JSON.stringify(said)}`)
    console.log(`Answers: words selectable, ${said.map(([, words]) => words).join(" and ")} beside them`)

    // 3. The mic: held, it stops when the finger lifts; tapped, it listens on.
    const mic = '[aria-label="Dictate"]'
    await tap(mic, 36)
    await until("!window.phoneCheck.listening() && !document.querySelector('[aria-label=\"Dictating\"]')", "push-to-talk ending on release")
    await tap(mic, 4)
    await frames(4)
    assert.equal(await evaluate("window.phoneCheck.listening()"), true, "a tap keeps listening")

    // 4. Listening with nothing heard renders nothing: the meter samples every 80 ms without React.
    await frames(18)
    await evaluate("window.phoneCheck.renders.composer = 0, true")
    // A second of listening, in the page's frames (60 at 60 Hz): a slowed page samples as often in its own time.
    await frames(60)
    const renders = await evaluate("window.phoneCheck.renders.composer")
    assert.ok(renders <= 2, `a second of listening rendered the phone ${renders} times`)
    await evaluate("window.phoneCheck.say('check the webhook retries')")
    await frames(3)
    await capture("composer-dictating-iphone-dark.png")
    await tap('[aria-label="Stop dictating"]')
    await until("!document.querySelector('[aria-label=\"Dictating\"]') && document.querySelector('.web-composer-input').value.includes('webhook')", "dictation stopped, its words in the field")
    await clear()
    console.log(`Mic: release stops a hold, a tap listens on; ${renders} renders in a second of listening`)

    // 5. Queue/Steer: closed when no longer offered, and not opened again by the next working turn.
    await evaluate("window.phoneCheck.setRunning(true), true")
    await until("document.querySelector('[data-send-action]')?.getAttribute('data-send-action') === 'stop'", "Stop while the agent works")
    await toEnd()
    await capture("composer-working-iphone-dark.png")
    await evaluate("document.querySelector('.web-composer-input').focus(), true")
    await typeText("Then update the changelog")
    await until("['queue', 'steer'].includes(document.querySelector('[data-send-action]')?.getAttribute('data-send-action'))", "the Queue or Steer pill")
    const pill = await centre("[data-send-action]")
    await touch("touchStart", pill)
    await until("Boolean(document.querySelector('[role=\"menu\"]'))", "both ways offered by a hold")
    await touch("touchEnd")
    await evaluate("window.phoneCheck.setRunning(false), true")
    await until("!document.querySelector('[role=\"menu\"]')", "the choice closing with the turn")
    await evaluate("window.phoneCheck.setRunning(true), true")
    await evaluate("document.querySelector('.web-composer-input').focus(), true")
    await typeText(" now")
    await frames(4)
    assert.equal(await evaluate("Boolean(document.querySelector('[role=\"menu\"]'))"), false, "the next working turn doesn't open the choice")
    assert.equal(await evaluate("document.activeElement === document.querySelector('.web-composer-input')"), true, "the field keeps the keys")
    console.log("Queue/Steer: closed with the turn, not reopened")

    // 6. A queued message, its actions a thumb's size; the steps line too.
    await clear()
    await evaluate("document.querySelector('.web-composer-input').blur(), true")
    await evaluate("window.phoneCheck.queue('Then update the changelog with the new backoff'), true")
    await until("Boolean(document.querySelector('[data-queued-action=\"edit\"]'))", "the queued row")
    await toEnd()
    for (const action of ["edit", "remove"]) {
      const size = await box(`[data-queued-action="${action}"]`)
      assert.ok(size.width >= 44 && size.height >= 44, `the queued row's ${action} is ${size.width}×${size.height}`)
    }
    // The steps line reads 36 px tall and takes its touch 4 px above and below it.
    const reach = await evaluate(`(() => { const line = document.querySelector('[data-steps-line]'); line.scrollIntoView({ block: 'center' }); const r = line.getBoundingClientRect(); const x = r.left + 8; return [r.top - 3, r.bottom + 3].every(y => line.contains(document.elementFromPoint(x, y))) })()`)
    assert.ok(reach, "the steps line takes a touch 44 px tall")
    await toEnd()
    // The queue says what's queued once, in its own panel; the transcript has the screen's width, no rail of turns.
    assert.equal(await evaluate("document.querySelector('.web-capsule')?.textContent.includes('queued') ?? false"), false, "the capsule doesn't repeat the queue's count")
    assert.equal(await evaluate("Boolean(document.querySelector('[aria-label=\"Previous prompts\"]'))"), false, "a phone's width keeps no turn rail")
    assert.equal(await evaluate("getComputedStyle(document.querySelector('[aria-label=\"Conversation transcript\"]')).paddingInlineEnd"), "0px", "nor a gutter for one")
    await capture("composer-queued-iphone-dark.png")
    console.log("Targets: queued edit and remove, the steps line, 44 px")

    // 6b. A running js call's steps: the steps line is all a phone shows of a run, so the step it's on and its count are
    // there, in its one line, and follow each frame the host relays; the call's answer takes them away.
    const stepsLine = '[data-steps-line="live"]'
    const lineSteps = () => evaluate(`(() => { const line = document.querySelector('${stepsLine}'); const step = line?.querySelector('[data-tool-step]'); return { step: step ? step.textContent.replace(/\\s+/g, ' ').trim() : null, height: line ? Math.round(line.getBoundingClientRect().height) : 0 } })()`)
    await evaluate(`window.phoneCheck.jsCall({ steps: [{ call: "status", phase: "running" }], total: 1 }), true`)
    await toEnd()
    await until(`document.querySelector('${stepsLine} [data-tool-step]')?.textContent.includes('1 call')`, "the step and its count in the phone's steps line")
    const first = await lineSteps()
    assert.match(first.step, /status · 1 call$/, `the step it's on and the count: ${first.step}`)
    await capture("js-steps-iphone-dark.png")
    await evaluate(`window.phoneCheck.jsCall({ steps: [{ call: "status", phase: "done", times: 11 }, { call: "help", phase: "done", times: 11 }, { call: "status", phase: "done" }, { call: "help", phase: "running" }], total: 24 }), true`)
    await until(`document.querySelector('${stepsLine} [data-tool-step]')?.textContent.includes('24 calls')`, "the next frame's step and count")
    const later = await lineSteps()
    assert.match(later.step, /help · 24 calls$/, `the newest frame's step and count: ${later.step}`)
    assert.equal(later.height, first.height, "still one line")
    await capture("js-steps-later-iphone-dark.png")
    await evaluate("window.phoneCheck.jsCall(null), true")
    await until(`!document.querySelector('${stepsLine} [data-tool-step]')`, "the step gone once the call answered")
    await evaluate("window.phoneCheck.setRunning(false), true")
    console.log(`Steps: the phone's steps line says "${first.step}", then "${later.step}", one line, gone at the answer`)

    // 7. A reload draws the same switch lines: they are the record's, not this page's memory.
    page.reload()
    await until("document.readyState === 'complete' && document.querySelectorAll('[data-switched]').length >= 2", "the reloaded page's switch lines")
    assert.deepEqual(await switched(), drawn, "reloaded, the same switch lines")
    console.log("Reload: the same switch lines")

    await phone("light")
    await capture("answer-iphone-light.png")

    await checkSettings()
    await checkFold()
    await checkFiles()
    await checkRouted()
  } finally {
    clearTimeout(watchdog)
  }
}
