import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, pageIdle, press as pressAt } from "./lib/test-window.mjs"

/**
 * The composer's own undo and redo (`draft-history.ts`), pressed for real against the production components on the
 * mock bridge. The desk's field shows chips as labels and re-renders its text from the draft, which leaves Chromium's
 * own undo with nothing, so each of these is undone with ⌘Z and redone with ⇧⌘Z from the draft's history, the caret
 * or selection back where it was each time:
 * - a suggested prompt taken with Tab, then typing in word steps;
 * - a conversation picked from `@` (a chip), and the chip taken out by Backspace;
 * - a pasted picture, its chip and tile going and coming back with its record;
 * - an IME composition straight after a chip: the field untouched while it composes, the commit one step with the
 *   chip's space;
 * - the Edit menu's Undo and Redo (`mako:edit`), run in the window as the desktop's menu does;
 * - the phone's composer, a suggestion taken and typing undone the same way.
 * The child runs under a scratch HOME. Run by hand: `node scripts/test-composer-undo-ui.mjs`.
 */

const SUGGESTION = "Run the full suite and open a pull request"

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-composer-undo-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-composer-undo-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  await mkdir(join(root, "home"), { recursive: true })
  const env = { ...withoutAccounts(process.env), HOME: join(root, "home"), MAKO_UI_TEST_ROOT: root, MAKO_UI_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const shots = process.env.MAKO_UI_SHOTS
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 820, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Composer undo UI verification exceeded its 180-second limit")
    app.exit(1)
  }, 180_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const until = async (code, label = code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "composer-undo-failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}; the field holds ${JSON.stringify(await evaluate(`document.querySelector(${JSON.stringify(field)})?.value`))}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  let field = ".composer-input"
  const send = (params) => page.debugger.sendCommand("Input.dispatchKeyEvent", params)
  /** A key pressed for real; `modifiers` 4 is ⌘, 8 is ⇧. */
  const press = async (key, code, windowsVirtualKeyCode, modifiers = 0, commands) => {
    await send({ type: "rawKeyDown", key, code, windowsVirtualKeyCode, modifiers, ...(commands && { commands }) })
    await send({ type: "keyUp", key, code, windowsVirtualKeyCode, modifiers })
    await frames()
  }
  /** A person's press on `selector` (`press` in `lib/test-window.mjs`), failing if it moved between aim and press. */
  const tap = (selector) => pressAt(page, selector)
  /** Each character typed as its own key, as a person types, a little apart. */
  const typeKeys = async (text) => {
    for (const character of text) {
      await send({ type: "keyDown", key: character, text: character, unmodifiedText: character })
      await send({ type: "keyUp", key: character })
    }
    await frames()
  }
  const undo = () => press("z", "KeyZ", 90, 4)
  const redo = () => press("z", "KeyZ", 90, 4 | 8)
  const backspace = () => press("Backspace", "Backspace", 8, 0, ["deleteBackward"])
  const state = () => evaluate(`(() => {const input=document.querySelector(${JSON.stringify(field)}); return {value: input.value, start: input.selectionStart, end: input.selectionEnd}})()`)
  /** The field shows `value` with the selection at `start`..`end` (a caret when `end` is left out). */
  const holds = async (value, start, end = start, label = value) => {
    await until(`document.querySelector(${JSON.stringify(field)}).value === ${JSON.stringify(value)}`, label)
    await frames()
    const now = await state()
    assert.deepEqual({ start: now.start, end: now.end }, { start: start ?? now.value.length, end: end ?? now.value.length }, `${label}: the selection in ${JSON.stringify(now.value)}`)
  }
  const draft = () => evaluate("import('/src/state/drafts.ts').then(({draftsStore}) => draftsStore.get().drafts.toSorted((a, b) => b.updatedAt - a.updatedAt)[0]?.text ?? '')")
  const tiles = () => evaluate("document.querySelectorAll('[aria-label=\"Attachments\"] [aria-label^=\"Preview \"]').length")
  const conversation = "c10d0c10-0001-4000-8000-00000000c10d"

  try {
    // --- The desk ---------------------------------------------------------------------------------------------------
    await navigate(window, `${base}?mock&cloud=signed-in&invited&app=cloud-thread&prompt-suggestion&events`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the composer")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => { acp.open(personNow(), ${JSON.stringify(conversation)}); return true })`)
    await until(`document.querySelector('.composer-input')?.placeholder === ${JSON.stringify(SUGGESTION)}`, "the suggestion")
    await evaluate("document.querySelector('.composer-input').focus(), true")

    // A suggestion taken with Tab is one step.
    await press("Tab", "Tab", 9)
    await holds(SUGGESTION, SUGGESTION.length, SUGGESTION.length, "Tab took the suggestion")
    await undo()
    await holds("", 0, 0, "undo puts the suggestion back")
    await redo()
    await holds(SUGGESTION, SUGGESTION.length, SUGGESTION.length, "redo takes it again")
    await press("a", "KeyA", 65, 4, ["selectAll"])
    await backspace()
    await holds("", 0, 0, "a selection deleted")
    await undo()
    await holds(SUGGESTION, 0, SUGGESTION.length, "undo brings the words back, selected as they were")
    await backspace()
    await holds("", 0, 0, "deleted again")

    // Typing, undone a word at a time.
    await typeKeys("Fix the bug")
    await holds("Fix the bug", 11)
    await undo()
    await holds("Fix the ", 8, 8, "undo takes the last word")
    await undo()
    await holds("Fix ", 4, 4, "and the one before")
    await redo()
    await holds("Fix the ", 8)
    await redo()
    await holds("Fix the bug", 11)

    // A conversation picked from `@` is one step, its chip a label in the field and its token in the draft.
    await typeKeys(" @")
    await until("document.querySelectorAll('[data-mention-menu] [role=option]').length > 0", "the @ menu's rows")
    await press("Enter", "Enter", 13)
    await until("!document.querySelector('[data-mention-menu]') && (document.querySelector('.composer-input').value.match(/@/g) ?? []).length === 1 && document.querySelector('.composer-input').value.length > 'Fix the bug @'.length", "a chip picked")
    const picked = await state()
    const withChip = await draft()
    assert.notEqual(withChip, picked.value, "the draft keeps the chip's token, the field its label")
    assert.equal(picked.start, picked.value.length, "the caret after the chip")
    await undo()
    await holds("Fix the bug @", 13, 13, "undo takes the chip back to what was typed")
    await redo()
    await holds(picked.value, picked.start, picked.end, "redo puts the chip back")
    assert.equal(await draft(), withChip)

    // Backspace against the chip takes it out whole, one step; undo puts it back, selected as Backspace took it.
    const chipStart = "Fix the bug ".length
    const chipEnd = picked.value.trimEnd().length
    await evaluate(`document.querySelector('.composer-input').setSelectionRange(${chipEnd}, ${chipEnd}), true`)
    await backspace()
    await until(`!document.querySelector('.composer-input').value.includes('@')`, "the chip went whole")
    await undo()
    await holds(picked.value, chipStart, chipEnd, "undo brings the chip back")
    assert.equal(await draft(), withChip, "with its token")
    await redo()
    await until(`!document.querySelector('.composer-input').value.includes('@')`, "redo takes it out again")
    await undo()
    await holds(picked.value, chipStart, chipEnd)
    const shot = async (name) => writeFile(join(shots, `composer-undo-${name}.png`), (await capturedPage(page)).toPNG())
    await shot("chip-back")

    // A pasted picture: its chip and tile go with one undo and come back with one redo.
    await evaluate("(() => {const input=document.querySelector('.composer-input'); input.setSelectionRange(input.value.length, input.value.length)})(), true")
    const beforePaste = await state()
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    await evaluate(`(() => {const data=new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}), ch=>ch.charCodeAt(0))], 'shot.png', {type:'image/png'})); document.querySelector('.composer-input').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))})(), true`)
    await until(`document.querySelector('.composer-input').value.includes('@shot.png')`, "the picture's chip")
    await until("document.querySelectorAll('[aria-label=\"Attachments\"] [aria-label^=\"Preview \"]').length === 1", "the picture's tile")
    const pasted = await draft()
    assert.match(pasted, /@ctx:[\w-]+/, "the draft holds the picture's record")
    await undo()
    await holds(beforePaste.value, beforePaste.start, beforePaste.end, "undo takes the paste out")
    await until("document.querySelectorAll('[aria-label=\"Attachments\"] [aria-label^=\"Preview \"]').length === 0", "the tile goes with it")
    await redo()
    await until(`document.querySelector('.composer-input').value.includes('@shot.png')`, "redo brings the chip back")
    await until("document.querySelectorAll('[aria-label=\"Attachments\"] [aria-label^=\"Preview \"]').length === 1", "and its tile")
    assert.equal(await draft(), pasted, "with the same record")
    assert.equal(await tiles(), 1)
    await shot("paste-back")

    // An IME composition straight after a chip, no space typed first: nothing touches the field while it composes, the
    // commit is one step, and the space the chip needs lands with it (`editDraftView`). Setting the field
    // mid-composition broke Japanese, Chinese and Korean typed against a chip.
    await evaluate("(() => {const input=document.querySelector('.composer-input'); input.setSelectionRange(input.value.length, input.value.length)})(), true")
    const beforeIme = await state()
    assert.ok(beforeIme.value.endsWith("@shot.png"), "the field ends with the chip")
    const draftBeforeIme = await draft()
    const steps = `import('/src/lib/draft-history.ts').then(({draftHistory}) => import('/src/state/drafts.ts').then(({draftsStore}) => draftHistory(draftsStore.get().drafts.toSorted((a, b) => b.updatedAt - a.updatedAt)[0].key).steps))`
    const stepsBefore = await evaluate(steps)
    for (const reading of ["に", "にほ", "にほん"]) {
      await page.debugger.sendCommand("Input.imeSetComposition", { text: reading, selectionStart: reading.length, selectionEnd: reading.length })
      await frames()
      await holds(beforeIme.value + reading, beforeIme.value.length + reading.length, beforeIme.value.length + reading.length, "the field is the IME's while it composes")
    }
    assert.equal(await draft(), draftBeforeIme, "the draft waits for the commit")
    assert.equal(await evaluate(steps), stepsBefore, "no step while it composes")
    await page.debugger.sendCommand("Input.insertText", { text: "日本" })
    await until(`document.querySelector('.composer-input').value === ${JSON.stringify(beforeIme.value + " 日本")}`, "the commit, a space after the chip")
    await holds(`${beforeIme.value} 日本`, beforeIme.value.length + 3)
    // Whatever the commit queued has run: a second step would be in by now.
    await pageIdle(page)
    assert.equal(await evaluate(steps), stepsBefore + 1, "the composition is one step")
    await undo()
    await holds(beforeIme.value, beforeIme.start, beforeIme.end, "one undo takes the whole composition")
    await redo()
    await holds(`${beforeIme.value} 日本`, beforeIme.value.length + 3)

    // The Edit menu's Undo and Redo, as the desktop's main process runs them: the composer answers and says so, so
    // Chromium's own undo isn't run after it.
    const menu = (way) => evaluate(`dispatchEvent(new CustomEvent("mako:edit", { detail: "${way}", cancelable: true }))`)
    assert.equal(await menu("undo"), false, "the composer takes the menu's Undo")
    await holds(beforeIme.value, beforeIme.start, beforeIme.end, "the menu's Undo")
    assert.equal(await menu("redo"), false)
    await holds(`${beforeIme.value} 日本`, beforeIme.value.length + 3, beforeIme.value.length + 3, "the menu's Redo")
    // Undo goes all the way back through every step to the suggestion, then stops.
    for (let i = 0; i < 20; i++) await undo()
    await holds("", 0, 0, "everything undone")
    await shot("desk")

    // A sent message never comes back with ⌘Z.
    await typeKeys("sent")
    await evaluate("(async () => {const {getMako}=await import('/src/lib/bridge.ts'); const mako=getMako(); mako.livePrompt=async () => undefined; return true})()")
    await press("Enter", "Enter", 13)
    await until("document.querySelector('.composer-input').value === ''", "the message sent")
    await undo()
    await frames()
    assert.equal((await state()).value, "", "a sent message stays sent")

    // --- The phone ------------------------------------------------------------------------------------------------
    field = ".web-composer-input"
    window.setSize(393, 852)
    await evaluate("localStorage.clear(), true").catch(() => undefined)
    await navigate(window, `${new URL("scripts/phone-composer.html", base).href}?theme=dark&prompt-suggestion`)
    await until(`document.querySelector('.web-composer-input')?.placeholder === ${JSON.stringify(SUGGESTION)}`, "the phone's suggestion")
    await evaluate("document.querySelector('.web-composer-input').focus(), true")
    await tap("[data-suggestion-key]")
    await holds(SUGGESTION, SUGGESTION.length, SUGGESTION.length, "a tap took it")
    await typeKeys(" now")
    await holds(`${SUGGESTION} now`, SUGGESTION.length + 4)
    await undo()
    await holds(`${SUGGESTION} `, SUGGESTION.length + 1, SUGGESTION.length + 1, "the phone undoes the last word")
    await undo()
    await holds(SUGGESTION, SUGGESTION.length, SUGGESTION.length)
    await undo()
    await holds("", 0, 0, "and the suggestion")
    await redo()
    await holds(SUGGESTION, SUGGESTION.length, SUGGESTION.length, "the phone redoes")
    await shot("phone")
    console.log(`Composer undo UI: ok (screenshots in ${shots})`)
  } finally {
    clearTimeout(watchdog)
    app.exit(process.exitCode ?? 0)
  }
}
