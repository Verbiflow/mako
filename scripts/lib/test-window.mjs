import { copyFileSync, mkdirSync, readdirSync, rmSync, writeSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"

/**
 * A UI test's Electron app and window as the test meant them, whichever Mac runs it.
 *
 * A CI Mac's screen is 1024×768, and a window asked for larger is cut to it as it's made (1024×653 inside). At that
 * width a side surface covers the conversation, as the stage means it to, so what a test looks for there is hidden:
 * the Shiver card's rows never draw, its marks never move. A window's size set once it exists isn't cut, so
 * `atSize` sets it again.
 *
 * The same Mac asks for reduced motion, which pauses every animation the app gates on it (`visible-animation.ts`):
 * a test that waits for an animation to end, or checks that a mark moves, would wait forever. `withMotion` turns
 * motion on for the test's app, as a person who hasn't asked for less sees it. Call it before `app.whenReady()`.
 */
export function withMotion(app) {
  app.commandLine.appendSwitch("force-prefers-no-reduced-motion")
}

/** `window` at `width` × `height`, past a smaller screen. */
export function atSize(window, width, height) {
  window.setSize(width, height)
  return window
}

/**
 * Crashpad's dumps, on this machine only, for every UI check's Electron: a renderer or GPU process that crashes leaves a
 * minidump, and its death is said with the dump's path. A renderer's SIGSEGV on 2026-11-18 (shiver-card-ui, see
 * `navigate`) left nothing to read but its exit code. Started as this file loads in Electron's main process, before the
 * check's own code and `app.whenReady()`, since Crashpad watches only the processes started after it.
 *
 * Each Electron writes to a folder of its own under the temporary folder, outside the check's scratch (which a run
 * removes, keeping only pictures), and a dump is copied to `MAKO_TEST_EVIDENCE/crash-dumps`, which CI uploads from a
 * failed job. A folder whose Electron has gone is removed by the next check to start, unless it holds a dump.
 */
const CRASH_DUMPS = join(tmpdir(), "mako-test-crash-dumps")
const crashDumps = process.versions.electron && process.type === "browser" ? startCrashDumps() : undefined

function startCrashDumps() {
  // Required, not imported: an `await` here would let Electron reach ready, and start its GPU process, first.
  const { app, crashReporter } = createRequire(import.meta.url)("electron")
  for (const name of tryOr(() => readdirSync(CRASH_DUMPS), [])) {
    const pid = Number(name)
    if (!Number.isInteger(pid) || pid <= 0 || alive(pid) || dumpsIn(join(CRASH_DUMPS, name)).length) continue
    tryOr(() => rmSync(join(CRASH_DUMPS, name), { recursive: true, force: true }))
  }
  const folder = join(CRASH_DUMPS, String(process.pid))
  mkdirSync(folder, { recursive: true })
  app.setPath("crashDumps", folder)
  crashReporter.start({ uploadToServer: false })
  // Every renderer's death and any other process's that wasn't a clean exit, said with its dump, whether or not the
  // check watches for it: a GPU process's crash or a renderer the check never looked at again ends no step.
  const said = (what, details) => {
    const found = newDumps(app.getName())
    void found.then((dumps) => console.error(`${what} died: ${details.reason}, exit code ${details.exitCode}. ${dumpsSaid(dumps)}`))
    return found
  }
  // Electron tells the app before the page's own listeners, so `rendererDeath` finds this death's dumps here.
  app.on("render-process-gone", (_event, contents, details) => deathDumps.set(contents, said("A page's renderer", details)))
  app.on("child-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") said(`Electron's ${details.name ?? details.type} process`, details)
  })
  return { folder, seen: new Set() }
}

/**
 * The dumps written since last asked, copied to `MAKO_TEST_EVIDENCE` when it's set. Crashpad writes a dump as the
 * process dies, which can land a moment after Chromium says it went: it waits up to 3 s for one.
 */
async function newDumps(name) {
  const fresh = () => dumpsIn(crashDumps.folder).filter((path) => !crashDumps.seen.has(path))
  for (const end = Date.now() + 3_000; !fresh().length && Date.now() < end; ) await new Promise((done) => setTimeout(done, 100))
  const found = fresh()
  for (const path of found) crashDumps.seen.add(path)
  const evidence = process.env.MAKO_TEST_EVIDENCE
  if (!evidence) return found
  const into = join(evidence, "crash-dumps")
  return found.map((path) => tryOr(() => {
    mkdirSync(into, { recursive: true })
    const copy = join(into, `${name}-${process.pid}-${basename(path)}`)
    copyFileSync(path, copy)
    return copy
  }, path))
}

/** Each page's last renderer death's dumps, once they're found. */
const deathDumps = new WeakMap()

/** The dumps named in a line, or that there were none. */
const dumpsSaid = (dumps) => dumps.length ? `Crash dump${dumps.length > 1 ? "s" : ""}: ${dumps.join(", ")}` : "It left no crash dump."

/** Crashpad's dumps under `folder`, in whichever of its folders (`pending`, `completed`, `new`) they sit. */
function dumpsIn(folder) {
  return tryOr(() => readdirSync(folder, { recursive: true }), []).filter((name) => name.endsWith(".dmp")).map((name) => join(folder, name))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === "EPERM"
  }
}

function tryOr(work, otherwise) {
  try {
    return work()
  } catch {
    return otherwise
  }
}

/**
 * Loads `url` in a UI test's window (a BrowserWindow, or a page's WebContents) as a page of its own: through
 * about:blank, the page it left collected there (`releaseLeftPage`). Every page a UI check loads goes through here
 * (`check-test-page-loads.mjs`), and only a blank page, which loads nothing, goes straight. A failure is the load's own,
 * so a check that expects a cold dev server's reload to abort its load still catches it.
 *
 * Chromium keeps a same-site page's renderer for the next page, and on the Mac runner that renderer died (SIGTRAP, exit
 * 5) as a fixture page left one for another a moment after it loaded: crew-card-ui's browser-to-phone step in 18 runs
 * of 500 (#702), and its phone-to-quiet-scene step on main on 2026-11-16 (#907). Through about:blank it died in none of
 * 280 runs on the runner, and every load goes through it since #1921.
 *
 * A renderer that dies as its page loads fails the check, with what it knew (`rendererDeath`). From #907 until
 * 2026-12-06 such a load went again once instead. Across about 28,700 UI checks in 2,700 CI suites jobs (2026-11-17
 * to 12-06: every job on main, a fifth of pull requests' runs) that happened once: shiver-card-ui's quiet scene on main
 * on 2026-11-18, a crash (SIGSEGV, exit 11; neither out of memory nor killed), after which the check hung on its next step and failed
 * all the same. A death is a crash of Chromium's or the app's, not the test's load, so it's reported and not hidden.
 *
 * `MAKO_TEST_KILL_LOADS` (the numbers of this window's loads, from 1, comma-separated) kills the renderer 20 ms into
 * each such load, to show the failure it makes, crash dump and all.
 */
export async function navigate(target, url) {
  const contents = target.webContents ?? target
  const count = (loads.get(contents) ?? 0) + 1
  loads.set(contents, count)
  watchConsole(contents)
  const kill = (process.env.MAKO_TEST_KILL_LOADS ?? "").split(",").map(Number).includes(count)
  let gone
  const died = (_event, details) => { gone = details }
  contents.on("render-process-gone", died)
  try {
    await contents.loadURL("about:blank")
    await releaseLeftPage(contents)
    const kept = consoles.get(contents)
    kept.url = short(url)
    // Listening as soon as the page's document is in (`PAGE_ERRORS`): what its first scripts threw, its console says.
    const listen = () => void contents.executeJavaScript(PAGE_ERRORS).catch(() => undefined)
    contents.once("dom-ready", listen)
    const loading = contents.loadURL(url)
    if (kill) setTimeout(() => contents.isDestroyed() || contents.forcefullyCrashRenderer(), 20)
    try {
      await loading
    } finally {
      contents.off("dom-ready", listen)
    }
  } catch (error) {
    // The load fails before Chromium says its renderer went: give that word a moment to come.
    if (error?.code === "ERR_FAILED") for (const end = Date.now() + 3_000; !gone && !contents.isCrashed() && Date.now() < end; ) await new Promise((done) => setTimeout(done, 25))
    if (!gone && !contents.isCrashed()) throw error
    throw new Error(`navigate: ${await rendererDeath(contents, gone, `as ${url} loaded (load ${count} of this window)`)}`, { cause: error })
  } finally {
    contents.off("render-process-gone", died)
  }
}

/**
 * Why a page's renderer died (`gone`, Chromium's `render-process-gone` details, when they came), and `when` if said, in one
 * message: Chromium's reason and exit code, the crash dump it left (`startCrashDumps`), the page's last console lines
 * (`watchConsole`), and the machine's memory as it stands. A renderer Chromium ended for memory (`oom`), or one killed
 * from outside (`killed`: Linux's OOM killer and macOS's memory pressure both send SIGKILL), is named as the test's own
 * load on a small runner, which a check must not grow past. A crash (`crashed`) is Chromium's or the app's. `navigate` and `guardElectronCheck` say it.
 */
export async function rendererDeath(contents, gone, when) {
  const lines = [`the page's renderer died${when ? ` ${when}` : ""}: ${gone ? `${gone.reason}, exit code ${gone.exitCode}` : "crashed"}`]
  if (gone?.reason === "oom") lines.push("It ran out of memory: the check's own load is more than this machine has. See the memory below.")
  else if (gone?.reason === "killed") lines.push("It was killed from outside, as the system does when it runs out of memory. See the memory below.")
  else if (gone?.reason === "crashed") lines.push("It crashed: a bug in Chromium or the page, not the machine's memory. On macOS, exit code 5 is SIGTRAP (a failed internal check) and 11 is SIGSEGV.")
  const memory = process.getSystemMemoryInfo?.()
  if (memory) lines.push(`memory: ${mb(memory.free)} MB free of ${mb(memory.total)} MB${memory.swapTotal ? `, swap ${mb(memory.swapFree)} MB free of ${mb(memory.swapTotal)} MB` : ""}`)
  try {
    const { app } = await import("electron")
    lines.push(`Electron's processes now: ${app.getAppMetrics().map((each) => `${each.type} ${mb(each.memory.workingSetSize)} MB`).join(", ")}`)
  } catch {}
  const dumps = crashDumps && deathDumps.get(contents)
  if (dumps) lines.push(dumpsSaid(await dumps))
  const said = (consoles.get(contents)?.lines ?? []).slice(-DEATH_LINES).map((line) => `[${line.level}] ${line.message.replace(/\s*\n\s*/g, " ").slice(0, 300)}`)
  lines.push(said.length ? `the page's last console lines:\n${said.map((line) => `  ${line}`).join("\n")}` : "the page said nothing to its console")
  return lines.join("\n")
}

/** Kilobytes, as Electron reads memory, in whole megabytes. */
const mb = (kilobytes) => Math.round(kilobytes / 1024)

/**
 * Each watched page's console, kept from when it was first watched: its last lines, and where it was last sent. A UI
 * check that fails says them as its Electron exits (`saidOnFailure`), and a renderer's death says its last few
 * (`rendererDeath`). Before, a failed check's log held only its own error: orch-ui's "Script failed to execute" on
 * #2075 (2026-12-08) named no script and no error, and the page's word for it stayed in a console nobody read.
 */
const consoles = new WeakMap()
const watched = []
const CONSOLE_KEPT = 60
const DEATH_LINES = 20
/**
 * Said on every page and nothing of the check's: Electron's advice on a dev page's missing Content-Security-Policy, and
 * React's on its DevTools.
 */
const NOT_THE_PAGES = /Electron Security Warning|Download the React DevTools/

/**
 * Keeps `contents`' console from now on, once however often it's asked, and makes its `executeJavaScript` say what
 * the page threw (`explainingScriptErrors`).
 */
export function watchConsole(contents) {
  if (consoles.has(contents)) return
  const kept = { lines: [], url: "" }
  consoles.set(contents, kept)
  watched.push(kept)
  contents.on("console-message", (event) => {
    const message = String(event.message)
    if (NOT_THE_PAGES.test(message)) return
    const line = { level: event.level, message: message.slice(0, 2_000), where: event.sourceId ? `${short(event.sourceId)}:${event.lineNumber}` : "", at: Date.now(), times: 1 }
    // A line said again (each load's same warning) is counted on its last place, not kept again: moves-ui's 60 lines on
    // main (2026-12-08) were one warning from each of its reloads, and what its last page said was gone.
    const again = kept.lines.findIndex((each) => each.level === line.level && each.message === line.message && each.where === line.where)
    if (again >= 0) line.times += kept.lines.splice(again, 1)[0].times
    kept.lines.push(line)
    if (kept.lines.length > CONSOLE_KEPT) kept.lines.shift()
  })
  contents.executeJavaScript = explainingScriptErrors(contents, contents.executeJavaScript, kept)
}

/**
 * `contents.executeJavaScript` that, when the script fails, says what it was, what the page threw and where the check
 * asked for it. Electron rejects a script that throws with "Script failed to execute, this normally means an error was
 * thrown. Check the renderer console for the error." and a stack of its own IPC alone; the page reports the error to its
 * console ("Uncaught TypeError: …") and to its `error` listeners, with its stack (`PAGE_ERRORS`). A promise the script
 * returns that rejects keeps its message. Either way the error's first line stays Electron's (or the page's), so a check
 * that matches it still does.
 */
function explainingScriptErrors(contents, execute, kept) {
  return async function executeJavaScript(code, userGesture) {
    const asked = new Error("executeJavaScript")
    const began = Date.now()
    try {
      return await execute.call(contents, code, userGesture)
    } catch (error) {
      if (contents.isDestroyed()) throw error
      const message = error instanceof Error ? error.message : String(error)
      const threw = message.startsWith("Script failed to execute")
      // The console's word comes over another channel than the script's answer: give it a moment to come.
      const uncaught = () => kept.lines.findLast((line) => line.at >= began - 50 && line.level === "error" && line.message.startsWith("Uncaught"))
      for (const end = Date.now() + 500; threw && !uncaught() && Date.now() < end; ) await new Promise((done) => setTimeout(done, 25))
      const stack = threw ? await execute.call(contents, `String(window.__makoTestErrors?.findLast((each) => each.at >= ${began - 50})?.stack ?? "")`).catch(() => "") : ""
      const line = uncaught()
      const said = [
        message,
        ...(line ? [`the page threw: ${line.message}${line.where ? ` (${line.where})` : ""}`] : []),
        ...(stack ? [`its stack in the page:\n${indent(String(stack))}`] : []),
        `the script:\n${indent(String(code).trim().slice(0, 600))}${String(code).trim().length > 600 ? " …" : ""}`,
      ].join("\n")
      const explained = new Error(said, { cause: error })
      explained.stack = `Error: ${said}\n${asked.stack.split("\n").slice(2).join("\n")}`
      throw explained
    }
  }
}

/** A page's address in a line: a fixture's `data:` page is its whole source. */
const short = (address) => (address.length > 200 ? `${address.slice(0, 200)}…` : address)

const indent = (text) => text.split("\n").map((line) => `    ${line}`).join("\n")

/**
 * Keeps the page's uncaught errors and rejections with their stacks (`window.__makoTestErrors`, the last ten), which
 * its console says without: added to each page `navigate` loads once its document is in, and read when a script
 * fails. A listener only: the page reports them as it would, to its console and its own listeners.
 */
const PAGE_ERRORS = `(() => {
  if (window.__makoTestErrors) return true
  const kept = window.__makoTestErrors = []
  const keep = (what, error) => {
    kept.push({ what, at: Date.now(), stack: String(error?.stack ?? error).slice(0, 4000) })
    if (kept.length > 10) kept.shift()
  }
  addEventListener('error', (event) => keep('error', event.error ?? event.message))
  addEventListener('unhandledrejection', (event) => keep('rejection', event.reason))
  return true
})()`

/**
 * A failed check's pages' consoles, said as its Electron exits with a failure: the last lines of each page it watched,
 * with where each was said. Written straight to stderr, which on a Mac is a pipe that `console.error` writes to later,
 * and an exiting process has no later.
 */
function saidOnFailure(code) {
  if (!code) return
  const said = watched.filter((page) => page.lines.length).map((page) => {
    const lines = page.lines.map((line) => `  [${line.level}]${line.where ? ` ${line.where}` : ""} ${line.message.split("\n").join("\n    ")}${line.times > 1 ? ` (×${line.times})` : ""}`)
    return `The page's console${page.url ? ` at ${page.url}` : ""}, its last ${page.lines.length} lines:\n${lines.join("\n")}\n`
  })
  if (!said.length) return
  try {
    writeSync(2, said.join(""))
  } catch {}
}
if (process.versions.electron && process.type === "browser") process.on("exit", saidOnFailure)

/**
 * Collects the garbage of the page `contents` just left (call it at about:blank, before the next load), so the next
 * page starts with none of its predecessor's descriptors.
 *
 * Chromium keeps a same-site page's renderer for the next page, and on Linux each response a page loaded holds a
 * shared-memory descriptor in that renderer until a garbage collection frees what held it. A dev server's page is
 * about 1,100 unbundled modules, about 700 descriptors held at once, and a collection doesn't always come between
 * loads: on CI's Linux runners three or four such loads in a row climbed to about 4,100, where every later response
 * failed (`net::ERR_INSUFFICIENT_RESOURCES`), a code chunk then failed to load, and the page said "New couldn't load"
 * (composer-edges-ui's phone New, 2026-12-06). Collected between loads, the renderer never held more than about 200.
 */
export async function releaseLeftPage(contents) {
  const attached = contents.debugger.isAttached()
  if (!attached) contents.debugger.attach("1.3")
  try {
    await contents.debugger.sendCommand("HeapProfiler.collectGarbage")
  } finally {
    if (!attached) contents.debugger.detach()
  }
}

/** Each page's loads so far, for `MAKO_TEST_KILL_LOADS`. */
const loads = new WeakMap()

/**
 * `target.capturePage(...args)` (a WebContents or a BrowserWindow), taken again once when the GPU process was lost under
 * it: a Mac runner's GPU can be lost and restarted mid-check ("[Device] is lost", exit 8704), which fails the capture
 * under way with UnknownVizError, though the page is whole once Chromium has brought it back (agent-ask-ui on main,
 * 2026-12-05). Any other failure, or a second, stands.
 */
export async function capturedPage(target, ...args) {
  try {
    return await target.capturePage(...args)
  } catch (error) {
    if (!String(error).includes("UnknownVizError")) throw error
    console.warn(`capturePage: the GPU process went (${String(error)}); taking it again once it's back`)
    await new Promise((done) => setTimeout(done, 1_000))
    return target.capturePage(...args)
  }
}

/**
 * Brings `node` (a page expression for one element) into view in the scroller it's in, as a reader does: with the
 * mouse's wheel, over that scroller, until it stands where `block` says ("start": near the top, "center", "nearest":
 * whole on screen, or its top when it's taller than the view). An element no scroller holds is left where it is.
 *
 * The transcript follows its end until the reader leaves it, and only the reader's own input (the wheel, a touch, the
 * keys) says they have (`conversation-timeline.tsx`). Moved by script (`scrollIntoView`, `scrollTop`), it still follows
 * its end, and the next change anywhere in it (a row finishing its drawing, a line arriving) takes it back there: what
 * a check then hovers, presses, reads as drawn or pictures is gone from under it. The kept session's tip missed that
 * way on 13 CI runs in two and a half days (#1974). Moved by the wheel, it stays where the reader took it.
 *
 * Wheels at a point over the scroller that no scroller inside it (a code block, the Shiver card's list) would take.
 * `target` is a BrowserWindow or its WebContents; its debugger is attached for the wheel if it isn't already.
 */
export async function wheelIntoView(target, node, { block = "center", timeout = 10_000 } = {}) {
  const contents = target.webContents ?? target
  const read = `(() => {
    const node = ${node}
    if (!node) return { missing: true }
    ${SCROLLER_OF}
    const box = scrollerOf(node)
    if (!box) return { done: true }
    const view = box.getBoundingClientRect(), r = node.getBoundingClientRect()
    const height = view.height
    // How far the content must move up (positive) or down (negative) to stand where it's asked, and whether it does.
    let want, placed
    if (${JSON.stringify(block)} === "start") {
      want = r.top - (view.top + height * 0.1)
      placed = r.top >= view.top && r.top <= view.top + height * 0.3
    } else if (${JSON.stringify(block)} === "center") {
      want = (r.top + r.bottom) / 2 - (view.top + view.bottom) / 2
      placed = Math.abs(want) <= height * 0.2 || (r.top >= view.top && r.bottom <= view.bottom)
    } else {
      want = r.height > height ? r.top - view.top : r.top < view.top ? r.top - view.top : r.bottom > view.bottom ? r.bottom - view.bottom : 0
      placed = r.height > height ? r.top >= view.top && r.top <= view.top + height * 0.3 : r.top >= view.top && r.bottom <= view.bottom
    }
    const end = box.scrollHeight - box.clientHeight
    const stuck = want < 0 ? box.scrollTop <= 0 : box.scrollTop >= end - 1
    const shown = r.bottom > view.top && r.top < view.bottom
    if (placed || (stuck && shown)) return { done: true }
    return { point: wheelPoint(box), by: Math.sign(want) * Math.max(60, Math.min(Math.abs(want), height * 0.8)), at: box.scrollTop }
  })()`
  await wheeling(contents, read, timeout, `wheeling ${node} into view (${block})`)
}

/**
 * Brings `node` (a page expression for one element, or nothing) into view: inside the transcript with the wheel
 * (`wheelIntoView`), anywhere else by script (`scrollIntoView`), since no other scroller follows an end. For a check's
 * helper that brings whatever it's given into view before reading or picturing it.
 */
export async function bringIntoView(target, node, { block = "center", timeout } = {}) {
  const contents = target.webContents ?? target
  const inTranscript = await contents.executeJavaScript(`(() => { const node = ${node}; if (!node) return null; if (node.closest('[data-transcript-viewport]')) return true; node.scrollIntoView({ block: ${JSON.stringify(block)} }); return false })()`)
  if (inTranscript) await wheelIntoView(contents, node, { block, timeout })
}

/**
 * Wheels the scroller `scroller` (a page expression for it) toward its top (`deltaY` below 0) or its end until `until`
 * (a page expression) holds, as a reader looks for what isn't drawn yet: the transcript draws only the rows near what's
 * on screen, and reads earlier pages in as its top comes near. See `wheelIntoView`.
 */
export async function wheelUntil(target, scroller, until, { deltaY = -400, timeout = 10_000 } = {}) {
  const contents = target.webContents ?? target
  const read = `(() => {
    if (${until}) return { done: true }
    const box = ${scroller}
    if (!box) return { missing: true }
    ${SCROLLER_OF}
    return { point: wheelPoint(box), by: ${Number(deltaY)}, at: box.scrollTop }
  })()`
  await wheeling(contents, read, timeout, `wheeling ${scroller} until ${until}`)
}

/**
 * The page's helpers for the wheel: the scroller that moves `node`, and a point over `box` whose wheel `box` takes, not
 * a scroller inside it.
 */
const SCROLLER_OF = `
    const scrolls = (each) => each.scrollHeight > each.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(each).overflowY)
    const scrollerOf = (node) => { let box = node.parentElement; while (box && !scrolls(box)) box = box.parentElement; return box }
    const wheelPoint = (box) => {
      const view = box.getBoundingClientRect()
      const top = Math.max(view.top, 0), bottom = Math.min(view.bottom, innerHeight), left = Math.max(view.left, 0), right = Math.min(view.right, innerWidth)
      for (const y of [0.5, 0.35, 0.65, 0.2, 0.8]) for (const x of [0.5, 0.06, 0.94, 0.25, 0.75]) {
        const point = { x: Math.round(left + (right - left) * x), y: Math.round(top + (bottom - top) * y) }
        let hit = document.elementFromPoint(point.x, point.y)
        if (!hit || !box.contains(hit)) continue
        while (hit && hit !== box && !scrolls(hit)) hit = hit.parentElement
        if (hit === box) return point
      }
      return { x: Math.round((left + right) / 2), y: Math.round((top + bottom) / 2) }
    }`

/** Wheels as `read` (a page expression) says, a step at a time, each step's scroll let settle, until it says done. */
async function wheeling(contents, read, timeout, what) {
  const attached = contents.debugger.isAttached()
  if (!attached) contents.debugger.attach("1.3")
  const frame = () => contents.executeJavaScript("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))")
  try {
    const end = Date.now() + timeout
    for (;;) {
      let step = await contents.executeJavaScript(read)
      if (step.done) return
      if (Date.now() > end) throw new Error(`Timed out: ${what}${step.missing ? " (it isn't on the page)" : ""}`)
      if (step.missing) {
        await frame()
        continue
      }
      await contents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: step.point.x, y: step.point.y, deltaX: 0, deltaY: step.by })
      // A wheel's scroll may be drawn over a few frames: the next step is measured once it has stopped moving.
      for (let frames = 0, last; frames < 30 && !step.done && !step.missing && step.at !== last; frames++) {
        last = step.at
        await frame()
        step = await contents.executeJavaScript(read)
      }
    }
  } finally {
    if (!attached && !contents.isDestroyed()) contents.debugger.detach()
  }
}

/**
 * Where a person would press `selector` in `contents` (a WebContents): its middle, once that's the topmost thing there
 * and stayed put a frame. A test that pressed where a node first showed pressed where it no longer was: a popover is in
 * the page before it's placed (Radix holds it off-screen until it's measured), and the Local chip's popover lists the
 * account's places above its cloud row as they load. On a busy runner cloud-machine-ui's press on Move to the cloud
 * missed, and the move never started (main, 2026-12-06). It stayed put a frame and then moved: a device's row above it
 * grew as its check answered, and moves-ui's press landed on that device's row (main, 2026-12-08). So it also waits
 * until nothing in the page says it's still settling (`data-places-settling`: the place picker's devices and their checks).
 * Fails after 10 s with what was under the point.
 */
export async function pressPoint(contents, selector) {
  const deadline = Date.now() + 10_000
  let last
  for (;;) {
    const at = await contents.executeJavaScript(`new Promise(resolve => requestAnimationFrame(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      if (!node) return resolve(null)
      const r = node.getBoundingClientRect()
      const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
      const top = document.elementFromPoint(x, y)
      const settling = document.querySelector("[data-places-settling]")
      resolve({ x, y, top: Boolean(top && node.contains(top)) && !settling, under: settling ? "a settling " + settling.outerHTML.slice(0, 100) : top ? top.outerHTML.slice(0, 120) : "nothing" })
    }))`)
    if (!at) throw new Error(`Missing target ${selector}`)
    if (at.top && last?.x === at.x && last.y === at.y) return { x: at.x, y: at.y }
    if (Date.now() > deadline) throw new Error(`${selector} never held still under the pointer: ${at.under} at ${at.x}, ${at.y}`)
    last = at
  }
}
