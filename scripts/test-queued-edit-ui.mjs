import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, press } from "./lib/test-window.mjs"

/**
 * Editing a queued message happens in the composer (`src/state/queued-edit.ts`), on the desk's composer over a live
 * conversation whose host is played in the page by the host's own queue rule (`nextInLine`, `request-hold.ts`):
 *
 * - The pencil puts the message's words and file in the field; the draft being written (words, a file chip, an @
 *   mention, the caret's place) waits aside, and comes back exactly on Save, on Escape and on Cancel.
 * - While it's edited, a turn ending sends what was queued ahead of it and nothing after: the edited message and
 *   what's behind it wait. Saved, it goes in its own place, and the rest after it, in order. Canceled, it goes as it
 *   was.
 * - Another Thread opened mid-edit, and a reload, come back to the edit, and the draft set aside is still there.
 * - ⌘↩ saves it into the running turn, as the row's ↑ does.
 * - Sent from elsewhere before the save, the line over the field says "Already sent", and Enter or its one action
 *   sends the words as a new message, whether the window heard of it first or only the host's refusal told it.
 *
 * Screenshots of the edit, light and dark, and of the race land in the printed directory. `--url <base>` uses a
 * running Vite server instead of starting one.
 */

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-queued-edit-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-queued-edit-ui", main: fileURLToPath(import.meta.url) }))
  // Nothing of the person's: a home of its own for whatever the window reads.
  const home = join(root, "home")
  await mkdir(home, { recursive: true })
  const env = { ...withoutAccounts(process.env), HOME: home, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The queued edit UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
  console.log(`UI evidence: ${root}`)
}

const RUNNING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const FIRST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
const EDITED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
const LAST = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"

/**
 * The host, played in the page: its queue rule is the host's own (`nextInLine`), its edits refuse as the host's do
 * (`LiveConversations.editQueued`), and it's kept in the session's storage so a reload finds the queue as it was.
 */
const HOST = `(async () => {
  const { acpStore } = await import('/src/state/acp-state.ts')
  const { applyLiveSnapshot } = await import('/src/state/live-recovery.ts')
  const { nextInLine, released } = await import('/packages/host/src/contracts/request-hold.ts')
  const KEY = 'queued-edit-ui-host'
  const id = acpStore.get().activeKey
  const live = acpStore.get().conversations[id]
  const saved = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
  const host = {
    requests: saved?.requests ?? [],
    running: saved?.running ?? false,
    edits: [], prompts: [], actions: [],
    save() { sessionStorage.setItem(KEY, JSON.stringify({ requests: this.requests, running: this.running })) },
    snapshot() {
      const current = acpStore.get().conversations[id]
      return { session: { ...current.session, status: this.running === 'starting' ? 'starting' : this.running ? 'running' : 'ready', connection: 'connected' }, revision: (current.revision ?? 0) + 1, createdAt: 1, base: null, blocks: current.blocks ?? [], permissions: [], requests: this.requests.map((request) => ({ ...request })), control: { ...(current.control ?? {}), actions: [], transfers: [] } }
    },
    publish() { this.save(); applyLiveSnapshot(this.snapshot()) },
    reset(requests, running) { this.requests = requests; this.running = running; this.edits = []; this.prompts = []; this.actions = []; this.publish() },
    /** The turn ends: the next message the host's rule allows starts, or none does. */
    endTurn() {
      this.requests = this.requests.map((request) => request.status === 'dispatching' ? { ...request, status: 'completed' } : request)
      const next = nextInLine(this.requests, false)
      this.requests = this.requests.map((request) => request === next ? { ...request, status: 'dispatching' } : request)
      this.running = Boolean(next)
      this.publish()
      return next?.text ?? null
    },
    /** Another device sends it now; \`tell\`: this window hears of it, else only the host knows. */
    sendElsewhere(requestId, tell) {
      this.requests = this.requests.map((request) => request.status === 'dispatching' ? { ...request, status: 'completed' } : request.id === requestId ? released({ ...request, status: 'dispatching' }) : request)
      this.running = true
      if (tell) this.publish()
      else this.save()
    },
    sent() { return this.requests.filter((request) => request.status === 'completed' || request.status === 'dispatching').map((request) => request.text) },
    order() { return this.requests.filter((request) => request.status === 'queued' || request.status === 'held').map((request) => request.id) },
  }
  window.__host = host
  delete window.mako.liveRead
  window.mako.liveSnapshot = async () => host.snapshot()
  window.mako.liveEditQueued = async (_id, input) => {
    host.edits.push(input)
    const request = host.requests.find((each) => each.id === input.requestId)
    if (!request) throw new Error('This queued message is no longer available.')
    if (request.status !== 'queued' && request.status !== 'held') throw new Error('This message has already started. Your queued edit was not applied.')
    if (request.text !== input.expectedText) throw new Error('This queued message changed. Review its latest text before editing.')
    const change = input.change
    const next = change.kind === 'pause' ? { ...request, status: 'held', editing: true }
      : change.kind === 'resume' ? released(request)
      : change.kind === 'edit' ? { ...request, status: 'queued', editing: undefined, text: change.text, attachments: change.attachments ?? request.attachments }
      : change.kind === 'remove' ? { ...request, status: 'canceled', editing: undefined } : request
    host.requests = host.requests.map((each) => each === request ? next : each)
    host.save()
    const reply = host.snapshot()
    if (host.loseReply) {
      host.loseReply = false
      host.publish()
      throw new Error('Pause reply lost')
    }
    if (host.delay && change.kind === 'pause') {
      host.delay = false
      host.publish()
      host.publish()
      await new Promise(resolve => { host.release = resolve })
    }
    return reply
  }
  window.mako.livePrompt = async (_id, requestId, text, attachments) => {
    host.prompts.push({ requestId, text, attachments })
    host.requests = [...host.requests, { id: requestId, text, attachments, status: 'queued' }]
    host.publish()
  }
  window.mako.liveAction = async (_id, input) => {
    host.actions.push(input)
    if (input.kind === 'steer-queued') host.requests = host.requests.map((each) => each.id === input.queuedRequestId ? { ...each, status: 'canceled' } : each)
    host.publish()
    return { input, digest: 'fixture', bindingId: id, queueStatus: 'queued', createdAt: 1, state: { kind: 'accepted' } }
  }
  if (saved) host.publish()
  return true
})()`

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The queued edit UI check", ms: 240_000 })
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}`)
      }
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  const frames = () => evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  const capture = async (name) => {
    await evaluate("document.fonts.ready")
    await frames()
    // The composer and the queue over it, the part of the page this is about.
    const box = await evaluate(`(() => { const r = document.querySelector('[data-composer]').getBoundingClientRect(); const q = document.querySelector('[aria-label="Queued messages"]')?.getBoundingClientRect(); const top = Math.max(0, Math.min(r.top, q?.top ?? r.top) - 24); return { x: Math.max(0, r.left - 8), y: top, width: Math.min(innerWidth, r.width + 16), height: r.bottom - top + 8 } })()`)
    const image = await capturedPage(page)
    const scale = image.getSize().width / (await evaluate("innerWidth"))
    await writeFile(join(root, name), image.crop({ x: Math.round(box.x * scale), y: Math.round(box.y * scale), width: Math.round(box.width * scale), height: Math.round(box.height * scale) }).toPNG())
  }
  /** The desk's two themes: dark is the class-less default, light its `.light` class. */
  const theme = (light) => evaluate(`document.documentElement.classList.toggle('light', ${light}); document.documentElement.style.colorScheme = '${light ? "light" : "dark"}'; true`)
  /**
   * A person's press on what `selector` names, in the queue row holding `text` (`press` in `lib/test-window.mjs`): it
   * fails if what it aimed at moved before the press landed, as a row's ↑ coming and going with the turn would move the
   * pencil beside it. The field is focused instead, its caret left where it was: what's checked is the draft's caret,
   * which a press would move.
   */
  const click = async (selector, text) => {
    // The field: the person clicks after its words, the caret at their end. Said so here rather than pressed at a
    // point, since where in the words a press lands is the field's layout, not what's checked; and the pencil, pressed
    // as a person does, took the focus, so a bare focus() would put the caret back where the field last had it.
    if (selector === ".composer-input") {
      await evaluate("(() => { const node = document.querySelector('.composer-input'); if (!node) throw new Error('Missing .composer-input'); node.focus(); node.setSelectionRange(node.value.length, node.value.length); return true })()")
      return
    }
    await press(page, selector, text === undefined ? {} : { text, textIn: ".group\\/queued" })
  }
  const key = async (name, code, keyCode, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: keyCode, modifiers, ...(type === "keyDown" && name === "Enter" && { text: "\r" }) })
  }
  const enter = (modifiers = 0) => key("Enter", "Enter", 13, modifiers)
  const escape = () => key("Escape", "Escape", 27)
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const field = () => evaluate("document.querySelector('.composer-input').value")
  /** The draft as the person left it: its words, its caret, and its chips. */
  const draft = () =>
    evaluate(`(() => { const input = document.querySelector('.composer-input'); return { text: input.value, caret: input.selectionStart, chips: [...document.querySelectorAll('.composer-box [aria-label^="Remove "]')].map((node) => node.getAttribute('aria-label')).sort() } })()`)
  const host = (code) => evaluate(`window.__host.${code}`)
  /**
   * The field as each frame drew it from now on, in this page: its text, its caret, and whether it's still the same
   * node. A failure prints these frames: on the runner they showed the draft back with its caret, then the caret moved
   * with no text written, by a frame the edit had asked for (`withoutFrames`).
   */
  const watchField = () =>
    evaluate(`(() => {
      if (window.__fieldFrames) return true
      const frames = (window.__fieldFrames = [])
      let node, last = ''
      const look = () => {
        const field = document.querySelector('.composer-input')
        if (field) {
          const seen = field.value + ' @' + field.selectionStart + (field === node ? '' : ' (new node)')
          if (seen !== last) frames.push({ at: Math.round(performance.now()), seen })
          last = seen
          node = field
        }
        if (frames.length > 400) frames.splice(0, 100)
        requestAnimationFrame(look)
      }
      requestAnimationFrame(look)
      return true
    })()`)
  /**
   * `steps` with no animation frame between them: the page's frames are held, then run in order, as a window that
   * draws rarely runs them. The runner's hidden window drew no frame between the pencil and Cancel, and the frame the
   * edit had asked for, to put the caret at the end of its words, ran after the draft came back (CI, 2026-12-07). Here
   * every window does that. `back` is the text the field holds once the edit is over.
   */
  const withoutFrames = async (back, steps) => {
    await evaluate(`(() => {
      const held = (window.__heldFrames = [])
      // Kept as \`__makoFrame\` too: a press (\`press\`, test-window.mjs) aims by the frames the browser draws.
      const ask = (window.__askFrame = window.__makoFrame = window.requestAnimationFrame)
      const cancel = (window.__cancelFrame = window.cancelAnimationFrame)
      let id = 0
      window.requestAnimationFrame = (callback) => (held.push({ id: --id, callback }), id)
      window.cancelAnimationFrame = (handle) => {
        const at = held.findIndex((each) => each.id === handle)
        if (at >= 0) held.splice(at, 1)
        else cancel.call(window, handle)
      }
      return true
    })()`)
    try {
      await steps()
      await until(`document.querySelector('.composer-input').value === ${JSON.stringify(back)}`, "the draft's words back, no frame drawn")
    } finally {
      await evaluate(`(() => {
        window.requestAnimationFrame = window.__askFrame
        window.cancelAnimationFrame = window.__cancelFrame
        delete window.__makoFrame
        for (const { callback } of window.__heldFrames) requestAnimationFrame(callback)
        return true
      })()`)
    }
    await frames()
  }
  /** The draft back exactly as `before`; when it isn't, the field's last frames first. */
  const draftBack = async (before, what) => {
    const now = await draft()
    if (!isDeepStrictEqual(now, before)) console.error(`${what}: the field's last frames ${JSON.stringify(await evaluate("(window.__fieldFrames ?? []).slice(-12)"))}`)
    assert.deepEqual(now, before, what)
  }
  const queued = (id, text, extra = {}) => ({ id, text, attachments: [], status: "queued", ...extra })
  /**
   * Each shown row's pencil box and the width its words have. The words give the actions their room: an ↑ that took
   * its room only as it showed narrowed them, so a message near the width wrapped to a second line and the rows below
   * moved down, under a pointer on its way to one of their pencils.
   */
  const ROWS = `[...document.querySelectorAll('[aria-label="Queued messages"] [data-queued-action="edit"]')].map((node) => { const pencil = node.getBoundingClientRect(); return { pencil: [pencil.x, pencil.y], words: node.parentElement.parentElement.querySelector('p').getBoundingClientRect().width } })`
  const STEERS_SHOWN = `(() => { const steers = [...document.querySelectorAll('[aria-label="Queued messages"] [data-queued-action="steer"]')]; return steers.length > 0 && steers.length === document.querySelectorAll('[aria-label="Queued messages"] [data-queued-action="edit"]').length && steers.every((node) => getComputedStyle(node).visibility === "visible") })()`
  /** Nothing in the queue still sliding or fading in. */
  const QUEUE_STILL = `!document.getAnimations().some((each) => each.playState === "running" && each.effect?.target instanceof Element && document.querySelector('[aria-label="Queued messages"]')?.contains(each.effect.target))`
  /**
   * A turn running, and three messages queued behind it; the middle one carries a file. The rows draw first with the
   * turn still starting, then it runs and each row's ↑ shows, and nothing in the rows moves or narrows as it does: drawn
   * only once it showed, the ↑ took its room from the words, and a pencil pressed just then went down on the pencil and
   * came up elsewhere, the press lost (a Linux runner, 2026-12-08).
   */
  const scene = async () => {
    await host(`reset(${JSON.stringify([
      { id: RUNNING, text: "Review the routing changes", attachments: [], status: "dispatching" },
      queued(FIRST, "Then check the docs build"),
      queued(EDITED, "Fix the retry boundary", { attachments: [{ name: "trace.png", mimeType: "image/png", size: 68, path: "/fixture/trace.png" }] }),
      queued(LAST, "Then update the changelog"),
    ])}, 'starting'), true`)
    await until(`document.querySelectorAll('[aria-label="Queued messages"] [data-queued-action="edit"]').length === 2`, "the queue's two rows shown")
    await until(QUEUE_STILL, "the queue's rows in place")
    const before = await evaluate(ROWS)
    await host("running = true, __host.publish(), true")
    await until(STEERS_SHOWN, "each queued row's ↑ into the running turn")
    await until(QUEUE_STILL, "the queue's rows in place")
    assert.deepEqual(await evaluate(ROWS), before, "each row's pencil holds still, and its words keep their width, as its ↑ shows")
  }
  /**
   * A draft with words, an @ mention and a file chip (already staged, so nothing races the steps after it), and the
   * caret in the middle of it.
   */
  const writeDraft = async () => {
    const chip = { id: "notes", index: 1, reference: "[notes.txt]", name: "notes.txt", mimeType: "text/plain", kind: "text", size: 13, stagedPath: "/retained/notes.txt" }
    await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', { detail: { text: 'Ask about @src/router/guard.ts and [notes.txt] the flaky test', attachments: [${JSON.stringify(chip)}] } })); true`)
    await until(`Boolean(document.querySelector('.composer-box [aria-label="Remove notes.txt"]')) && document.querySelector('.composer-input').value.includes('flaky')`, "the draft's file chip")
    await frames()
    await evaluate("(() => { const input = document.querySelector('.composer-input'); input.focus(); input.setSelectionRange(10, 10); return true })()")
    await frames()
    return draft()
  }
  // Pushes can beat the pause reply by many frames. The newer revision must win.
  const delayedEdit = async () => {
    await host("delay = true")
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until("Boolean(window.__host.release)", "the hold before the pause reply")
    await frames()
    const panel = await evaluate(`document.querySelector('[aria-label="Queued messages"]').innerText`)
    assert.doesNotMatch(panel, /another device|Resume/, "a local hold cannot offer to send the original")
    assert.match(panel, /Opening/)
    assert.equal(await evaluate("Boolean(document.querySelector('[data-queued-action=edit]:enabled'))"), false)
    const revision = "import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[acpStore.get().activeKey].revision)"
    const pushed = await evaluate(revision)
    await host("release()")
    await until("Boolean(document.querySelector('[data-queued-edit]'))", "the confirmed edit")
    assert.equal(await evaluate(revision), pushed, "the older reply cannot roll back a newer push")
  }
  const existingHold = async (cancel) => {
    await scene()
    await host("loseReply = true")
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until("document.body.innerText.includes('Pause reply lost')", "the lost pause reply")
    const panel = await evaluate(`document.querySelector('[aria-label="Queued messages"]').innerText`)
    assert.match(panel, /Paused for editing/)
    assert.doesNotMatch(panel, /another device/)
    assert.deepEqual(await host("edits.map(each => each.change.kind)"), ["pause"], "no automatic retry or release")
    // Another window with the same hold is indistinguishable. Cancel must leave it alone.
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until(`Boolean(document.querySelector('${cancel}'))`, "editing a held message")
    await click(cancel)
    await until(`!document.querySelector('${cancel}')`, "the existing hold after Cancel")
    assert.deepEqual(await host("edits.map(each => each.change.kind)"), ["pause", "pause"])
    assert.equal(await host("endTurn()"), "Then check the docs build")
    assert.equal(await host("endTurn()"), null)

    // A separate editor saves while our field has unsaved changes. A reconnect repeats the snapshot.
    await scene()
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until(`Boolean(document.querySelector('${cancel}'))`, "editing before a concurrent save")
    await frames()
    await type(" (local change)")
    await host(`requests.find(each => each.id === '${EDITED}').text = "A concurrent save"`)
    await host("publish()")
    await host("publish()")
    await until("document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'changed'", "the concurrent save")
    assert.match(await evaluate("document.querySelector('.composer-input, .web-composer-input').value"), /local change/)
    await click(cancel)
    await until(`!document.querySelector('${cancel}')`, "canceling after a concurrent save")
    assert.deepEqual(await host("edits.map(each => each.change.kind)"), ["pause"], "Cancel never releases the changed hold")
  }
  const load = async () => {
    await navigate(window, `${base}/scripts/live-workflow.html`).catch((error) => {
      if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
    })
    await until("Boolean(document.querySelector('.composer-input'))", "the composer")
    await evaluate(HOST)
    await theme(false)
  }

  try {
    await load()
    await evaluate("sessionStorage.clear(); localStorage.clear(); true")
    await load()
    await scene()
    await until(`document.querySelectorAll('[aria-label="Queued messages"] [data-queued-action="edit"]').length === 2`, "the queue's rows")

    // 1. The pencil: the message in the field, the draft aside, the row marked; the host holds it.
    const before = await writeDraft()
    assert.ok(before.text.includes("@src/router/guard.ts") && before.chips.includes("Remove notes.txt"), `the draft: ${JSON.stringify(before)}`)
    await delayedEdit()
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "the editing line")
    await until(`document.querySelector('.composer-input').value.includes('Fix the retry boundary')`, "the message in the field")
    const loaded = await draft()
    assert.deepEqual(loaded.chips, ["Remove trace.png"], "the message's own file, and none of the draft's")
    assert.ok(!loaded.text.includes("flaky"), "the draft is aside")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-queued-editing]')?.textContent.includes('Fix the retry boundary'))"), true, "its row stays, marked")
    assert.deepEqual(await host("edits.map((each) => each.change.kind)"), ["pause"])
    await capture("editing-dark.png")
    await theme(true)
    await capture("editing-light.png")
    await theme(false)
    console.log("Pencil: the message in the composer, the draft aside, its row marked, held on the host")

    // 2. The turn ends mid-edit: what was ahead of it goes; it and what's behind it wait, through another turn end.
    assert.equal(await host("endTurn()"), "Then check the docs build")
    assert.equal(await host("endTurn()"), null, "nothing goes past the message being edited")
    assert.deepEqual(await host("sent()"), ["Review the routing changes", "Then check the docs build"])
    assert.deepEqual(await host("order()"), [EDITED, LAST])
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "still editing after the turn ended")
    console.log("Turn end: the queue waits for the edit, and what's behind it too")

    // 3. Another Thread opened mid-edit and back: the edit is where it was.
    await click(".composer-input")
    await evaluate("(() => { const input = document.querySelector('.composer-input'); input.setSelectionRange(input.value.indexOf('Fix the retry boundary') + 'Fix the retry boundary'.length, input.value.indexOf('Fix the retry boundary') + 'Fix the retry boundary'.length); return true })()")
    await type(", and add a test")
    const edited = await field()
    await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => { window.__elsewhere = acpStore.get().activeKey; acpStore.set({ activeKey: null }); return true })`)
    await until("!document.querySelector('[data-queued-edit]')", "another composer")
    await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => { acpStore.set({ activeKey: window.__elsewhere }); return true })`)
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing' && document.querySelector('.composer-input').value === ${JSON.stringify(edited)}`, "the edit back as it was")

    // 4. A reload: the edit and the draft aside both come back.
    await load()
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing' && document.querySelector('.composer-input').value === ${JSON.stringify(edited)}`, "the edit after a reload")
    assert.deepEqual(await host("order()"), [EDITED, LAST], "still held after the reload")
    console.log("Thread switch and reload: the edit comes back as it was left")
    await watchField()

    // 5. Enter saves: in its place, the draft back exactly; the queue goes on, in order.
    await click(".composer-input")
    await enter()
    await until("!document.querySelector('[data-queued-edit]')", "the edit saved")
    await draftBack(before, "the draft back exactly: words, mention, file, caret")
    const save = await host("edits.at(-1)")
    assert.equal(save.change.kind, "edit")
    assert.ok(save.change.text.startsWith("Fix the retry boundary, and add a test"), save.change.text)
    assert.deepEqual(save.change.attachments.map((each) => each.name), ["trace.png"], "its file goes with it")
    assert.deepEqual(await host("order()"), [EDITED, LAST], "in its own place")
    assert.match(await host("endTurn()"), /^Fix the retry boundary, and add a test/)
    assert.equal(await host("endTurn()"), "Then update the changelog")
    console.log("Save: in its place, the queue goes on in order, the draft back exactly")
    // `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): the draft set aside for an
    // edit comes back exactly, through a turn's end, another Thread, a reload and the save.
    if (process.env.MAKO_UI_SMOKE === "1") {
      guard.done()
      app.exit(0)
      return
    }

    // 6. Escape cancels: it goes as it was, the draft back exactly.
    const words = await field()
    await scene()
    await withoutFrames(words, async () => {
      await click('[data-queued-action="edit"]', "Fix the retry boundary")
      await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "editing again")
      await click(".composer-input")
      await type(" with words that won't stay")
      await escape()
    })
    await until("!document.querySelector('[data-queued-edit]')", "the edit canceled")
    await draftBack(before, "Escape: the draft back exactly")
    assert.equal(await host("edits.at(-1).change.kind"), "resume")
    assert.deepEqual(await host("order()"), [FIRST, EDITED, LAST], "canceled, all in line as they were")
    assert.equal(await host("requests.find((each) => each.id === '" + EDITED + "').text"), "Fix the retry boundary")
    // The Cancel button the same.
    await withoutFrames(words, async () => {
      await click('[data-queued-action="edit"]', "Then check the docs build")
      await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "editing the first")
      await click("[data-queued-edit-cancel]")
    })
    await until("!document.querySelector('[data-queued-edit]')", "Cancel")
    await draftBack(before, "Cancel: the draft back exactly")
    console.log("Escape and Cancel: the message as it was, the draft back exactly")

    // 7. ⌘↩ saves it into the running turn, as the row's ↑ does.
    await withoutFrames(words, async () => {
      await click('[data-queued-action="edit"]', "Fix the retry boundary")
      await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "editing to steer")
      await click(".composer-input")
      await type(" now")
      await enter(4)
    })
    await until("window.__host.actions.length === 1", "the steer")
    const steer = await host("actions[0]")
    assert.equal(steer.kind, "steer-queued")
    assert.equal(steer.queuedRequestId, EDITED)
    assert.match(steer.text, /^Fix the retry boundary .* now\n/, "the edited words, the file's chip kept")
    await until("!document.querySelector('[data-queued-edit]')", "the edit done")
    await draftBack(before, "⌘↩: the draft back exactly")
    console.log("⌘↩: saved and steered into the running turn")

    // 8. Sent elsewhere before the save, heard here: "Already sent", and Enter sends the words as a new message.
    await scene()
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "editing for the race")
    await click(".composer-input")
    await type(" (second try)")
    await host(`sendElsewhere(${JSON.stringify(EDITED)}, true)`)
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'sent'`, "Already sent")
    assert.match(await evaluate("document.querySelector('[data-queued-edit]').textContent"), /Already sent.*Send this as a new message/)
    await capture("already-sent-dark.png")
    await theme(true)
    await capture("already-sent-light.png")
    await theme(false)
    await click(".composer-input")
    await enter()
    await until("window.__host.prompts.length === 1", "sent as a new message")
    assert.match(await host("prompts[0].text"), /^Fix the retry boundary .* \(second try\)\n/)
    await until("!document.querySelector('[data-queued-edit]')", "the edit done")
    await draftBack(before, "the draft back exactly after sending it new")

    // 9. Sent before the save and only the host knew: the save is refused, the words stay, and the one action sends them.
    await scene()
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'editing'`, "editing for the silent race")
    await click(".composer-input")
    await type(" (third try)")
    await host(`sendElsewhere(${JSON.stringify(EDITED)}, false)`)
    await enter()
    await until(`document.querySelector('[data-queued-edit]')?.dataset.queuedEdit === 'sent'`, "Already sent, from the refusal")
    assert.match(await field(), /^Fix the retry boundary .* \(third try\)$/, "the edit is kept, never dropped")
    await click("[data-queued-edit-action]")
    await until("window.__host.prompts.length === 1", "the one action sent it")
    assert.match(await host("prompts[0].text"), /^Fix the retry boundary .* \(third try\)\n/)
    await until("!document.querySelector('[data-queued-edit]')", "the edit done")
    await draftBack(before, "the draft back exactly after the race")
    console.log("Race: Already sent · Send this as a new message, heard first or told by the refusal")

    await existingHold("[data-queued-edit-cancel]")

    // 10. The phone's composer, the same flow: the edit holds the queue, ✓ saves it in place, the draft comes back.
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    const phone = async (theme) => {
      await navigate(window, `${base}/scripts/phone-composer.html?theme=${theme}`).catch((error) => {
        if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
      })
      await until("Boolean(document.querySelector('.web-composer-input'))", "the phone's composer")
      await evaluate(HOST)
    }
    await evaluate("sessionStorage.clear(); localStorage.clear(); true")
    await phone("dark")
    await scene()
    await until(`document.querySelectorAll('[data-queued-action="edit"]').length === 2`, "the phone's queue")
    await evaluate("document.querySelector('.web-composer-input').focus(); true")
    await type("Ask about the flaky test")
    await evaluate("(() => { const input = document.querySelector('.web-composer-input'); input.setSelectionRange(5, 5); return true })()")
    const phoneDraft = () => evaluate("(() => { const input = document.querySelector('.web-composer-input'); return { text: input.value, caret: input.selectionStart } })()")
    const phoneBefore = await phoneDraft()
    await delayedEdit()
    await until(`document.querySelector('.web-composer-editing')?.dataset.queuedEdit === 'editing' && document.querySelector('.web-composer-input').value === 'Fix the retry boundary'`, "the phone editing the message")
    assert.deepEqual(await host("edits.map((each) => each.change.kind)"), ["pause"])
    assert.equal(await host("endTurn()"), "Then check the docs build")
    assert.equal(await host("endTurn()"), null, "on the phone too, nothing goes past the message being edited")
    await frames()
    await writeFile(join(root, "phone-editing-dark.png"), (await capturedPage(page)).toPNG())
    await evaluate("(() => { const input = document.querySelector('.web-composer-input'); input.focus(); input.setSelectionRange(input.value.length, input.value.length); return true })()")
    await type(", and add a test")
    await enter(4)
    await until("!document.querySelector('.web-composer-editing')", "the phone's edit saved")
    const phoneSave = await host("edits.at(-1)")
    assert.equal(phoneSave.change.kind, "edit")
    assert.equal(phoneSave.change.text, "Fix the retry boundary, and add a test")
    assert.equal(phoneSave.change.attachments, undefined, "the phone keeps the files it had")
    assert.deepEqual(await host("order()"), [EDITED, LAST], "in its own place")
    await until(`document.querySelector('.web-composer-input').value === ${JSON.stringify(phoneBefore.text)}`, "the phone's draft back")
    assert.deepEqual(await phoneDraft(), phoneBefore, "the phone's draft back exactly, its caret too")
    assert.match(await host("endTurn()"), /^Fix the retry boundary, and add a test/)
    // And light, for the screenshot.
    await phone("light")
    await scene()
    await click('[data-queued-action="edit"]', "Fix the retry boundary")
    await until(`document.querySelector('.web-composer-editing')?.dataset.queuedEdit === 'editing'`, "the phone editing, light")
    await frames()
    await writeFile(join(root, "phone-editing-light.png"), (await capturedPage(page)).toPNG())
    await click(".web-composer-editing-cancel")
    await until("!document.querySelector('.web-composer-editing')", "the phone's Cancel")
    assert.equal(await host("edits.at(-1).change.kind"), "resume")
    await existingHold(".web-composer-editing-cancel")
    console.log("Phone: the edit holds the queue, ✓ saves in place, the draft back exactly")
  } catch (error) {
    await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG()).catch(() => {})
    throw error
  }
  guard.done()
  app.exit(0)
}
