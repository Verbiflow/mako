import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    ;(await import("electron")).app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-terminal-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    server: { port: 0, host: "127.0.0.1" },
  })
  await server.listen()
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "terminal-check",
      main: fileURLToPath(import.meta.url),
    })
  )
  const env = {
    ...process.env,
    MAKO_TERMINAL_UI_ROOT: root,
    MAKO_TERMINAL_UI_URL: server.resolvedUrls.local[0],
  }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], {
      env,
      stdio: "inherit",
    })
    process.exitCode = await new Promise((done, reject) => {
      child.once("exit", (code) => done(code ?? 1))
      child.once("error", reject)
    })
  } finally {
    await server.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_TERMINAL_UI_ROOT
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({
    width: 1000,
    height: 420,
    show: false,
    webPreferences: { backgroundThrottling: false },
  })
  const page = window.webContents
  const errors = []
  page.on("console-message", (details) => {
    if (details.level === "error") {
      errors.push(details.message)
      console.error(details.message)
    }
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const call = (code) =>
    evaluate(
      `import('/src/dev/terminal-check.tsx').then(async f => { ${code} })`
    )
  const until = async (code) => {
    const deadline = Date.now() + 15000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${code}`)
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  const capture = async (name) =>
    writeFile(join(root, name), (await capturedPage(page)).toPNG())
  const watchdog = setTimeout(() => app.exit(1), 60000)
  try {
    await navigate(window, 
      `${process.env.MAKO_TERMINAL_UI_URL}scripts/terminal-browser.html`
    )
    console.log("Terminal fixture loaded")
    await until(
      "terminalText()?.includes('Connected to workspace')"
    )
    await evaluate("document.fonts.ready.then(() => true)")
    await capture("dark.png")
    const onScreen = `'[data-terminal-active="true"]'`
    // Prompt icons (Nerd Font glyphs) draw from the bundled symbols font, which loaded before any terminal measured.
    assert.deepEqual(
      [...new Set(await call("return f.symbolsLoadedAtOpen"))],
      [true],
      "Every terminal opens once the symbols font has loaded"
    )
    const glyphs = await call("return f.promptGlyphs")
    const codePoint = (glyph) => `U+${glyph.codePointAt(0).toString(16).toUpperCase()}`
    // A Mac's own monospace may have a few of them (the powerline ones); what it lacks must come from the symbols font.
    // GitHub's and Node's icons are in no system font.
    for (const glyph of glyphs) {
      const pixels = await call(`return f.glyphPixels(${JSON.stringify(glyph)}, ${onScreen})`)
      const fromSymbols = pixels.likeSymbols && !pixels.likeWithout
      assert.ok(
        pixels.inked > 0 && (fromSymbols || pixels.likeWithout) && (fromSymbols || !["\uf113", "\ue718"].includes(glyph)),
        `${codePoint(glyph)} draws through ${pixels.family}, from the symbols font where the code font lacks it: ${JSON.stringify(pixels)}`
      )
    }
    // On screen: GitHub's and Node's cells change once the font leaves the list (they draw nothing), and come back with
    // it. WebGL draws the branch (U+E0A0) and the powerline separators itself, so only the DOM fallback needs the font
    // for those.
    const cells = new Map()
    for (const glyph of ["\uf113", "\ue718"])
      cells.set(glyph, await call(`return f.glyphCell(${JSON.stringify(glyph)}, ${onScreen})`))
    const cellPixels = async () =>
      Promise.all([...cells].map(async ([glyph, rect]) => [glyph, (await capturedPage(page, rect)).toBitmap()]))
    const withSymbols = await cellPixels()
    const family = await call(`return f.setFontFamily(undefined, ${onScreen})`)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await capture("without-symbols-dark.png")
    for (const [glyph, pixels] of await cellPixels())
      assert.ok(
        !pixels.equals(withSymbols.find(([each]) => each === glyph)[1]),
        `${codePoint(glyph)} draws differently without the symbols font`
      )
    await call(`f.setFontFamily(${JSON.stringify(family)}, ${onScreen})`)
    await new Promise((resolve) => setTimeout(resolve, 150))
    for (const [glyph, pixels] of await cellPixels())
      assert.ok(
        pixels.equals(withSymbols.find(([each]) => each === glyph)[1]),
        `${codePoint(glyph)} draws as it did once the symbols font is back`
      )
    await evaluate("document.documentElement.classList.add('light')")
    await new Promise((resolve) => setTimeout(resolve, 80))
    await capture("prompt-light.png")
    await evaluate("document.documentElement.classList.remove('light')")
    await new Promise((resolve) => setTimeout(resolve, 80))
    const beforeResize = await call("return f.metrics.resizes")
    await evaluate(
      "(() => { const viewport = document.querySelector('.terminal-viewport'); viewport.style.paddingRight = `${parseFloat(getComputedStyle(viewport).paddingRight) + 1}px` })()"
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(
      await call("return f.metrics.resizes"),
      beforeResize,
      "Sub-cell resize must not send PTY resize"
    )
    assert.ok(
      await call(`return f.drawsWithWebgl(${onScreen})`),
      "The terminal on screen draws with WebGL"
    )
    // A lost context (the GPU process restarted) leaves the terminal drawing in the DOM, with what it showed.
    await call(`f.loseWebglContext(${onScreen})`)
    await until(
      `document.querySelector('[data-terminal-active="true"] .xterm-rows')?.textContent.includes('Connected to workspace')`
    )
    assert.equal(await call(`return f.drawsWithWebgl(${onScreen})`), false)
    // The DOM measures a cell wider than WebGL's whole device pixels: the grid is fitted again, the PTY told.
    assert.ok(
      (await call("return f.metrics.resizes")) > beforeResize,
      "A renderer switch fits the grid again"
    )
    const beforeBurst = await call("return f.metrics.acknowledgements")
    await call(
      "await Promise.all(Array.from({length:100}, (_, i) => new Promise(resolve => setTimeout(() => { f.output('burst-' + i + '\\r\\n'); resolve() }, i))))"
    )
    await until(
      "terminalText()?.includes('burst-99')"
    )
    const burstAcks =
      (await call("return f.metrics.acknowledgements")) - beforeBurst
    assert.ok(
      burstAcks < 50,
      `100 chunks should batch, got ${burstAcks} acknowledgements`
    )
    await call("f.recreateRenderer()")
    await until(
      "terminalText()?.includes('renderer recovery')"
    )
    await call('f.output("\\r\\nRECOVERED_INPUT")')
    await until(
      "terminalText()?.includes('RECOVERED_INPUT')"
    )
    await call("f.reconnect()")
    await until(
      "terminalText()?.includes('RECOVERED_INPUT')"
    )
    await evaluate(
      "window.dispatchEvent(new CustomEvent('mako:terminal-search'))"
    )
    await until(
      "document.activeElement?.getAttribute('aria-label') === 'Find in terminal'"
    )
    await page.debugger.attach("1.3")
    await page.debugger.sendCommand("Input.insertText", { text: "workspace" })
    await capture("search.png")
    await evaluate(
      "document.querySelector('[aria-label=\"Close terminal search\"]').click()"
    )
    await evaluate("document.documentElement.classList.add('light')")
    await new Promise((resolve) => setTimeout(resolve, 80))
    const theme = await call("return f.latestTerminal().options.theme")
    assert.notEqual(theme.blue, theme.cyan)
    await capture("light.png")
    window.setSize(420, 340)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(
      await evaluate("document.documentElement.scrollWidth > innerWidth"),
      false
    )
    await capture("narrow.png")
    // Exercise production split layout, input targeting and replay with real xterm.
    window.setSize(1000, 520)
    await call('await f.split("horizontal")')
    await until(
      `document.querySelectorAll('[data-terminal-active="true"]').length === 2`
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    const splitIds = await call(
      "return f.state().groups.find(g => g.sessionIds.includes(f.state().activeId)).sessionIds"
    )
    await call(
      `f.output("\\r\\nLEFT_ONLY", ${JSON.stringify(splitIds[0])}); f.output("\\r\\nRIGHT_ONLY", ${JSON.stringify(splitIds[1])})`
    )
    await call(`f.terminalFor(${JSON.stringify(splitIds[0])}).scrollToBottom()`)
    await until(
      `terminalText('[data-terminal-session="${splitIds[0]}"]')?.includes('LEFT_ONLY')`
    )
    await until(
      `terminalText('[data-terminal-session="${splitIds[1]}"]')?.includes('RIGHT_ONLY')`
    )
    assert.equal(
      await evaluate(
        `terminalText('[data-terminal-session="${splitIds[0]}"]').includes('RIGHT_ONLY')`
      ),
      false
    )
    const beforeFocusAttach = await call("return f.metrics.attachments")
    await evaluate(
      `document.querySelector('[data-terminal-session="${splitIds[0]}"] textarea').focus()`
    )
    await page.debugger.sendCommand("Input.insertText", { text: "LEFT_INPUT" })
    await until(
      `terminalText('[data-terminal-session="${splitIds[0]}"]')?.includes('LEFT_INPUT')`
    )
    assert.equal(await call("return f.inputs.at(-1).id"), splitIds[0])
    assert.equal(await call("return f.metrics.attachments"), beforeFocusAttach)
    const beforeReplayWrites = await call("return f.metrics.writes")
    await call("f.replayQueries()")
    await until(
      `terminalText('[data-terminal-session="${splitIds[0]}"]')?.includes('REPLAY_SAFE')`
    )
    assert.equal(
      await call("return f.metrics.writes"),
      beforeReplayWrites,
      "History replay must not send device responses into the live shell"
    )
    await call('f.output("\\x1b[6n")')
    await until(
      `terminalText('[data-terminal-session="${splitIds[0]}"]') !== undefined`
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.ok(
      (await call("return f.metrics.writes")) > beforeReplayWrites,
      "Live terminal queries still receive replies"
    )
    await call('f.output("\\x1b[?1049h\\x1b[2J\\x1b[HALTERNATE_SCREEN")')
    await until(`terminalText('[data-terminal-session="${splitIds[0]}"]')?.includes('ALTERNATE_SCREEN')`)
    await call('f.reconnect()')
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(await call(`return f.terminalFor(${JSON.stringify(splitIds[0])}).buffer.active.type`), 'alternate')
    await call('f.output("\\x1b[?1049l\\r\\nNORMAL_SCREEN")')
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(await call(`return f.terminalFor(${JSON.stringify(splitIds[0])}).buffer.active.type`), 'normal')
    const beforeFont = await call(
      "return f.terminalFor(f.state().activeId).cols"
    )
    await call("f.font(16)")
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(
      await call("return f.terminalFor(f.state().activeId).options.fontSize"),
      16
    )
    assert.ok(
      (await call("return f.terminalFor(f.state().activeId).cols")) < beforeFont
    )
    await call("f.font(12)")
    const divider = await evaluate(
      `(() => { const r = document.querySelector('[aria-label="Resize terminal panes"]').getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2} })()`
    )
    const beforeDrag = await call(
      `return f.terminalFor(${JSON.stringify(splitIds[0])}).cols`
    )
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mousePressed",
      ...divider,
      button: "left",
      clickCount: 1,
    })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: divider.x + 90,
      y: divider.y,
      button: "left",
      buttons: 1,
    })
    await page.debugger.sendCommand("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: divider.x + 90,
      y: divider.y,
      button: "left",
      clickCount: 1,
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(
      (await call(
        `return f.terminalFor(${JSON.stringify(splitIds[0])}).cols`
      )) > beforeDrag,
      "Dragging the split divider resizes the PTY grid"
    )
    await capture("split-horizontal.png")
    await evaluate("document.documentElement.classList.remove('light')")
    await new Promise((resolve) => setTimeout(resolve, 80))
    await capture("split-dark.png")
    await evaluate("document.documentElement.classList.add('light')")
    await call("f.reconnect()")
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const id of splitIds)
      assert.ok(
        await call(`return !!f.state().snapshots[${JSON.stringify(id)}]`)
      )
    await evaluate(
      `document.querySelector('[aria-label^="Close Tests"]').click()`
    )
    await until(`document.querySelector('[role="dialog"]') !== null`)
    await evaluate(
      `Array.from(document.querySelectorAll('[role="dialog"] button')).find(b => b.textContent === 'Cancel').click()`
    )
    assert.equal(
      await evaluate(
        `document.querySelectorAll('[data-terminal-active="true"]').length`
      ),
      2
    )
    await call('await f.split("vertical")')
    await until(
      `document.querySelectorAll('[data-terminal-active="true"]').length === 3`
    )
    await new Promise((resolve) => setTimeout(resolve, 100))
    await capture("split-vertical.png")
    await call('f.activate("terminal-2")')
    const initialRenders = await call("return f.rendererCount()")
    await call('f.activate("terminal-0")')
    await until(
      "terminalText('[data-terminal-session=\"terminal-0\"][data-terminal-active=\"true\"]')?.includes('Connected to workspace')"
    )
    assert.ok(
      await call(
        `return f.drawsWithWebgl('[data-terminal-session="terminal-0"][data-terminal-active="true"]')`
      ),
      "A terminal shown again draws with WebGL again"
    )
    const afterFirstSwitch = await call("return f.rendererCount()")
    assert.ok(afterFirstSwitch > initialRenders)
    await call('f.activate("terminal-2")')
    await until(
      'document.querySelector(\'[data-terminal-session="terminal-2"][data-terminal-active="true"]\') !== null'
    )
    assert.ok((await call("return f.rendererCount()")) >= afterFirstSwitch)
    for (let i = 0; i < 4; i++) {
      await call("await f.create()")
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    assert.equal(
      await evaluate(
        "document.querySelectorAll('[data-terminal-session]').length"
      ),
      3,
      "Renderer cache stays bounded"
    )
    assert.deepEqual(errors, [])
    console.log(
      JSON.stringify({
        burstChunks: 100,
        acknowledgements: burstAcks,
        webgl: "passed",
        promptGlyphs: "passed",
        webglContextLoss: "passed",
        rendererRecovery: "passed",
        reconnect: "passed",
        search: "passed",
        narrow: "passed",
        splitInputAndResize: "passed",
        replayIsolation: "passed",
        alternateScreenRecovery: "passed",
        fontPreferences: "passed",
        closeCancellation: "passed",
        errors,
      })
    )
  } catch (error) {
    await capture("failure.png")
    throw error
  } finally {
    clearTimeout(watchdog)
    window.destroy()
  }
  app.exit(0)
}
