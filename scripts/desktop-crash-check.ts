import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { app, BrowserWindow, crashReporter, protocol } from "electron"
import { CrashReports } from "@mako/host/base/crash"
import type { CrashReport } from "@mako/host/contracts/crash-report"
import { followHostLog, type HostLogLine } from "@mako/host/base/host-log"
import { deskFileHandler } from "../electron/desk-protocol.js"
import { deskUrl, STORAGE_BRIDGE_DOCUMENT } from "../electron/desk-scheme.js"
import { deskStack } from "../electron/renderer-diagnostics.js"
import { watchRendererHealth } from "../electron/renderer-health.js"
import { z } from "zod"
import "../electron/client-main.js"

/** What the desktop answered the fixture host's ask to open live video. */
const VideoOpenedSchema = z.object({ encoder: z.string() })

async function until(test: () => boolean | Promise<boolean>, message: string, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs
  while (!(await test())) {
    assert.ok(Date.now() < deadline, message)
    await delay(20)
  }
}

async function checkHang(crashes: CrashReports, root: string) {
  const url = deskUrl({ client: "private-query" })
  const at = "mako-app://desk/assets/private-chunk.js:1:42"
  const stack = [
    "Error: private-message",
    "    at privateName (file:///private/path:1:2)",
    "    at https://example.com/private:1:2",
    "    at mako-app://desk/assets/private-chunk.js?private-query:1:2",
    "    at mako-app://desk/__mako_file/asset/private.js:1:2",
    "    at mako-app://desk/assets/../private.js:1:2",
    `    at privateName (${at})`,
    `    at ${at}`,
  ].join("\n")
  const frame = { url, detached: false, isDestroyed: () => false, collectJavaScriptCallStack: async () => stack }
  const coordinate = "73f461fccb9e:1:42"
  assert.equal(await deskStack(frame), [coordinate, coordinate].join(","))
  assert.equal(await deskStack({ ...frame, collectJavaScriptCallStack: async () => (stack + "\n").repeat(20) }), Array(8).fill(coordinate).join(","))
  assert.equal(await deskStack({ ...frame, collectJavaScriptCallStack: async () => "x".repeat(8192) + "\n" + stack }), undefined)
  assert.equal(await deskStack({ ...frame, collectJavaScriptCallStack: async () => { throw new Error("private-error") } }), undefined)
  assert.equal(await deskStack({ ...frame, collectJavaScriptCallStack: () => { throw new Error("private-error") } }), undefined)
  assert.equal(await deskStack({ ...frame, collectJavaScriptCallStack: async () => undefined }), undefined)
  let calls = 0
  const idle = { ...frame, collectJavaScriptCallStack: () => { calls++; return new Promise<void>(() => {}) } }
  for (const other of [{ url: STORAGE_BRIDGE_DOCUMENT }, { url: url.replace("index.html", "index.html/other") }, { isDestroyed: () => true }, { detached: true }])
    assert.equal(await deskStack({ ...idle, ...other }), undefined)
  assert.equal(calls, 0)
  assert.equal(await deskStack(idle), undefined)
  assert.equal(await deskStack(idle), undefined)
  assert.equal(calls, 1, "timing out must not pile up requests on an idle frame")
  const gone = deskStack(frame)
  frame.detached = true
  assert.equal(await gone, undefined)

  const dist = join(root, "desk")
  await mkdir(join(dist, "assets"), { recursive: true })
  await writeFile(join(dist, "index.html"), '<script src="/assets/private-chunk.js"></script>')
  await writeFile(join(dist, "storage-bridge.html"), "")
  await writeFile(join(dist, "assets/private-chunk.js"), `
    function privateName() {
      const end = performance.now() + 1500
      console.log("busy")
      while (performance.now() < end) {}
    }
  `)
  const handle = deskFileHandler(dist, async () => new Response("preview"))
  for (const path of ["storage-bridge.html", "assets/private-chunk.js", "__mako_file/asset/index.html", "missing.html"]) {
    const response = await handle(new Request(new URL(path, url)))
    assert.equal(response.headers.get("Document-Policy"), null)
  }
  protocol.handle("mako-app", handle)
  const desk = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const lines: HostLogLine[] = []
  const stop = followHostLog((line) => { if (line.fields?.window === desk.id) lines.push(line) })
  try {
    watchRendererHealth(desk, crashes, { closing: () => false })
    await desk.loadURL(url)
    const contents = desk.webContents
    contents.on("console-message", (event) => {
      if (event.message === "busy") {
        desk.emit("unresponsive")
        desk.emit("unresponsive")
      }
    })
    await contents.executeJavaScript("privateName()")
    desk.emit("responsive")
    assert.equal(lines.filter(line => line.message === "unresponsive").length, 1)
    const stacks = lines.filter(line => line.message === "hang stack")
    assert.equal(stacks.length, 1)
    assert.match(String(stacks[0].fields?.frames), /^73f461fccb9e:\d+:\d+$/)
    assert.doesNotMatch(JSON.stringify(stacks), /private|mako-app/)
  } finally {
    stop()
    desk.destroy()
    protocol.unhandle("mako-app")
  }
}

async function check() {
  const root = app.getAppPath()
  const dataRoot = join(root, "profile")
  const crashes = new CrashReports({ directory: join(dataRoot, "crashes"), version: app.getVersion() })
  /** Whether a kept report matches, read as main's own reader reads them. */
  const reported = async (match: (report: CrashReport) => boolean) => (await crashes.list()).some(match)
  const control = async (path: string) => {
    const response = await fetch(`${process.env.VITE_DEV_SERVER_URL}${path}`, { method: "POST" })
    assert.equal(response.status, 200)
  }
  /** What the fixture answered a check's ask with. */
  const ask = async (path: string) => {
    const response = await fetch(`${process.env.VITE_DEV_SERVER_URL}${path}`, { method: "POST" })
    assert.equal(response.status, 200, await response.clone().text())
    return response.text()
  }
  const status = async () => z.object({ clients: z.array(z.string()), windows: z.array(z.string()), forwarded: z.array(z.string()), stepWaiting: z.boolean(), desktop: z.object({ pages: z.boolean(), video: z.boolean() }) }).parse(
    await (await fetch(`${process.env.VITE_DEV_SERVER_URL}/status`)).json()
  )
  try {
    await until(() => BrowserWindow.getAllWindows().some((window) => window.getTitle() === "Ready"), "desktop should load", 30_000)
    const window = BrowserWindow.getAllWindows()[0]!
    assert.equal(window.isVisible(), false)
    assert.equal(crashReporter.getUploadToServer(), false)
    assert.equal(app.getPath("crashDumps"), join(`${dataRoot}-ui-crash-test`, "Crashpad"))
    await until(async () => (await status()).clients.length === 1, "client should attach once")
    const clientIds = (await status()).clients
    // The desk window says it's one, so a stopping host asks it to save its drafts and waits for it.
    assert.deepEqual((await status()).windows, clientIds, "the desk window declares itself a window")
    await control("/complete")
    await until(async () => (await window.webContents.executeJavaScript("window.finished")) === 20, "completion events should keep reaching the window")
    await window.webContents.executeJavaScript(`localStorage.setItem('draft', 'unsent fixture draft')`)
    const beforePid = window.webContents.getOSProcessId()
    window.webContents.forcefullyCrashRenderer()
    await until(() => reported((report) => report.kind === "renderer-gone"), "real renderer termination must leave a report")
    await until(() => window.webContents.getOSProcessId() > 0 && window.webContents.getOSProcessId() !== beforePid && !window.webContents.isCrashed() && window.getTitle() === "Ready" && !window.webContents.isLoading(), "the desktop must recover its renderer")
    assert.equal(await window.webContents.executeJavaScript("localStorage.getItem('draft')"), "unsent fixture draft")
    assert.deepEqual((await status()).clients, clientIds, "renderer recovery must retain the host attachment")
    await control("/complete")
    await until(async () => (await window.webContents.executeJavaScript("window.finished")) === 20, "host events must work after recovery")

    // This desktop answers the host for its own pages and their video (`pageAnswers`), and a host gone ends the video it
    // asked for: a session left open would keep encoding for nobody, and take a new host's pictures as its own.
    await until(async () => { const { desktop } = await status(); return desktop.pages && desktop.video }, "the desktop answers its host for its pages and their video", 15_000)
    assert.ok(VideoOpenedSchema.parse(JSON.parse(await ask("/video-open"))).encoder, "a live video session opens")

    // A host outage must not swallow renderer reports, or prevent reading them.
    await control("/offline")
    await window.webContents.executeJavaScript(`window.mako.reportCrash('renderer-error', {message:'fixture while host unavailable', source:'fixture'})`)
    const reports = z.array(z.object({ message: z.string() })).parse(await window.webContents.executeJavaScript("window.mako.crashes()"))
    assert.ok(reports.some((report) => report.message === "fixture while host unavailable"))
    // Clearing them works offline too.
    await window.webContents.executeJavaScript("window.mako.clearCrashes()")
    assert.deepEqual(await window.webContents.executeJavaScript("window.mako.crashes()"), [], "the cleared reports are gone")
    const { forwarded } = await status()
    assert.ok(!forwarded.some((channel) => ["mako:report-crash", "mako:crashes", "mako:clear-crashes"].includes(channel)), "main answers the crash calls itself")
    // Restore the fixture before the normal client's reconnect timer can launch a host.
    await control("/online")
    await until(async () => (await status()).desktop.video, "the desktop attaches to the host again", 15_000)
    assert.equal(await ask("/video-frame"), "That live video ended.", "the session ended with the host that asked for it")
    setTimeout(() => { throw new Error("fixture uncaught main error") }, 0)
    void Promise.reject(new Error("fixture unhandled main rejection"))
    await until(async () => await reported((report) => report.message === "fixture uncaught main error") && await reported((report) => report.message === "fixture unhandled main rejection"), "main failures must be recorded")

    await checkHang(crashes, root)

    // Exercise the same watcher with a controlled native dialog decision.
    const repeated = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    let decisions = 0
    watchRendererHealth(repeated, crashes, { closing: () => false, retry: async () => { decisions++; return false } })
    await repeated.loadURL("data:text/html,<title>Repeated</title>")
    const firstDeath = once(repeated.webContents, "render-process-gone")
    repeated.webContents.forcefullyCrashRenderer()
    await firstDeath
    await until(() => !repeated.webContents.isCrashed() && !repeated.webContents.isLoading(), "first crash should recover")
    repeated.webContents.forcefullyCrashRenderer()
    await until(() => decisions === 1, "second crash should request a deliberate retry")
    await delay(650)
    assert.equal(repeated.webContents.isCrashed(), true, "a declined retry must stop the reload loop")
    repeated.destroy()

    const closing = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
    watchRendererHealth(closing, crashes, { closing: () => true })
    await closing.loadURL("data:text/html,<title>Closing</title>")
    closing.webContents.forcefullyCrashRenderer()
    await delay(650)
    assert.equal(closing.webContents.isCrashed(), true, "shutdown must not resurrect a renderer")
    closing.destroy()

    const brokenLoad = new BrowserWindow({ show: false, webPreferences: { sandbox: true, preload: join(root, "missing-preload.cjs") } })
    watchRendererHealth(brokenLoad, crashes, { closing: () => false })
    await brokenLoad.loadURL("data:text/html,<title>Missing preload</title>")
    await until(() => reported((report) => report.source?.endsWith("preload") === true), "preload failure must be recorded")
    await assert.rejects(brokenLoad.loadFile(join(root, "missing.html")))
    await until(() => reported((report) => report.message.startsWith("Page load failed:")), "failed main-frame navigation must be recorded")
    brokenLoad.destroy()
    const desktopLog = join(`${dataRoot}-ui-crash-test`, "logs", "desktop.log")
    await until(async () => {
      const kept = await readFile(desktopLog, "utf8").catch(() => "")
      return [/desktop starting/, /renderer exited: .*exit/, /reloading after crash/].every((line) => line.test(kept))
    }, "the desktop log must name the start, the renderer's exit and the reload")
    await until(async () => (await readdir(join(app.getPath("crashDumps"), "pending"))).some((name) => name.endsWith(".dmp")), "native crashes must leave a local minidump")

    // Main's own Quit (Cmd+Q) asks its windows to save, keeps their word itself (a word it sent on to the host would hold
    // the quit to its 15 s deadline and fail it) and then quits. Quitting is stopped here so the check can report.
    let quits = 0
    app.on("before-quit", (event) => { quits++; event.preventDefault() })
    const heard = () => window.webContents.executeJavaScript("window.heard")
    const opened = async () => {
      const before = new Set(BrowserWindow.getAllWindows())
      await window.webContents.executeJavaScript("window.mako.openPreviewWindow().then(() => true)")
      const made = BrowserWindow.getAllWindows().find((other) => !before.has(other))
      assert.ok(made, "a window opened")
      assert.equal(await made.webContents.executeJavaScript("document.title"), "Loading", "it neither listens nor boots till told")
      return made
    }
    const listen = (other: BrowserWindow) => other.webContents.executeJavaScript("window.listen(); true")
    const titled = (other: BrowserWindow, title: string) => until(async () => (await other.webContents.executeJavaScript("document.title")) === title, `a window is ${title}`)
    await control("/booting-desk")

    // A window that never answers fails the close at the deadline: Mako stays open, each window says why, and the
    // close is over. A window opened since isn't asked the old request, and the next close asks again.
    await window.webContents.executeJavaScript("void window.mako.quitClient(); true")
    await until(async () => (await heard()).length === 1, "the window hears the close's ask")
    await until(async () => (await window.webContents.executeJavaScript("window.notices")).some((notice: string) => notice.startsWith("A Mako window could not save")), "a failed close says why", 20_000)
    assert.equal(quits, 0, "Mako stays open")
    const late = await opened()
    await listen(late)
    await titled(late, "Desk")
    assert.deepEqual(await late.webContents.executeJavaScript("window.heard"), [], "a window opened after a failed close isn't asked its request")

    const [failed] = await heard()

    // Restart Mako, for a host that stays lost: drafts saved as a quit saves them (a window reloaded meanwhile, whose
    // host never answers its boot, too), the host looked into (`endHungHost`), and only then a relaunch. The first
    // Restart meets its hung-host module missing, as when the app's files change under it, and goes on. A relaunch that
    // can't happen is logged and leaves the app open and usable, saying what to do; Restart pressed twice restarts once.
    /** What Restart did, in order: its hung-host step's line, each relaunch it asked for, and a close that failed. */
    const restarted: string[] = []
    const steps = new Set(["restart found its host", "restart went on past a step that failed", "a close of Mako's couldn't end it"])
    const stopFollowing = followHostLog((line) => { if (steps.has(line.message)) restarted.push(line.message) })
    const relaunchApp = app.relaunch.bind(app)
    app.relaunch = () => { restarted.push("relaunch"); throw new Error("This check can't relaunch Mako.") }
    const refused = async (count: number) => (await window.webContents.executeJavaScript("window.notices")).filter((notice: string) => notice === "Mako couldn't restart. Try Restart Mako again.").length === count
    /** Reloads a window and waits for its new document, which neither listens nor boots till told. */
    const reload = async (other: BrowserWindow) => {
      await other.webContents.executeJavaScript("window.left = true")
      other.webContents.reload()
      await until(async () => (await other.webContents.executeJavaScript("!window.left && typeof window.listen === 'function'")) === true, "the window reloads")
    }
    await reload(window)
    await listen(window)
    await titled(window, "Desk")
    await window.webContents.executeJavaScript("void window.mako.restartClient(); void window.mako.restartClient(); true")
    await until(() => refused(1), "a relaunch that can't happen says what to do")
    assert.deepEqual(restarted, ["restart went on past a step that failed", "relaunch", "a close of Mako's couldn't end it"], "Restart, pressed twice, went on past its missing module to one relaunch")
    await control("/place-hung-host")
    await reload(late)
    await window.webContents.executeJavaScript("void window.mako.restartClient(); true")
    await until(async () => (await heard()).length === 2, "Restart asks the windows to save")
    const restarting = (await heard())[1]
    assert.notEqual(restarting, failed, "with a request of its own")
    await control("/hang-boot")
    await listen(late)
    // Every window has saved and Restart's step is under way: a host lost now isn't tried while Mako closes, and once
    // the refused relaunch undoes the close, the windows try it again.
    await until(async () => (await status()).stepWaiting, "Restart's step is under way")
    await control("/offline")
    await control("/online")
    // Try now takes the place of any try a window has scheduled and settles when it does: a signal, not a wait.
    for (const each of [window, late]) await each.webContents.executeJavaScript("window.mako.reconnectHost().then(() => true)")
    assert.deepEqual((await status()).windows, [], "no window tries its host while Mako closes, not even on Try now")
    await control("/release-step")
    await until(() => refused(2), "the next Restart works as far as its relaunch")
    await until(async () => (await status()).windows.length > 0, "a window whose host was lost while Mako closed tries it again", 10_000)
    await control("/answer-boot")
    assert.deepEqual(restarted.slice(3), ["restart found its host", "relaunch", "a close of Mako's couldn't end it"], "and relaunches only once it has looked into the host")
    assert.match(await readFile(desktopLog, "utf8"), /restart found its host[^\n]*answering/, "and left one that answers")
    assert.equal(quits, 0, "Mako, not relaunched, stays open")
    stopFollowing()
    app.relaunch = relaunchApp

    // Cmd+Q with a window still loading as the close asks (it listens only once loaded, then boots), one reloaded after
    // it, and one closed before it answers: main asks a window again as its boot arrives, before the host answers it
    // (the reloaded one's host never does), and takes a closed window's going as its word. An agent view booting
    // meanwhile isn't asked: it holds no drafts and the close doesn't wait on it.
    const loading = await opened()
    const leaving = await opened()
    const before = new Set(BrowserWindow.getAllWindows())
    await control("/agent-view")
    const agent = BrowserWindow.getAllWindows().find((other) => !before.has(other))
    assert.ok(agent, "the host's agent view opened")
    await until(async () => (await agent.webContents.executeJavaScript("typeof window.listen")) === "function", "the agent view loads")
    const began = Date.now()
    await window.webContents.executeJavaScript("void window.mako.quitClient(); true")
    await until(async () => (await heard()).length === 3, "the next Quit asks again")
    const request = (await heard())[2]
    assert.notEqual(request, restarting, "with a request of its own")
    await listen(loading)
    await titled(loading, "Desk")
    await listen(agent)
    await titled(agent, "Desk")
    assert.deepEqual(await agent.webContents.executeJavaScript("window.heard"), [], "an agent view booting during the close isn't asked")
    leaving.close()
    await control("/hang-boot")
    await reload(window)
    await listen(window)
    await until(() => quits === 1, "main quits once each window has answered or gone", 10_000)
    const tookMs = Date.now() - began
    assert.ok(tookMs < 5_000, `without waiting for the deadline (${tookMs} ms)`)
    // A page records its answer once main has replied to it, which can be just after the quit.
    const kept = (each: BrowserWindow) => each.webContents.executeJavaScript("JSON.stringify(window.kept)")
    for (const [each, answered] of [[window, [request]], [late, [restarting, request]], [loading, [request]]] as const) {
      await until(async () => JSON.parse(await kept(each)).length === answered.length, "the window's answer was replied to")
      assert.deepEqual(JSON.parse(await kept(each)), answered, "each window answered each close once")
    }
  } finally {
    for (const window of BrowserWindow.getAllWindows()) window.destroy()
  }
}

/** The verdict goes to the test before the exit: Electron's shutdown after `app.exit` can take tens of seconds under load. */
async function report(verdict: "passed" | "failed") {
  const response = await fetch(`${process.env.VITE_DEV_SERVER_URL}/verdict`, { method: "POST", body: verdict })
  assert.equal(response.status, 200)
}

/** Restart Mako that relaunches and quits: a quit that goes through ends the run it's in, so this has a run of its own. */
async function restarts() {
  await until(() => BrowserWindow.getAllWindows().some((window) => window.getTitle() === "Loading"), "desktop should load", 30_000)
  const window = BrowserWindow.getAllWindows()[0]!
  await window.webContents.executeJavaScript("window.listen(); true")
  await until(async () => (await window.webContents.executeJavaScript("document.title")) === "Desk", "the desk boots")
  let relaunches = 0
  let quits = 0
  app.relaunch = () => { relaunches++ }
  app.on("before-quit", (event) => { quits++; event.preventDefault() })
  await window.webContents.executeJavaScript("void window.mako.restartClient(); true")
  await until(() => quits === 1, "Restart relaunches Mako and quits this one")
  assert.equal(relaunches, 1, "having asked to relaunch once")
}

const restartOnly = process.env.MAKO_CRASH_STAGE === "restart"
void (restartOnly ? restarts() : check()).then(async () => {
  await report("passed")
  console.log(restartOnly ? "Desktop restart check passed: Restart relaunches Mako and quits this one." : "Desktop crash checks passed: actual client, 20 completion transitions, real renderer death/reload, persisted draft, unchanged host attachment, post-recovery events, offline diagnostics, main errors, bounded retry, shutdown, a failed local close, Restart past a missing module to a refused relaunch, pressed twice, Cmd+Q asking loading, reloaded and closed windows but not an agent view, and the page and video answers.")
  app.exit(0)
}).catch(async (error) => {
  console.error(error)
  await report("failed").catch(() => undefined)
  app.exit(1)
})
