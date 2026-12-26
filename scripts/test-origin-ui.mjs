import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A press carries its origin past what it awaits (`screen-origin.ts`), on the mock desk's Apex scene
 * (`?mock&app=apex&events`), each time with the menu bar asking for a conversation this window doesn't list yet:
 *
 * - The composer's Send, of a message addressed to an Apex with `@` while its attachment is still staging, and the ask
 *   made before the staging ends. The Apex opens once the send is taken, as the window's, since the person was asked
 *   something since, so the ask still stands and opens its conversation once it's listed. An origin taken once the
 *   staging ended would open the Apex as the person's and drop the ask.
 * - The same Send with the ask made before the press: the press is the person's newer act, so the Apex opens as
 *   theirs and the ask goes. Sent as the window's (`WINDOW`), the ask would stay held over what they chose.
 * - New Apex's Make Apex, the host slow to make it, and the ask made meanwhile: the new Apex opens as the window's
 *   and the ask still stands. An origin taken once the host answered would drop it.
 *
 * `--url <base>` uses a running Vite server instead of starting one.
 */

const APEX = "1ead1ead-2000-4000-8000-000000001ead"
const ASKED = "0a5c0a5c-3000-4000-8000-0000000a5c00"
const ASKED_BEFORE = "0a5c0a5c-3000-4000-8000-0000000a5c01"
const ASKED_MEANWHILE = "0a5c0a5c-3000-4000-8000-0000000a5c02"

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-origin-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-origin-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The origin UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } }), 1440, 900)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The origin UI check", ms: 180_000 })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}; the screen is in ${join(root, "failure.png")}`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const key = (keyCode) => {
    page.sendInputEvent({ type: "keyDown", keyCode })
    page.sendInputEvent({ type: "keyUp", keyCode })
  }

  await navigate(window, `${base}/?mock&app=apex&events`)
  await until("Boolean(document.querySelector('[data-composer] textarea')) && Boolean(globalThis.makoMockHost)", "the desk")
  // The modules the page already runs, read once so the checks below see the same stores.
  await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/apexes.ts'), import('/src/state/open-when-listed.ts'), import('/src/state/screen-origin.ts')])
    .then(([acp, apexes, listed, origin]) => {
      window.originCheck = { acp, apexes, listed, origin }
      // Lists a conversation this window didn't know, as the host does once another device's reaches it.
      window.originCheck.list = (id, title) => {
        const listed = {
          session: { id, harness: "claude", cwd: "/Users/someone/mobile", title, status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
          revision: 0, createdAt: Date.now() - 60000,
        }
        const read = window.mako.liveSnapshot
        window.mako.liveSnapshot = async (asked) => asked === id ? { ...listed, base: null, blocks: [], permissions: [], requests: [] } : read(asked)
        globalThis.makoMockHost.emit({ type: "live-listed", summaries: [listed] })
        return true
      }
      return true
    })`)
  const ask = async (id) => {
    await evaluate(`(globalThis.makoMockHost.emit({ type: "app-open-conversation", id: ${JSON.stringify(id)} }), true)`)
    await until(`originCheck.listed.heldOpen()?.id === ${JSON.stringify(id)}`, `the menu bar's ask for ${id} held`)
  }
  const toApex = async (text) => {
    await evaluate("document.querySelector('[data-composer] textarea').focus(), true")
    await page.insertText("@Mobile")
    await until(`[...document.querySelectorAll('[data-mention-menu] [data-index]')].some((row) => row.innerText.includes('Mobile polish'))`, "the Apex in the @ menu")
    await evaluate(`[...document.querySelectorAll('[data-mention-menu] [data-index]')].find((row) => row.innerText.includes('Mobile polish')).click(), true`)
    await until(`Object.values(originCheck.apexes.apexAddresseeStore.get().to).some((to) => to.conversation === ${JSON.stringify(APEX)})`, "the message addressed to the Apex")
    await page.insertText(text)
  }
  // On another conversation of the scene than the Apex's, so the Apex opening changes what's on screen.
  await until(`Object.values(originCheck.acp.acpStore.get().conversations).some((each) => each.kind === "live" && each.key !== ${JSON.stringify(APEX)})`, "the scene's conversations")
  await evaluate(`(() => {
    const { acp, origin } = originCheck
    const other = Object.values(acp.acpStore.get().conversations).find((each) => each.kind === "live" && each.key !== ${JSON.stringify(APEX)})
    acp.acp.open(origin.personNow(), other.key)
    return true
  })()`)
  await until(`originCheck.acp.acpStore.get().activeKey && originCheck.acp.acpStore.get().activeKey !== ${JSON.stringify(APEX)}`, "another conversation on screen")
  const shown = await evaluate("originCheck.acp.acpStore.get().activeKey")

  // Addressed to the Apex with `@`, as the person picks it.
  await toApex("Ship the sheet fixes")

  // A pasted file stages over the bridge; this one waits until the check lets it.
  await evaluate(`(() => {
    const stage = window.mako.stageFile
    window.originCheck.release = undefined
    window.mako.stageFile = (name, data) => new Promise((done) => { window.originCheck.release = () => done(stage(name, data)) })
    const files = new DataTransfer()
    files.items.add(new File(["the sheet's notes"], "notes.txt", { type: "text/plain" }))
    document.querySelector('[data-composer] textarea').dispatchEvent(new ClipboardEvent("paste", { clipboardData: files, bubbles: true, cancelable: true }))
    return true
  })()`)
  await until("typeof originCheck.release === 'function'", "the attachment staging")
  key("Return")
  // Two frames: the press is handled and drawn, and the send waits on its attachment.
  await evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  assert.equal(await evaluate("originCheck.acp.acpStore.get().activeKey"), shown, "the send waits for its attachment, and nothing opens yet")

  // The menu bar asks for a conversation this window doesn't list yet: it's held.
  await ask(ASKED)

  // The staging ends, the send is taken, and the Apex opens as the window's: the ask still stands.
  await evaluate("originCheck.release(), true")
  await until(`originCheck.acp.acpStore.get().activeKey === ${JSON.stringify(APEX)}`, "the Apex open once the send is taken")
  assert.equal(await evaluate("originCheck.listed.heldOpen()?.id"), ASKED, "the Apex opened as the window's, so the ask the person made since still stands")

  // Listed, the asked conversation opens.
  await evaluate(`originCheck.list(${JSON.stringify(ASKED)}, "Asked from the menu bar")`)
  await until(`originCheck.acp.acpStore.get().activeKey === ${JSON.stringify(ASKED)}`, "the asked conversation open once listed")

  // Asked before the press: the Send is the person's newer act, so the Apex opens as theirs and the ask goes.
  await toApex("Check the chips")
  await ask(ASKED_BEFORE)
  key("Return")
  await until(`originCheck.acp.acpStore.get().activeKey === ${JSON.stringify(APEX)}`, "the Apex open once the send is taken")
  assert.equal(await evaluate("originCheck.listed.heldOpen()?.id ?? null"), null, "the Apex opened as the person's press, so the ask made before it goes")

  // New Apex, the host slow to make it, and the menu bar asking meanwhile.
  await evaluate(`(() => {
    const { acp, origin } = originCheck
    acp.acp.open(origin.personNow(), ${JSON.stringify(ASKED)})
    const make = window.mako.createApex
    window.originCheck.made = undefined
    window.mako.createApex = (input) => new Promise((done) => {
      window.originCheck.make = () => done(make(input).then((made) => (window.originCheck.made = made, made)))
    })
    originCheck.apexes.openNewApex("/Users/someone/mobile")
    return true
  })()`)
  await until("Boolean(document.querySelector('[data-apex-field=\"name\"]'))", "the New Apex form")
  await evaluate("document.querySelector('[data-apex-field=\"name\"]').focus(), true")
  await page.insertText("Release notes")
  await until("document.querySelector('[data-apex-submit]') && !document.querySelector('[data-apex-submit]').disabled", "Make Apex ready")
  await evaluate("document.querySelector('[data-apex-submit]').click(), true")
  await until("typeof originCheck.make === 'function'", "the host asked to make the Apex")
  await ask(ASKED_MEANWHILE)
  await evaluate("originCheck.make(), true")
  await until("Boolean(originCheck.made?.conversation)", "the Apex made")
  await evaluate("originCheck.list(originCheck.made.conversation, 'Release notes')")
  await until("originCheck.acp.acpStore.get().activeKey === originCheck.made.conversation", "the new Apex open once heard")
  assert.equal(await evaluate("originCheck.listed.heldOpen()?.id"), ASKED_MEANWHILE, "the new Apex opened as the window's, so the ask made while the host made it still stands")
  await evaluate(`originCheck.list(${JSON.stringify(ASKED_MEANWHILE)}, "Asked while the Apex was made")`)
  await until(`originCheck.acp.acpStore.get().activeKey === ${JSON.stringify(ASKED_MEANWHILE)}`, "the ask made meanwhile open once listed")

  console.log("Origins: a send to an Apex and a new Apex open as the window's once asked since, and the ask still opens; a send made after the ask lets it go")
  guard.done()
  app.exit(0)
}
