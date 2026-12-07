import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

// Diff comments both ways on the production Changes pane and the mock bridge's conversation (`?mock&comments=review`):
// an agent's comment drawn with its harness's mark, the person's question an agent resolved drawn quieter with the
// agent's reply, the person's own note written in the gutter by trusted input and saved to the conversation's list,
// the review bar counting only the person's open notes, and Resolve on an agent's comment reaching the host. Light and
// dark screenshots land in the printed folder (or `MAKO_DIFF_COMMENTS_SHOTS`). Run by hand:
// `npm run test:diff-comments-ui`.
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-diff-comments-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-diff-comments-ui", main: fileURLToPath(import.meta.url) }))
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  const env = { ...process.env, MAKO_UI_ROOT: root, MAKO_UI_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Diff comments UI evidence: ${process.env.MAKO_DIFF_COMMENTS_SHOTS ?? join(root, "shots")}`)
}

async function check() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const root = process.env.MAKO_UI_ROOT
  const shots = process.env.MAKO_DIFF_COMMENTS_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true } })
  atSize(window, 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what = code) => {
    const deadline = Date.now() + 25_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "failure.png"), (await capturedPage(page)).toPNG())
        const held = await evaluate("import('/src/state/review.ts').then(({ reviewStore }) => JSON.stringify({ held: Object.keys(reviewStore.get().held), comments: reviewStore.get().comments.length }))").catch(() => "")
        throw new Error(`Timed out waiting for ${what} (comments held: ${held})${errors.length ? `; the page said: ${errors.join(" | ")}` : ""}`)
      }
      await pause(40)
    }
  }
  /** The middle of an element, found through the diff's shadow roots, in window coordinates. */
  const box = (selector) => evaluate(`(() => {
    const find = (root) => { const hit = root.querySelector(${JSON.stringify(selector)}); if (hit) return hit; for (const host of root.querySelectorAll('*')) if (host.shadowRoot) { const deep = find(host.shadowRoot); if (deep) return deep } return null }
    const node = find(document); if (!node) return null
    node.scrollIntoView({ block: 'center' })
    const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height }
  })()`)
  const press = async (selector) => {
    await until(`Boolean(${JSON.stringify(selector)}) && (${finder(selector)})`, selector)
    const at = await box(selector)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y })
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1 })
  }
  const finder = (selector) => `((root) => { const find = (root) => { if (root.querySelector(${JSON.stringify(selector)})) return true; for (const host of root.querySelectorAll('*')) if (host.shadowRoot && find(host.shadowRoot)) return true; return false }; return find(root) })(document)`
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ') ?? ''`)
  const shoot = async (name) => {
    await evaluate("Promise.all(document.getAnimations().filter((each) => each.effect?.getTiming().iterations !== Infinity).map((each) => each.finished.catch(() => undefined)))")
    await pause(300)
    await writeFile(join(shots, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const comments = () => evaluate("import('/src/state/review.ts').then(({ reviewStore }) => reviewStore.get().comments.map(({ id, by, resolved, body, owner }) => ({ id, by, resolved: Boolean(resolved), body, owner })))")
  /**
   * Where a person presses the gutter's note control: on the line they point at, once that line holds still, and where
   * the control stands as it's pressed, the topmost thing there. The diff library shows the control on the line under
   * the pointer and puts it back only when the pointer moves: a render of that file's diff (its highlighting arriving,
   * a live change, a wrap) puts new line elements in, and the control stays hidden on the old one until then. A check
   * that found the control and read its place in a second look found it gone (suites on #1968, 2026-12-06); a person
   * never sees that, as reaching the control moves the pointer. So the line is pointed at again, a pixel over each
   * time, until the control has held still on it for a frame. The control is in the light DOM or the diff's shadow
   * root, whichever slot the renderer gave it.
   */
  const gutterControl = async () => {
    const deadline = Date.now() + 10_000
    for (let last = null, nudge = 0; ; ) {
      const seen = await evaluate(`new Promise((done) => requestAnimationFrame(() => {
        const diffs = [...document.querySelectorAll('diffs-container')].map((node) => node.shadowRoot).filter(Boolean)
        const line = diffs.flatMap((root) => [...root.querySelectorAll('[data-line-type="change-addition"][data-column-number="1"]')]).at(-2)
        if (!line) return done(null)
        const r = line.getBoundingClientRect()
        if (r.top < 0 || r.bottom > innerHeight) { line.scrollIntoView({ block: 'center' }); return done({ moved: true }) }
        const middle = (box) => ({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) })
        const control = [document, ...diffs].flatMap((root) => [...root.querySelectorAll('button[aria-label="Comment on this line"]')]).find((button) => {
          const b = button.getBoundingClientRect(), at = middle(b)
          return b.height > 0 && at.y >= r.top && at.y <= r.bottom && button.contains(button.getRootNode().elementFromPoint(at.x, at.y))
        })
        done({ line: middle(r), control: control ? middle(control.getBoundingClientRect()) : null })
      }))`)
      if (Date.now() > deadline) throw new Error(`The gutter's control never held still on the pointed line: ${JSON.stringify(seen)}`)
      const still = seen?.line && last?.line && seen.line.x === last.line.x && seen.line.y === last.line.y
      if (still && seen.control && last.control && seen.control.x === last.control.x && seen.control.y === last.control.y) {
        await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: seen.control.x, y: seen.control.y })
        return seen.control
      }
      if (still && !seen.control) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: seen.line.x + (nudge++ % 2), y: seen.line.y })
      last = seen
    }
  }

  // The Apex scene's Thread is a live conversation working in the mock checkout, as a Thread on the desk is.
  await navigate(window, `${new URL("?mock&app=apex&comments=review", process.env.MAKO_UI_URL)}`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('[data-composer]'))", "the Thread's composer")
  // Review: every file's diff in one scroll, where comments sit between the lines.
  await evaluate("import('/src/state/prefs.ts').then(({ setPref }) => setPref('changesView', 'review'))")
  if (await evaluate("Boolean(document.querySelector('[aria-label=\"Show the right sidebar\"]'))")) await evaluate("document.querySelector('[aria-label=\"Show the right sidebar\"]').click(); true")
  await until("Boolean(document.querySelector('[data-surface-id=\"changes\"]'))", "the Changes surface")
  await evaluate("document.querySelector('[data-surface-id=\"changes\"]').click(); true")
  await until("Boolean(document.querySelector('[data-diff-comment=agent-open]'))", "the agent's comment on the diff")

  // The agent's comment wears its harness's mark and name; the resolved question is quieter, with the agent's reply.
  const agent = await text("[data-diff-comment=agent-open]")
  assert.match(agent, /Codex/, agent)
  assert.match(agent, /re-renders the rail/, agent)
  assert.ok(await evaluate("Boolean(document.querySelector('[data-diff-comment=agent-open] svg, [data-diff-comment=agent-open] [data-harness-initials]'))"), "drawn with its harness's mark")
  await until("Boolean(document.querySelector('[data-diff-comment=person-resolved]'))", "the resolved question")
  const resolved = await text("[data-diff-comment=person-resolved]")
  assert.match(resolved, /Resolved by Claude/, resolved)
  assert.match(resolved, /unsubscribe now deletes the listener/, resolved)
  assert.ok(Number(await evaluate("getComputedStyle(document.querySelector('[data-diff-comment=person-resolved]')).opacity")) < 0.8, "a resolved comment reads quieter")
  // Neither is a note to send: the review bar stays away.
  assert.ok(!(await evaluate("document.body.innerText.includes('to message')")), "the review bar counts only the person's open notes")
  await shoot("agent-comments-light")
  console.log("PASS: an agent's comment with its mark, and a resolved one quieter with its reply")

  // The person writes a note from the gutter, by trusted input: it goes to the conversation's list on the host.
  // Point at the new side of status-bar.tsx's first line, then press the gutter's control on that line.
  const gutter = await gutterControl()
  for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: gutter.x, y: gutter.y, button: "left", clickCount: 1 })
  await until("Boolean(document.querySelector('textarea[placeholder=\"What is wrong with this line?\"]'))", "the note's field")
  await evaluate("document.querySelector('textarea[placeholder=\"What is wrong with this line?\"]').focus(); true")
  await page.debugger.sendCommand("Input.insertText", { text: "Keep the old selector for the badge count." })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: process.platform === "darwin" ? 4 : 2 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: process.platform === "darwin" ? 4 : 2 })
  await until("document.body.innerText.includes('Keep the old selector for the badge count.')", "the saved note")
  const mine = (await comments()).find((comment) => comment.body === "Keep the old selector for the badge count.")
  assert.ok(mine && mine.by.kind === "person" && "conversation" in mine.owner, `the note is the conversation's: ${JSON.stringify(mine)}`)
  const kept = await evaluate(`window.mako.diffComments(${JSON.stringify(mine.owner)}).then((list) => list.map((each) => each.id))`)
  assert.ok(kept.includes(mine.id), "the host keeps it")
  await until("document.body.innerText.includes('Add 1 note to message')", "the review bar for the one note")
  await shoot("person-note-light")
  console.log("PASS: the person's note saved to the conversation's list, counted alone in the review bar")

  // Resolve on the agent's comment, from its hover action, reaches the host.
  await press("[data-diff-comment=agent-open] [aria-label=Resolve]")
  await until("document.querySelector('[data-diff-comment=agent-open]')?.dataset.resolved === 'true'", "the agent's comment resolved")
  assert.ok((await comments()).find((comment) => comment.id === "agent-open")?.resolved, "resolved on the host")
  console.log("PASS: Resolve on an agent's comment")

  nativeTheme.themeSource = "dark"
  await evaluate("import('/src/state/prefs.ts').then(({ setPref }) => setPref('theme', 'dark'))").catch(() => undefined)
  await until("document.documentElement.classList.contains('dark') || document.documentElement.style.colorScheme === 'dark'", "the dark look")
  await shoot("comments-dark")
  assert.deepEqual(errors.filter((message) => !/Download the React DevTools|ResizeObserver loop completed/.test(message)), [], "no errors on the page")
  console.log("PASS: diff comments UI")
  app.exit(0)
}
