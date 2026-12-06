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
 * each such load, to show the failure it makes.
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
    const loading = contents.loadURL(url)
    if (kill) setTimeout(() => contents.isDestroyed() || contents.forcefullyCrashRenderer(), 20)
    await loading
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
 * message: Chromium's reason and exit code, the page's last console lines (`watchConsole`), and the machine's memory
 * as it stands. A renderer Chromium ended for memory (`oom`), or one killed from outside (`killed`: Linux's OOM killer
 * and macOS's memory pressure both send SIGKILL), is named as the test's own load on a small runner, which a check
 * must not grow past. A crash (`crashed`) is Chromium's or the app's. `navigate` and `guardElectronCheck` say it.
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
  const said = consoles.get(contents) ?? []
  lines.push(said.length ? `the page's last console lines:\n${said.map((line) => `  ${line}`).join("\n")}` : "the page said nothing to its console")
  return lines.join("\n")
}

/** Kilobytes, as Electron reads memory, in whole megabytes. */
const mb = (kilobytes) => Math.round(kilobytes / 1024)

/** Each page's last console lines, kept from when it was first watched, for `rendererDeath`. */
const consoles = new WeakMap()
const CONSOLE_KEPT = 20

/** Keeps `contents`' last `CONSOLE_KEPT` console lines from now on, once however often it's asked. */
export function watchConsole(contents) {
  if (consoles.has(contents)) return
  const said = []
  consoles.set(contents, said)
  contents.on("console-message", (event) => {
    said.push(`[${event.level}] ${String(event.message).replace(/\s*\n\s*/g, " ").slice(0, 300)}`)
    if (said.length > CONSOLE_KEPT) said.shift()
  })
}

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
