import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * Drawing on a picture before it's sent (`image-markup.tsx`), with trusted input, light and dark:
 *
 * - On the mock desk (`scripts/live-workflow.html`): a screenshot attached through the composer's file input opens from
 *   its tile's preview (Draw). A pen line, an arrow, a rectangle and words go on it by mouse and keys (P/A/R/T, inks
 *   1–5); ⌘Z and ⇧⌘Z walk them back and forth; ⌘↩ is Done. The attachment is staged again as a PNG at the screenshot's
 *   own size with the marks in its pixels, the composer has the keys back, Esc on a second drawing leaves it as it
 *   was, and the message sent carries the marked-up picture.
 * - On the phone (`scripts/phone-composer.html`, an iPhone's size, a finger): a tapped picture opens the editor full
 *   screen, Cancel and Done above it and its tools below at 44 px; a finger draws, Done puts the picture in the
 *   attachment's place, and the message sends it at its own size.
 *
 * Screenshots go to the printed directory, kept when it's MAKO_MARKUP_SHOTS. `--url <base>` uses a running Vite server
 * instead of starting one.
 */

const NAME = "screenshot.png"
const WIDTH = 1600
const HEIGHT = 1000

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-image-markup-ui-", { given: process.env.MAKO_MARKUP_SHOTS })
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-image-markup-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The image markup UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
  console.log(`UI evidence: ${root}`)
}

/** A plain screenshot of a page: a light ground, a dark title bar and a grey button, as BGRA rows. */
function fixturePicture(nativeImage) {
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const bar = y < 80
      const button = x >= 640 && x < 960 && y >= 460 && y < 540
      const shade = bar ? 40 : button ? 190 : 246
      pixels.set([shade, shade, shade, 255], (y * WIDTH + x) * 4)
    }
  return nativeImage.createFromBitmap(pixels, { width: WIDTH, height: HEIGHT }).toPNG()
}

async function check() {
  const { app, BrowserWindow, nativeImage, nativeTheme } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const fixture = join(root, NAME)
  await writeFile(fixture, fixturePicture(nativeImage))
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The image markup UI check", ms: 240_000 })
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))), 300)))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        throw new Error(`Timed out waiting for ${label}`)
      }
      await wait(40)
    }
  }
  const load = async (path, width, height, mobile = false) => {
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile })
    // A phone's input: a finger and no hover, as its browser reports it.
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false })
    await navigate(window, `${base}${path}`)
  }
  const centre = (selector, text = "") =>
    evaluate(`(() => { const node = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.includes(${JSON.stringify(text)})); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const click = async (selector, text) => {
    const point = await centre(selector, text)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const key = async (key, code, keyCode, modifiers = 0, text) => {
    const down = { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers }
    if (text) down.text = text
    await page.debugger.sendCommand("Input.dispatchKeyEvent", down)
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }
  const letter = (char) => key(char, /\d/.test(char) ? `Digit${char}` : `Key${char.toUpperCase()}`, char.toUpperCase().charCodeAt(0), 0, char)
  const META = 4
  const SHIFT = 8
  /** A point on the picture as the editor shows it, from its share of the picture's width and height. */
  const on = async ([fx, fy]) => {
    const box = await evaluate("(() => { const r = document.querySelector('[data-markup-canvas]').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()")
    return { x: box.x + box.width * fx, y: box.y + box.height * fy }
  }
  const marks = () => evaluate("Number(document.querySelector('[data-markup-canvas]')?.dataset.marks ?? -1)")
  /** A mouse dragged through `points` with its button held. */
  const drag = async (points) => {
    const [first, ...rest] = await Promise.all(points.map(on))
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", buttons: 1, clickCount: 1, ...first })
    for (const point of rest) {
      for (let step = 1; step <= 6; step++) {
        const from = rest[rest.indexOf(point) - 1] ?? first
        await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: from.x + ((point.x - from.x) * step) / 6, y: from.y + ((point.y - from.y) * step) / 6 })
      }
    }
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", buttons: 0, clickCount: 1, ...rest.at(-1) })
  }
  /** A finger drawn through `points`. */
  const stroke = async (points) => {
    const at = await Promise.all(points.map(on))
    const touch = (type, point) => page.debugger.sendCommand("Input.dispatchTouchEvent", { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [] })
    await touch("touchStart", at[0])
    for (const point of at.slice(1)) await touch("touchMove", point)
    await touch("touchEnd")
  }
  const tap = async (selector, text) => {
    const point = await centre(selector, text)
    await page.debugger.sendCommand("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, id: 1 }] })
    await page.debugger.sendCommand("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  }
  const attach = async () => {
    const { root: document } = await page.debugger.sendCommand("DOM.getDocument")
    const { nodeId } = await page.debugger.sendCommand("DOM.querySelector", { nodeId: document.nodeId, selector: 'input[type="file"]' })
    await page.debugger.sendCommand("DOM.setFileInputFiles", { nodeId, files: [fixture] })
  }
  /**
   * The picture a message would carry, decoded: its size, and how many of `probes` (shares of its width and height)
   * have something other than the screenshot's own greys there.
   */
  const inspect = (base64Expression, probes) =>
    evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${base64Expression}), char => char.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }))
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext("2d")
      context.drawImage(bitmap, 0, 0)
      const inked = ${JSON.stringify(probes)}.map(([fx, fy]) => {
        // Within a few pixels of the point: a line is a few pixels wide.
        const data = context.getImageData(Math.round(bitmap.width * fx) - 3, Math.round(bitmap.height * fy) - 3, 7, 7).data
        for (let at = 0; at < data.length; at += 4) if (Math.max(data[at], data[at + 1], data[at + 2]) - Math.min(data[at], data[at + 1], data[at + 2]) > 60) return true
        return false
      })
      return { width: bitmap.width, height: bitmap.height, inked }
    })()`)

  const PEN = [[0.1, 0.2], [0.2, 0.24], [0.3, 0.3], [0.34, 0.4]]
  const ARROW = [[0.45, 0.75], [0.6, 0.55]]
  const RECT = [[0.38, 0.44], [0.62, 0.56]]
  const PROBES = [[0.2, 0.24], [0.525, 0.65], [0.5, 0.44], [0.38, 0.5]]
  const BLANK = [[0.9, 0.9]]
  try {
    for (const theme of ["dark", "light"]) {
      // The desk follows the system's appearance.
      nativeTheme.themeSource = theme
      await load(`/scripts/live-workflow.html?theme=${theme}`, 1280, 860)
      await until("Boolean(document.querySelector('.composer-input')) && !document.querySelector('.composer-input').readOnly", "the desk's composer")
      // The fixture page binds no theme preference: its theme is the class on the root, as the desk sets it.
      await evaluate(`document.documentElement.classList.toggle('light', ${theme === "light"}), document.documentElement.style.colorScheme = '${theme}', true`)
      await evaluate("window.staged = []; { const stage = window.mako.stageFile; window.mako.stageFile = (name, data) => { window.staged.push({ name, data }); return stage(name, data) } } true")
      await click(".composer-input")
      await page.debugger.sendCommand("Input.insertText", { text: "The button is wrong " })
      await attach()
      const tile = `button[aria-label="Preview ${NAME}"]`
      await until(`window.staged.length === 1 && !document.querySelector('${tile}').closest('[title]').title.includes('Adding')`, "the screenshot staged")

      const placed = await evaluate("document.querySelector('.composer-input').value")
      // From the tile's preview, Draw opens the editor on the picture.
      await click(tile)
      await until(`[...document.querySelectorAll('[data-slot="popover-content"] button')].some(node => node.textContent === 'Draw')`, "Draw in the preview")
      await click('[data-slot="popover-content"] button', "Draw")
      await until("document.querySelector('[data-markup-canvas]')?.dataset.marks === '0'", "the editor")
      assert.equal(await evaluate("document.querySelector('[data-image-markup] [role=toolbar]').compareDocumentPosition(document.querySelector('[data-markup-canvas]')) & Node.DOCUMENT_POSITION_FOLLOWING ? 'above' : 'below'"), "above", "a pointer's tools are above the picture")

      // A pen line, a blue arrow, a red rectangle and yellow words, by mouse and keys.
      await drag(PEN)
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '1'", "the pen line")
      await letter("3")
      await letter("a")
      await drag(ARROW)
      await letter("1")
      await letter("r")
      await drag(RECT)
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '3'", "the arrow and the rectangle")
      await letter("2")
      await letter("t")
      const words = await on([0.1, 0.7])
      for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...words })
      await until("document.activeElement?.getAttribute('aria-label') === 'Words on the picture'", "the words' field")
      await page.debugger.sendCommand("Input.insertText", { text: "Wrong grey" })
      await key("Enter", "Enter", 13, 0, "\r")
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '4'", "the words set down")
      assert.equal(await marks(), 4)

      // ⌘Z walks back, ⇧⌘Z forward again.
      await key("z", "KeyZ", 90, META)
      await key("z", "KeyZ", 90, META)
      assert.equal(await marks(), 2, "⌘Z undoes one mark at a time")
      await key("z", "KeyZ", 90, META | SHIFT)
      await key("z", "KeyZ", 90, META | SHIFT)
      assert.equal(await marks(), 4, "⇧⌘Z redoes them")
      await capture(`desk-editor-${theme}.png`)

      // ⌘↩: the marked-up picture takes the attachment's place, staged again, and the keys go back to the composer.
      await key("Enter", "Enter", 13, META)
      await until("!document.querySelector('[data-image-markup]') && window.staged.length === 2", "the drawing staged")
      await until(`!document.querySelector('${tile}').closest('[title]').title.includes('Adding')`, "the tile settled")
      await until("document.activeElement?.classList.contains('composer-input')", "the composer focused again")
      const marked = await evaluate("window.staged[1].name")
      assert.equal(marked, NAME)
      const result = await inspect("window.staged[1].data", [...PROBES, ...BLANK])
      assert.deepEqual([result.width, result.height], [WIDTH, HEIGHT], "the picture keeps its own size, not the screen's")
      assert.deepEqual(result.inked, [true, true, true, true, false], "the pen, the arrow, the rectangle and the words are in its pixels, and nothing else")
      assert.equal(await evaluate("document.querySelector('.composer-input').value"), placed, "the draft places the attachment where it was, by the same anchor")
      assert.equal(await evaluate(`document.querySelectorAll('[aria-label^="Remove "]').length`), 1, "one attachment, in the original's place")
      await capture(`desk-composer-${theme}.png`)

      // Esc on a second drawing leaves the picture as it was.
      await click(tile)
      await until(`[...document.querySelectorAll('[data-slot="popover-content"] button')].some(node => node.textContent === 'Draw')`, "Draw again")
      await click('[data-slot="popover-content"] button', "Draw")
      await until("document.querySelector('[data-markup-canvas]')?.dataset.marks === '0'", "the editor again")
      await drag(PEN)
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '1'", "a second line")
      await key("Escape", "Escape", 27)
      await until("!document.querySelector('[data-image-markup]')", "the editor cancelled")
      await wait(300)
      assert.equal(await evaluate("window.staged.length"), 2, "Cancel stages nothing")

      // The message carries the marked-up picture.
      await evaluate("(async () => { const { getMako } = await import('/src/lib/bridge.ts'); getMako().livePrompt = async (...args) => { window.sentPrompt = args } })()")
      await click('button[aria-label="Send"]')
      await until("Boolean(window.sentPrompt)", "the message sent")
      const sent = JSON.stringify(await evaluate("window.sentPrompt"))
      assert.ok(sent.includes(`/tmp/mako-attachments/${NAME}`), sent)
      console.log(`desk (${theme}): drew a line, an arrow, a rectangle and words; undo and redo; Done staged a ${result.width}×${result.height} PNG with the marks; Esc kept it; sent`)
    }

    for (const theme of ["dark", "light"]) {
      await load(`/scripts/phone-composer.html?theme=${theme}`, 393, 852, true)
      await until("Boolean(document.querySelector('.web-composer-input'))", "the phone's composer")
      await evaluate("window.sentPrompt = undefined; { const prompt = window.mako.livePrompt; window.mako.livePrompt = (id, requestId, text, attachments, tuning) => { window.sentPrompt = { text, attachments }; return prompt(id, requestId, text, attachments, tuning) } } true")
      await attach()
      const tile = `button[aria-label="Draw on ${NAME}"]`
      await until(`Boolean(document.querySelector('${tile}'))`, "the picture's tile")
      const before = await evaluate(`document.querySelector('${tile} img').src`)
      await tap(tile)
      await until("document.querySelector('[data-markup-canvas]')?.dataset.marks === '0'", "the editor on the phone")
      await evaluate("Promise.all(document.getAnimations().map(each => each.finished.catch(() => undefined))).then(() => true)")
      const layout = await evaluate(`(() => {
        const dialog = document.querySelector('[data-image-markup]').getBoundingClientRect()
        const canvas = document.querySelector('[data-markup-canvas]').getBoundingClientRect()
        const done = document.querySelector('[data-markup-done]').getBoundingClientRect()
        const tools = [...document.querySelectorAll('[data-image-markup] [role=toolbar] button')].map(node => node.getBoundingClientRect())
        return { dialog: [dialog.x, dialog.y, dialog.width, dialog.height, innerWidth, innerHeight, matchMedia('(pointer: coarse)').matches], full: dialog.width === innerWidth && dialog.height === innerHeight, doneAbove: done.bottom <= canvas.top, toolsBelow: tools.every(r => r.top >= canvas.bottom), smallest: Math.min(...tools.map(r => Math.min(r.width, r.height))), done: done.height }
      })()`)
      assert.ok(layout.full, `the editor takes the phone's screen: ${JSON.stringify(layout)}`)
      assert.ok(layout.doneAbove && layout.toolsBelow, `Done above the picture, the tools below it: ${JSON.stringify(layout)}`)
      assert.ok(layout.smallest >= 44 && layout.done >= 44, `every control a finger's 44 px: ${JSON.stringify(layout)}`)
      await stroke(PEN)
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '1'", "a finger's line")
      await tap('[data-image-markup] button[aria-label="Rectangle"]')
      await stroke(RECT)
      await until("document.querySelector('[data-markup-canvas]').dataset.marks === '2'", "a finger's rectangle")
      await capture(`phone-editor-${theme}.png`)
      await tap("[data-markup-done]")
      await until(`!document.querySelector('[data-image-markup]') && document.querySelector('${tile} img')?.src !== ${JSON.stringify(before)} && !document.querySelector('.web-attachment.skeleton')`, "the picture replaced")
      await capture(`phone-composer-${theme}.png`)
      await tap('button[aria-label="Send"]')
      await until("Boolean(window.sentPrompt)", "the phone's message sent")
      const attachments = await evaluate("window.sentPrompt.attachments.map(({ name, mimeType, data }) => ({ name, mimeType, data }))")
      assert.equal(attachments.length, 1)
      assert.equal(attachments[0].mimeType, "image/png")
      const result = await inspect(JSON.stringify(attachments[0].data), [PEN[1], [0.5, 0.44], ...BLANK])
      assert.deepEqual([result.width, result.height], [WIDTH, HEIGHT], "the phone sends it at its own size")
      assert.deepEqual(result.inked, [true, true, false], "with the finger's marks in its pixels")
      console.log(`phone (${theme}): a tap opened the editor full screen with 44 px controls; a finger drew; Done replaced the picture; sent at ${result.width}×${result.height}`)
    }
  } finally {
    guard.done()
  }
  app.exit(0)
}
