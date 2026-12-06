import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * A text file and a picture attached to a message on the mock desk (`?mock`), sent, drawn once each in the person's
 * bubble. The host keeps a sent file as a copy of its own (`LiveAssets.retainPrompt`), so the message's attachments
 * name that copy while its words' context block names the staged file; the mock keeps them as the host does. The text
 * file is its chip in the words and nothing more; the picture is its chip and its picture.
 *
 * Pass a dev server's URL to use it; with none it serves its own. Screenshots go to the printed directory.
 */
if (process.versions.electron) {
  void check().then(async () => {
    const { app } = await import("electron")
    app.exit(0)
  }, async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-sent-attachment-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-sent-attachment", main: fileURLToPath(import.meta.url) }))
  const given = process.argv.slice(2).find((arg) => /^https?:/.test(arg))
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_SENT_ROOT: root, MAKO_SENT_URL: given ?? server.resolvedUrls.local[0] }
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
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_SENT_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1352, height: 847, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${what}`)
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const click = async (selector) => {
    const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); const r = node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const files = { "packing-notes.txt": "Bring the green tent.\n", "trail-map.png": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") }
  for (const [name, body] of Object.entries(files)) await writeFile(join(root, name), body)
  const attach = async (name) => {
    const { root: document } = await page.debugger.sendCommand("DOM.getDocument")
    const { nodeId } = await page.debugger.sendCommand("DOM.querySelector", { nodeId: document.nodeId, selector: 'input[type="file"]' })
    await page.debugger.sendCommand("DOM.setFileInputFiles", { nodeId, files: [join(root, name)] })
    await until(`document.querySelector('[aria-label="Remove ${name}"]') !== null`, `${name} attached`)
  }
  const watchdog = setTimeout(() => app.exit(1), 120_000)
  try {
    await navigate(window, new URL("/?mock", process.env.MAKO_SENT_URL).href)
    await until("Boolean(document.querySelector('.composer-input'))", "the composer")
    await click(".composer-input")
    await page.debugger.sendCommand("Input.insertText", { text: "What do these say? " })
    for (const name of Object.keys(files)) await attach(name)
    // Staged files have paths on the desk's bridge; a picked file's own path is the window's to read, not the mock's.
    await until("[...document.querySelectorAll('[aria-label^=\"Remove \"]')].every(node => !node.closest('[aria-busy=\"true\"]'))", "staging")
    await click('button[aria-label="Send"]')
    const bubble = "[...document.querySelectorAll('.group\\\\/prompt')].at(-1)"
    await until(`Boolean(${bubble}) && ${bubble}.textContent.includes('What do these say')`, "the sent message's bubble")
    await new Promise((done) => setTimeout(done, 600))
    // The bubble in view: the transcript follows its end, so it's scrolled to the message once the reply has landed.
    await evaluate(`(() => { const view = document.querySelector('[data-transcript-viewport]'); const bubble = ${bubble}; view.scrollTop += bubble.getBoundingClientRect().top - view.getBoundingClientRect().top - 24 })()`)
    await new Promise((done) => setTimeout(done, 300))
    await capture("bubble.png")
    // Each file the bubble draws carries its path (`data-copy-file`): a chip in the words, a picture's own preview.
    const drawn = await evaluate(`(() => {
      const paths = [...${bubble}.querySelectorAll('[data-copy-file]')].map(node => node.getAttribute('data-copy-file'))
      return { text: paths.filter(path => path.endsWith('packing-notes.txt')), picture: paths.filter(path => path.endsWith('trail-map.png')) }
    })()`)
    console.log(`  bubble draws packing-notes.txt ${drawn.text.length} times (${drawn.text.join(", ")}), trail-map.png ${drawn.picture.length} times; screenshot in ${root}`)
    assert.deepEqual(drawn.text, ["/tmp/mako-attachments/packing-notes.txt"], "the text file draws once, as its chip in the words")
    assert.equal(drawn.picture.length, 2, "the picture draws as its chip and as itself")
    console.log("PASS: a sent text file and picture draw once each in the person's bubble, though the host keeps them under other paths")
  } finally {
    clearTimeout(watchdog)
  }
}
