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
 * about:blank, the page it left collected there (`releaseLeftPage`), and once more if its renderer dies as it loads,
 * which it says. Every page a UI check loads goes through here (`check-test-page-loads.mjs`), and only a blank page,
 * which loads nothing, goes straight. A failure is the load's own, so a check that expects a cold dev server's
 * reload to abort its load still catches it.
 *
 * Chromium keeps a same-site page's renderer for the next page, and on the Mac runner that renderer died (SIGTRAP) as
 * a fixture page left one for another a moment after it loaded: shiver-card-ui's browser-to-phone step in 18 runs of 500
 * (#702), and its phone-to-quiet-scene step on main on 2026-11-16. The load then fails ERR_FAILED (-2), and whatever
 * the test asks of the page waits on a frame that's gone ("Render frame was disposed before WebFrameMain could be
 * accessed"). Through about:blank it died in none of 100, and a load whose renderer died anyway goes again on a
 * fresh one. A second death fails the test: that is no longer a one-off.
 *
 * `MAKO_TEST_KILL_LOADS` (the numbers of this window's loads, from 1, comma-separated) kills the renderer 20 ms into
 * each such load, to show the path: the probe that found it, as a switch.
 */
export async function navigate(target, url) {
  const contents = target.webContents ?? target
  const count = (loads.get(contents) ?? 0) + 1
  loads.set(contents, count)
  const kill = (process.env.MAKO_TEST_KILL_LOADS ?? "").split(",").map(Number).includes(count)
  for (let attempt = 1; ; attempt += 1) {
    let gone
    const died = (_event, details) => { gone = details }
    contents.on("render-process-gone", died)
    try {
      await contents.loadURL("about:blank")
      await releaseLeftPage(contents)
      const loading = contents.loadURL(url)
      if (kill && attempt === 1) setTimeout(() => contents.isDestroyed() || contents.forcefullyCrashRenderer(), 20)
      await loading
      return
    } catch (error) {
      // The load fails before Chromium says its renderer went: give that word a moment to come.
      if (error?.code === "ERR_FAILED") for (const end = Date.now() + 3_000; !gone && !contents.isCrashed() && Date.now() < end; ) await new Promise((done) => setTimeout(done, 25))
      if (attempt > 1 || !(contents.isCrashed() || gone)) throw error
      console.warn(`navigate: the renderer went away (${gone ? `${gone.reason}, exit ${gone.exitCode}` : "crashed"}) as ${url} loaded; loading it again`)
    } finally {
      contents.off("render-process-gone", died)
    }
  }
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
