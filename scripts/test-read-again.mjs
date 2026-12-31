import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, wheelUntil, withMotion } from "./lib/test-window.mjs"

/**
 * What a desk was refused while its host read the account's list again after it missed an update (a repair), and
 * couldn't confirm the conversation yet, it asks again by itself once the host says the repair completed (`live-listed`
 * with `ownerBack`, `readAgain`): the person presses nothing and scrolls nowhere.
 *
 * - A chart in one of another device's Threads (`?app=away-device&repairing`): refused, saying it loads once this computer
 *   has caught up, whole, on a card with nothing to press and no sign that it broke, then drawn; also when the refusal
 *   arrives after the repair completed. A chart that failed otherwise isn't asked for again. A page and a table in
 *   another of its Threads wait alike, then read.
 * - A long Thread (`?app=long-thread&repairing`): the rest of the newest turn's long command output, read as its row
 *   opens (and one that failed otherwise isn't asked for again); its prompt index, whose ticks the navigator draws; an
 *   earlier page, asked for as the reader reaches the top, read in with the reader still where they were, also when the
 *   refusal arrives after the repair completed; a turn the window let go of (`&release`), read again as the reader
 *   scrolls back to it, also when it was pressed while its refused load was out, logged once for all its turns; and
 *   its view, opened again after the window let go of it, which says it's catching up and isn't asked for again on
 *   each batch meanwhile.
 *
 * Once the host's read of the list stalls instead (`?…&repairing`, `stall()`), each says this computer couldn't catch up
 * and offers the one action that reads the list again: a press once it can be read reads each thing once, and a stall
 * the old host said is forgotten when this desk's host restarts.
 *
 * Each also when it's shown or asked for again while its read is out, joining that read, and the refusal it shares
 * arrives after the repair completed. While a read waits it says so with nothing to press, a view refused meanwhile
 * raises no notice, and a row closed while it waits stops waiting; one still waiting when this desk's host restarts,
 * or when this desk's account changes, asks again, though the host names nothing.
 *
 * The mock desk's host refuses as Electron hands a refusal to a window, after its own words.
 *
 * Screenshots go to the printed directory, or to the directory given as the first argument.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-read-again-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-read-again-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_READ_AGAIN_ROOT: root, MAKO_READ_AGAIN_EVIDENCE: evidence, MAKO_READ_AGAIN_URL: server.resolvedUrls.local[0] }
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
  console.log(`Read again evidence: ${evidence}`)
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_READ_AGAIN_ROOT
  const evidence = process.env.MAKO_READ_AGAIN_EVIDENCE
  const base = process.env.MAKO_READ_AGAIN_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => {
    console.error("Read again verification exceeded its 540-second limit")
    app.exit(1)
  }, 540_000)
  const window = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 800)
  const page = window.webContents
  const warnings = []
  page.on("console-message", (details) => {
    if (details.level === "warning") warnings.push(details.message)
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))")
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await wait(30)
    }
  }
  const words = "[...document.querySelectorAll('[data-live-conversation]')].map((node) => node.innerText).join('\\n')"
  // What a read refused during a repair says while it waits to be asked again, and once that repair stalled.
  const refusal = /catching up with the account/
  const stalledWords = /couldn’t catch up with the account/
  // Waits in Node until `check` (an async function) holds.
  const untilHeld = async (check, label) => {
    const deadline = Date.now() + 20_000
    while (!(await check())) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`Condition timed out: ${label}`)
      }
      await wait(30)
    }
  }

  // A chart in one of the Studio's Threads, in the call that read it among the turn's reads. `setUp` runs in the page
  // before the chart is asked for.
  const button = (text) => `[...document.querySelectorAll('[data-live-conversation] button')].find((node) => node.innerText.includes(${JSON.stringify(text)}))`
  const drawn = `Boolean(document.querySelector('[data-live-conversation] img[src^="data:image/png"]'))`
  const openChart = async (query, setUp = "true") => {
    await navigate(window, `${base}?mock&cloud=signed-in&app=away-device${query}&theme=dark`)
    await until(`Boolean(document.querySelector('[data-thread-row][data-conversation-id="a7a70000-0000-4000-8000-0000000000a3"]'))`, "the Studio's Thread in the rail")
    await evaluate(setUp)
    await evaluate(`document.querySelector('[data-thread-row][data-conversation-id="a7a70000-0000-4000-8000-0000000000a3"]').click(), true`)
    await until(`Boolean(${button("Read a file")})`, "the turn's reads")
    await evaluate(`${button("Read a file")}.click(), true`)
    await until(`Boolean(${button("checkout-latency.png")})`, "the call that read the chart")
    await evaluate(`${button("checkout-latency.png")}.click(), true`)
  }
  // Each read of a file the desk asks the host for is counted, and while `__holding` its answer (settled as it was
  // asked) waits for `__release`.
  const holdFiles = `(() => {
    const read = window.mako.readLiveFile
    Object.assign(window, { __fileReads: 0, __released: [], __holding: true })
    window.mako.readLiveFile = (...args) => {
      window.__fileReads++
      const answer = read(...args)
      if (!window.__holding) return answer
      answer.catch(() => {})
      return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
    }
    return true
  })()`
  const release = "(window.__holding = false, window.__released.splice(0).forEach((answer) => answer()), true)"

  // A picture or page that waits says so whole on a card with nothing to press and no sign that it broke.
  const waitsWhole = async (what) => {
    const card = await evaluate(`JSON.stringify([...document.querySelectorAll('[data-live-conversation] [data-media-waiting]')].map((node) => ({
      status: node.getAttribute("role"), words: node.innerText, whole: getComputedStyle(node.lastElementChild).whiteSpace !== "nowrap" })))`)
    const cards = JSON.parse(card)
    assert.ok(cards.length > 0, `${what} waits on a card`)
    for (const { status, whole, words: said } of cards) {
      assert.deepEqual({ status, whole }, { status: "status", whole: true }, `${what} waits on a card that says its reason whole`)
      assert.match(said, refusal, `${what} says what it waits for`)
    }
    assert.equal(await evaluate("document.querySelectorAll('[data-live-conversation] [data-media-unavailable]').length"), 0, `${what} isn't shown as broken`)
    assert.equal(await evaluate(`[...document.querySelectorAll('[data-live-conversation] button')].filter((node) => /^(Retry|Refresh)/.test(node.getAttribute("aria-label") ?? node.title ?? "")).length`), 0, `${what} offers nothing to press`)
  }

  await openChart("&repairing")
  await until(`${refusal}.test(${words})`, "the chart refused while the listing is repaired")
  // The row enters with motion: the screenshot waits for it to settle.
  await wait(1_000)
  await capture("chart-refused-during-repair")
  assert.equal(await evaluate(drawn), false, "not drawn while refused")
  await waitsWhole("the chart")
  await evaluate("window.awayScene.repaired(), true")
  await until(drawn, "the chart drawn once the repair completed")
  await capture("chart-after-repair")
  assert.doesNotMatch(await evaluate(words), refusal, "no refusal left")
  console.log("A chart refused while the listing was repaired draws by itself once the repair completes")

  // Refused, but the refusal arrives after the host said the repair completed: asked again all the same.
  await openChart("&repairing", holdFiles)
  await until("window.__released.length > 0", "the chart's read on its way")
  await evaluate("window.awayScene.repaired(), true")
  await evaluate(release)
  await until(drawn, "the chart refused as the repair completed drawn")
  console.log("A chart whose refusal arrives after the repair completed draws by itself")

  // Shown again while its read is still out, a chart joins that read. Told meanwhile that it can be read, the refusal it
  // shares came after, so it asks again, though it began after the telling.
  await openChart("&repairing", holdFiles)
  await until("window.__released.length > 0", "the chart's read on its way")
  await evaluate("window.awayScene.repaired(), true")
  await evaluate(`${button("checkout-latency.png")}.click(), true`)
  await until(`!document.querySelector('[data-live-conversation] [data-inline-file-preview]')`, "the chart's call closed")
  await evaluate(`${button("checkout-latency.png")}.click(), true`)
  await until(`Boolean(document.querySelector('[data-live-conversation] [data-inline-file-preview]'))`, "the chart's call open again")
  await wait(500)
  assert.equal(await evaluate("window.__fileReads"), 1, "shown again, it joins the read already out")
  await evaluate(release)
  await until(drawn, "the chart that joined a read refused as the repair completed drawn")
  console.log("A chart shown again while its read was out, refused after the repair completed, draws by itself")

  const retryImage = `document.querySelector('[data-inline-file-preview] button[aria-label^="Retry preview"]')`
  await openChart("", `(() => {
    const read = window.mako.readLiveFile
    window.__fileReads = 0
    window.mako.readLiveFile = async (...args) => {
      const file = await read(...args)
      if (++window.__fileReads !== 1) return file
      return { ...file, thumbnailUrl: file.previewUrl, previewUrl: undefined }
    }
    return true
  })()`)
  await until(`Boolean(${retryImage})`, "a thumbnail alone offers retry in a full preview")
  assert.equal(await evaluate("window.__fileReads"), 1)
  await evaluate(`${retryImage}.click(), true`)
  await until(drawn, "retry draws the original after a thumbnail-only reply")
  assert.equal(await evaluate("window.__fileReads"), 2, "retry bypasses the cached thumbnail")

  await openChart("&missing-chart")
  await until(`Boolean(${retryImage})`, "a missing copy has an inline retry")
  await evaluate("window.awayScene.repaired(), true")
  await until(drawn, "a missed chart returns in place when the owner is back")
  await openChart("&missing-chart")
  await until(`Boolean(${retryImage})`, "a missing chart can be requested again")
  await evaluate(`${retryImage}.click(), true`)
  await until(drawn, "the chart loads on retry without leaving the Thread")

  // Another failure isn't the host's to fix by reading its list again: it stays until the person asks.
  await openChart("", `(() => {
    window.__fileReads = 0
    window.mako.readLiveFile = async () => {
      window.__fileReads++
      throw new Error("This file was not found on the computer running the Thread.")
    }
    return true
  })()`)
  await until(`/was not found/.test(${words})`, "the chart missing")
  const missing = await evaluate("window.__fileReads")
  await evaluate("window.awayScene.repaired(), true")
  await wait(1_500)
  assert.equal(await evaluate("window.__fileReads"), missing, "a missing file isn't asked for again when the owner is back")
  console.log("A chart that failed otherwise isn't asked for again when the owner is back")

  // A page and a table in another of the Studio's Threads, refused alike: the page waits on its card, the table's row
  // says it waits with no Retry, and both read by themselves once the repair completed.
  await navigate(window, `${base}?mock&cloud=signed-in&app=away-device&repairing&theme=dark`)
  const runbookRow = `document.querySelector('[data-thread-row][data-conversation-id="a7a70000-0000-4000-8000-0000000000a4"]')`
  await until(`Boolean(${runbookRow})`, "the Studio's runbook Thread in the rail")
  await evaluate(`${runbookRow}.click(), true`)
  await until(`Boolean(${button("Read a file")})`, "the runbook turn's reads")
  await evaluate(`${button("Read a file")}.click(), true`)
  await until(`Boolean(${button("refunds-runbook.html")})`, "the call that opened the runbook")
  await evaluate(`${button("refunds-runbook.html")}.click(), true`)
  const table = `document.querySelector('[data-live-conversation] [data-inline-file-preview$="/refunds.csv"]')`
  await until(`Boolean(document.querySelector('[data-live-conversation] [data-media-waiting]')) && ${refusal}.test(${table}?.innerText ?? "")`, "the page and the table refused while the listing is repaired")
  await wait(1_000)
  await capture("page-and-table-refused-during-repair")
  await waitsWhole("the page")
  assert.match(await evaluate(`${table}.querySelector('[role="status"]')?.innerText ?? ""`), refusal, "the table says it waits")
  await evaluate("window.awayScene.repaired(), true")
  await until(`!${refusal}.test(${words}) && !document.querySelector('[data-live-conversation] [data-media-waiting]')`, "the page and the table read once the repair completed")
  assert.doesNotMatch(await evaluate(words), /could not be read|unavailable/, "both read")
  assert.ok(await evaluate(`Boolean(${table}.querySelector('[aria-label="Refresh refunds.csv"]'))`), "the table offers its Refresh again once read")
  await capture("page-and-table-after-repair")
  console.log("A page and a table refused while the listing was repaired wait on cards with nothing to press, then read by themselves")

  // The same, but the host's read of the list stalls while they wait (the account's devices can't be read, say): both
  // say this computer couldn't catch up, and each offers to try again, which reads the list again. Once that completes
  // the repair, both read, the one not pressed too.
  await navigate(window, `${base}?mock&cloud=signed-in&app=away-device&repairing&theme=dark`)
  await until(`Boolean(${runbookRow})`, "the Studio's runbook Thread in the rail")
  await evaluate(`${runbookRow}.click(), true`)
  await until(`Boolean(${button("Read a file")})`, "the runbook turn's reads")
  await evaluate(`${button("Read a file")}.click(), true`)
  await until(`Boolean(${button("refunds-runbook.html")})`, "the call that opened the runbook")
  await evaluate(`${button("refunds-runbook.html")}.click(), true`)
  await until(`Boolean(document.querySelector('[data-live-conversation] [data-media-waiting]')) && ${refusal}.test(${table}?.innerText ?? "")`, "the page and the table waiting")
  await evaluate("window.awayScene.stall(), true")
  const pageCard = "document.querySelector('[data-live-conversation] [data-media-unavailable]')"
  await until(`${stalledWords}.test(${pageCard}?.innerText ?? "") && ${stalledWords}.test(${table}?.innerText ?? "")`, "the page and the table say the repair stalled")
  assert.equal(await evaluate("document.querySelectorAll('[data-live-conversation] [data-media-waiting]').length"), 0, "nothing says it loads by itself")
  assert.ok(await evaluate(`Boolean(${pageCard}.querySelector('button[aria-label="Retry preview of refunds-runbook.html"]'))`), "the page offers to try again")
  assert.ok(await evaluate(`Boolean(${table}.querySelector('[aria-label="Retry refunds.csv"]'))`), "the table offers to try again")
  assert.equal(await evaluate(`${table}.querySelectorAll('[aria-label="Retry refunds.csv"], [aria-label="Refresh refunds.csv"]').length`), 1, "and only that: one action")
  // At 1280 px the page card's line is whole, not cut off.
  assert.ok(await evaluate(`(() => {
    const line = [...${pageCard}.querySelectorAll('span')].find((node) => !node.children.length && ${stalledWords}.test(node.textContent))
    return Boolean(line) && line.scrollWidth <= line.clientWidth
  })()`), "the page card says all of it")
  await wait(500)
  await capture("page-and-table-repair-stalled")
  // Tried again while the list still can't be read: stalled again, still offering it.
  await evaluate(`${table}.querySelector('[aria-label="Retry refunds.csv"]').click(), true`)
  await until(`${stalledWords}.test(${table}?.innerText ?? "") && Boolean(${table}.querySelector('[aria-label="Retry refunds.csv"]'))`, "the table stalled again, still offering to try again")
  await evaluate("window.awayScene.heal(), true")
  await evaluate(`${table}.querySelector('[aria-label="Retry refunds.csv"]').click(), true`)
  await until(`!${stalledWords}.test(${words}) && !${refusal}.test(${words}) && !document.querySelector('[data-live-conversation] [data-media-unavailable], [data-live-conversation] [data-media-waiting]')`, "the page and the table read once the list was read again")
  assert.ok(await evaluate(`Boolean(${table}.querySelector('[aria-label="Refresh refunds.csv"]'))`), "the table offers its Refresh again once read")
  await capture("page-and-table-after-stalled-repair")
  console.log("A page and a table waiting on a repair that stalled offer to try again, which reads the list again, then both read")

  // An earlier page of a long Thread, asked for as the reader reaches the top. `setUp` runs in the page once it's open.
  const long = "10a90000-0001-4000-8000-0000000010a9"
  const held = `import('/src/state/acp-state.ts').then(({ acpStore }) => { const held = acpStore.get().conversations[${JSON.stringify(long)}]; return (held?.blocks?.length ?? 0) + (held?.base?.entries.length ?? 0) })`
  const showLong = async (query = "&repairing", count = 200) => {
    await navigate(window, `${base}?mock&app=long-thread&questions=${count}${query}&theme=dark`)
    // Opened as its row opens it: the rail holds many Threads above it.
    await until(`import('/src/state/acp-state.ts').then(({ acpStore }) => Boolean(acpStore.get().conversations[${JSON.stringify(long)}]))`, "the long Thread listed")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
    await until(`${held}.then((count) => count > 0)`, "the long Thread's newest page")
  }
  const openLong = async (setUp) => {
    await showLong()
    await evaluate(setUp)
    const before = await evaluate(held)
    await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')", "window.__earlier > 0", { timeout: 20_000 })
    return before
  }
  // Each earlier page the desk asks the host for is counted, and while `__holding` its answer waits for `__release`.
  const holdEarlier = (holding) => `(() => {
    const read = window.mako.liveRead
    Object.assign(window, { __earlier: 0, __released: [], __holding: ${holding} })
    window.mako.liveRead = (id, input) => {
      if (input?.kind !== "earlier") return read(id, input)
      window.__earlier++
      const answer = read(id, input)
      if (!window.__holding) return answer
      answer.catch(() => {})
      return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
    }
    return true
  })()`

  // The rest of the newest turn's long command output, read as its row opens.
  // How many reads and components wait to be told a conversation can be read again (`readAgain`).
  const waitingNow = "import('/src/state/transcript-owner.ts').then(({ readAgainWaiting }) => readAgainWaiting())"
  // Its id carries the place of the page it came on.
  const run = `document.querySelector('[data-transcript-tool$=":long-run"] button')`
  const runWords = `(document.querySelector('[data-transcript-tool$=":long-run"]')?.innerText ?? "")`
  const group = `[...document.querySelectorAll('[data-live-conversation] button')].filter((node) => node.innerText.includes("Ran a command")).at(-1)`
  const outputRead = `!${refusal}.test(${words}) && (${words}).split("keeps its rows by path").length > 100`
  await showLong()
  await until(`Boolean(${group})`, "the newest turn's calls")
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  // The prompt index, refused as the Thread opened, waits too.
  await wait(1_000)
  const listening = await evaluate(waitingNow)
  await evaluate(`${run}.click(), true`)
  await until(`${refusal}.test(${runWords})`, "the rest of its output refused while the listing is repaired")
  await wait(1_000)
  // The window's view, read again as the Thread opened, was refused as well, and says nothing either.
  assert.doesNotMatch(await evaluate("document.body.innerText"), /could not refresh|Error invoking remote method/, "a view refused during a repair raises no notice")
  assert.doesNotMatch(await evaluate(runWords), /Try again/, "the output waits, offering nothing to press")
  await capture("tool-output-waiting-during-repair")
  assert.equal(await evaluate(waitingNow), listening + 1, "the row waits to be told it can read it")
  // Closed while it waits, it no longer does.
  await evaluate(`${run}.click(), true`)
  await until(`${waitingNow}.then((count) => count === ${listening})`, "the closed row's wait gone")
  await evaluate(`${run}.click(), true`)
  await until(`${refusal}.test(${runWords})`, "refused again as it opens again")
  // This desk's host restarts during the repair: the new one never refused it and names nothing, yet the row asks again.
  await evaluate("window.longScene.restarted(), true")
  await until(outputRead, "the rest of its output read once the host restarted")
  console.log("The rest of a long output refused while the listing was repaired, with no notice, is read by itself once the host restarts")

  await showLong()
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  await evaluate(`${run}.click(), true`)
  await until(`${refusal}.test(${runWords})`, "the rest of its output refused while the listing is repaired")
  await evaluate("window.longScene.repaired(), true")
  await until(outputRead, "the rest of its output read once the repair completed")
  console.log("The rest of a long output refused while the listing was repaired is read by itself once the repair completes")

  // The host's read of the list stalls while that output waits: it says this computer couldn't catch up and offers to
  // try again, which reads the list again and, once that completes the repair, the output.
  await showLong()
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  await evaluate(`${run}.click(), true`)
  await until(`${refusal}.test(${runWords})`, "the rest of its output refused while the listing is repaired")
  await evaluate("window.longScene.stall(), true")
  await until(`${stalledWords}.test(${runWords})`, "the rest of its output says the repair stalled")
  const restAgain = `[...document.querySelectorAll('[data-transcript-tool$=":long-run"] button')].find((node) => node.innerText === "Try again")`
  assert.ok(await evaluate(`Boolean(${restAgain})`), "and offers to try again")
  await evaluate("window.longScene.heal(), true")
  await evaluate(`${restAgain}.click(), true`)
  await until(outputRead, "the rest of its output read once the list was read again")
  console.log("The rest of a long output waiting on a repair that stalled offers to try again, which reads the list again, then reads")

  // Opened again while its read is out, the row joins that read, and asks again once it's refused after the telling.
  await showLong()
  await evaluate(`(() => {
    const read = window.mako.liveRead
    Object.assign(window, { __details: 0, __released: [], __holding: true })
    window.mako.liveRead = (id, input) => {
      if (input?.kind !== "detail") return read(id, input)
      window.__details++
      const answer = read(id, input)
      if (!window.__holding) return answer
      answer.catch(() => {})
      return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
    }
    return true
  })()`)
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  await evaluate(`${run}.click(), true`)
  await until("window.__released.length > 0", "the rest of its output asked for")
  await evaluate("window.longScene.repaired(), true")
  await evaluate(`${run}.click(), true`)
  await evaluate(`${run}.click(), true`)
  await wait(500)
  assert.equal(await evaluate("window.__details"), 1, "opened again, it joins the read already out")
  await evaluate(release)
  await until(outputRead, "the rest of an output that joined a read refused as the repair completed")
  console.log("A long output opened again while its read was out, refused after the repair completed, is read by itself")

  // The rest of that output failing otherwise isn't the host's to fix by reading its list again: it waits for the person.
  await showLong("")
  await evaluate(`(() => {
    const read = window.mako.liveRead
    window.__details = 0
    window.mako.liveRead = (id, input) => {
      if (input?.kind !== "detail") return read(id, input)
      window.__details++
      return Promise.reject(new Error("Error invoking remote method 'mako:live-read': Error: That retained history item is unavailable."))
    }
    return true
  })()`)
  await until(`Boolean(${group})`, "the newest turn's calls")
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  await evaluate(`${run}.click(), true`)
  await until(`/retained history item is unavailable/.test(${words})`, "the rest of its output failed")
  const details = await evaluate("window.__details")
  await evaluate("window.longScene.repaired(), true")
  await wait(1_500)
  assert.equal(await evaluate("window.__details"), details, "an output that failed otherwise isn't asked for again")
  console.log("The rest of a long output that failed otherwise isn't asked for again when the owner is back")

  // This desk's account changes during a repair (here it signs out): what waits asks again, though the host names
  // nothing, as the conversations this window could read are no longer the ones it was refused for.
  await showLong("&repairing&cloud=signed-in")
  await evaluate(`(() => {
    const read = window.mako.liveRead
    window.__details = 0
    window.mako.liveRead = (id, input) => {
      if (input?.kind === "detail") window.__details++
      return read(id, input)
    }
    return true
  })()`)
  await until(`Boolean(${group})`, "the newest turn's calls")
  await evaluate(`${group}.click(), true`)
  await until(`Boolean(${run})`, "the newest turn's command")
  await evaluate(`${run}.click(), true`)
  await until(`${refusal}.test(${runWords})`, "the rest of its output refused while the listing is repaired")
  await wait(1_500)
  const refusedReads = await evaluate("window.__details")
  assert.equal(refusedReads, 1, "refused, it waits rather than asking again")
  await evaluate("import('/src/state/cloud-account.ts').then(({ cloudAccount }) => cloudAccount.signOut())")
  await until(`window.__details > ${refusedReads}`, "the rest of its output asked again once the account changed")
  console.log("The rest of a long output refused while the listing was repaired is asked for again once this desk's account changes")

  // Its prompt index, refused as it opens: the navigator draws a tick for every question once the repair completed,
  // with the reader still at the newest page.
  // Its ticks group questions when they don't fit, so the count is the one the navigator names.
  const questions = "parseInt(document.querySelector('[data-navigator-tick]')?.parentElement?.getAttribute('aria-label') ?? '0')"
  const promptWaits = "import('/src/state/prompt-index.ts').then(({ promptIndexWaits }) => JSON.stringify(promptIndexWaits()))"
  // A native page briefly unavailable still yields a successful index containing the journal.
  // Keep that part visible and recover the omitted native quarter without another open or scroll.
  await showLong("&repairing", 800)
  await until(`${promptWaits}.then(waits => JSON.parse(waits).reasking === 1)`)
  await evaluate(`(() => {
    const read = window.mako.liveRead
    window.indexReads = 0
    window.mako.liveRead = async (id, input) => {
      const result = await read(id, input)
      if (input.kind !== "prompts" || ++window.indexReads !== 1) return result
      const index = JSON.parse(result.data)
      index.complete = false
      index.prompts = index.prompts.filter(entry => entry.place.side === "live")
      const data = JSON.stringify(index)
      return { ...result, data, total: data.length }
    }
    window.longScene.repaired()
    return true
  })()`)
  await until(`${questions} === 600 && window.indexReads === 1`, "journal visible while native prompts are missing")
  const firstTick = "document.querySelector('[data-navigator-tick]')"
  const hoverFirst = () => evaluate(`(() => {
    const tick = ${firstTick}
    const box = tick.getBoundingClientRect()
    tick.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.x + 4, clientY: box.y + 2 }))
  })()`)
  await hoverFirst()
  await capture("partial-index")
  await until(`${questions} === 800 && window.indexReads === 2`, "native prompts recovered on the same view")
  await hoverFirst()
  await capture("full-index")
  const third = "document.querySelectorAll('[data-navigator-flyout] li')[2]"
  await evaluate(`${third}.querySelector('[aria-expanded]').click()`)
  await until(`${third}.querySelector("p")?.textContent.length > 640`, "the rest of the question")
  assert.equal(await evaluate(`${third}.querySelector("p").textContent`),
    await evaluate("import('/src/dev/mock-long-thread.ts').then(m => m.longSnapshot().base.entries[6].text.trim())"))
  await capture("expanded-question")
  await evaluate(`${third}.querySelector("button").click()`)
  await until("!!document.querySelector('[data-landed][data-exchange=native-user-long-user-2]')", "jump to third grouped question")
  console.log("Recovered 800 questions after an incomplete index of 600, expanded and jumped to question three")

  // All 60 questions precede 471 Fin reports. The tail alone has none. Delay the automatic retry, then
  // click while the page names the question but only the pending index knows its cursor.
  await showLong("&repairing&reports=471", 531)
  await until(`${promptWaits}.then(waits => JSON.parse(waits).reasking === 1)`, "the first read refused during repair")
  await evaluate(`(() => {
    const read = window.mako.liveRead
    window.__indexes = 0
    window.mako.liveRead = async (id, input) => {
      if (input.kind === "prompts") {
        if (++window.__indexes === 1) throw new Error("Could not read prompts while reconnecting.")
        if (window.__indexes === 2) {
          await new Promise(resolve => { window.__indexReady = resolve })
          throw new Error("Connection dropped during the jump.")
        }
      }
      if (input.kind === "snapshot" && input.from?.blocks === 0 && !window.__failedJump) {
        window.__failedJump = true
        throw new Error("Could not load that page.")
      }
      return read(id, input)
    }
    window.longScene.repaired()
    return true
  })()`)
  await until(`${questions} === 60 && window.__indexes === 1`, "questions before the retry")
  const tail = await evaluate(held)
  await until("window.__indexes === 2", "the retry without scrolling")
  assert.equal(await evaluate(held), tail)
  window.setSize(1100, 740)
  await until("innerWidth === 1100 && Boolean(document.querySelector('[data-navigator-tick][aria-current]'))", "the active tick after resizing")
  await evaluate(`(() => {
    const active = document.querySelector('[data-navigator-tick][aria-current]')
    active.focus()
    active.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
  })()`)
  await until("document.activeElement?.dataset.row === '0' && Boolean(document.querySelector('[data-navigator-flyout]'))", "the first question under keyboard focus")
  await evaluate("document.activeElement.click()")
  await until("Boolean(document.querySelector('[data-navigator-tick][aria-busy]'))", "the jump waiting for its cursor")
  assert.equal(await evaluate(questions), 60)
  await evaluate("window.__indexReady()")
  const retryQuestion = "[...document.querySelectorAll('[data-sonner-toast] button')].find(button => button.innerText === 'Retry')"
  await until(`window.__failedJump && Boolean(${retryQuestion})`, "the original click survives another index failure and offers Retry for a failed page")
  assert.equal(await evaluate("Boolean(document.querySelector('[data-navigator-tick][aria-busy]'))"), false)
  await capture("question-retry")
  await evaluate(`${retryQuestion}.click()`)
  await until(`Boolean(document.querySelector('[data-landed][data-exchange="acp-request-10a90000-0000-4000-8000-000000000000"]'))`, "the first question highlighted")
  assert.equal(await evaluate(questions), 60)
  assert.equal(await evaluate("window.__indexes"), 3)
  window.setSize(1280, 800)
  console.log("A tail of 471 Fin reports keeps all 60 questions through a failed index read and a jump during retry")

  // The owner changes with a click waiting for a cursor. Its replacement must be able to answer immediately.
  // A late answer from the previous owner can neither resume that click nor replace the new index.
  await showLong("&repairing&reports=471", 531)
  await until(`${promptWaits}.then(waits => JSON.parse(waits).reasking === 1)`, "waiting for repair before the owner change")
  await evaluate(`(() => {
    const read = window.mako.liveRead
    Object.assign(window, { __reads: 0, __jumps: 0 })
    window.mako.liveRead = async (id, input) => {
      if (input.kind === "prompts" && ++window.__reads <= 2) {
        const first = window.__reads === 1
        const answer = await read(id, input)
        await new Promise(resolve => {
          if (first) window.__oldAnswer = resolve
          else window.__newAnswer = resolve
        })
        return answer
      }
      if (input.kind === "snapshot" && input.from?.blocks === 0) window.__jumps++
      return read(id, input)
    }
    window.longScene.repaired()
    return true
  })()`)
  await until("Boolean(window.__oldAnswer)", "the previous owner's read held")
  await evaluate("document.querySelector('[data-navigator-tick]').click()")
  await until("Boolean(document.querySelector('[data-navigator-tick][aria-busy]'))", "the old owner's pending click")
  await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore, replaceAcpConversation }) => {
    const id = ${JSON.stringify(long)}
    replaceAcpConversation(id, { ...acpStore.get().conversations[id], epoch: "10a90000-0000-4000-8000-00000000e90d" })
    return true
  })`)
  await until("window.__newAnswer && !document.querySelector('[data-navigator-tick][aria-busy]')", "the new owner takes over")
  await evaluate("window.__oldAnswer()")
  await until(`${questions} === 60 && document.querySelector('[data-navigator-tick][aria-current]')?.dataset.row === "59"`, "the new owner stays at the tail")
  assert.equal(await evaluate("window.__jumps"), 0)
  await evaluate("document.querySelector('[data-navigator-tick]').click()")
  await until("Boolean(document.querySelector('[data-navigator-tick][aria-busy]'))", "a fresh click waits for the new owner")
  await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
  await until("!document.querySelector('[data-live-conversation]')", "back on the original tab")
  await evaluate("window.__newAnswer()")
  await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
  await until(`${questions} === 60 && !document.querySelector('[data-navigator-tick][aria-busy]')`, "the rail is ready on return")
  assert.equal(await evaluate("window.__jumps"), 0)
  await evaluate("document.querySelector('[data-navigator-tick]').click()")
  await until("window.__jumps === 1", "a fresh click loads the first question")
  console.log("A pending click is canceled across owner changes and tab switches, and the next click works")

  await showLong()
  await until(`${questions} > 0`, "the navigator's questions for the newest page")
  await wait(1_000)
  const loaded = await evaluate(questions)
  assert.ok(loaded < 200, `only the newest page's questions while the index is refused (${loaded})`)
  assert.equal(JSON.parse(await evaluate(promptWaits)).reasking, 1)
  // Asked again while the repair lasts (its next demand, 5 s on) and refused again: it still waits once.
  const indexWaiting = await evaluate(waitingNow)
  await wait(5_100)
  await evaluate(`import('/src/state/prompt-index.ts').then(({ wantPromptIndex }) => (wantPromptIndex(${JSON.stringify(long)}), true))`)
  await wait(1_000)
  assert.equal(await evaluate(waitingNow), indexWaiting, "a second refusal replaces the first one's wait")
  assert.equal(JSON.parse(await evaluate(promptWaits)).reasking, 1)
  await evaluate("window.longScene.repaired(), true")
  await until(`${questions} === 200`, "every question once the repair completed")
  // Read, it waits on nothing, and no longer watches the window's store.
  assert.deepEqual(JSON.parse(await evaluate(promptWaits)), { reasking: 0, askAgain: 0, watching: false })
  console.log(`A prompt index refused while the listing was repaired is read by itself once the repair completes (${loaded} questions, then 200)`)

  // This desk's host restarts during the repair, before the next demand (5 s on) would ask: the new host names
  // nothing, yet the index is asked for again.
  await showLong()
  await until(`${promptWaits}.then((waits) => JSON.parse(waits).reasking === 1)`, "the index refused as the Thread opened")
  await evaluate("window.longScene.restarted(), true")
  await until(`${questions} === 200`, "every question once the host restarted")
  console.log("A prompt index refused while the listing was repaired is read by itself once the host restarts")

  // The long Thread is left, let go of and opened again during a repair: its view is refused, so with nothing to draw
  // the pane says it's catching up, with nothing to press. A batch of the Thread's meanwhile, which the window can't
  // merge with no view held, doesn't ask for the view again; the account changing does, though the host names
  // nothing, and once the repair completed the view is read.
  await showLong("&repairing&cloud=signed-in")
  await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
  await until(`import('/src/state/live-recovery.ts').then(({ unloadLive }) => unloadLive(${JSON.stringify(long)}))`, "the long Thread let go of")
  await evaluate(`(() => {
    const read = window.mako.liveRead
    window.__views = 0
    window.mako.liveRead = (id, input) => {
      if (id === ${JSON.stringify(long)} && input?.kind === "snapshot") window.__views++
      return read(id, input)
    }
    return true
  })()`)
  await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
  const viewWaiting = "document.querySelector('[data-view-waiting]')"
  await until(`${refusal}.test(${viewWaiting}?.innerText ?? "")`, "the pane says it's catching up")
  assert.equal(await evaluate(held), 0, "nothing held to draw")
  assert.equal(await evaluate(`${viewWaiting}.getAttribute("role")`), "status")
  assert.doesNotMatch(await evaluate("document.body.innerText"), /could not refresh|Couldn’t refresh|Error invoking remote method/, "a view refused during a repair raises no notice")
  assert.equal(await evaluate(`${viewWaiting}.parentElement.querySelectorAll('button').length`), 0, "it offers nothing to press")
  await capture("view-waiting-during-repair")
  const viewReads = await evaluate("window.__views")
  await evaluate("(window.longScene.batch(), window.longScene.batch(), true)")
  await wait(1_500)
  assert.equal(await evaluate("window.__views"), viewReads, "a batch meanwhile doesn't ask for the view again")
  await evaluate("import('/src/state/cloud-account.ts').then(({ cloudAccount }) => cloudAccount.signOut())")
  await until(`window.__views > ${viewReads}`, "the view asked for again once the account changed")
  await until(`${refusal}.test(${viewWaiting}?.innerText ?? "")`, "the pane still catching up, refused again")
  await evaluate("window.longScene.repaired(), true")
  await until(`${held}.then((count) => count > 0)`, "the view read once the repair completed")
  await until(`!${viewWaiting}`, "the pane no longer waiting")
  await wait(1_000)
  await capture("view-after-repair")
  console.log("A Thread opened again during a repair says it's catching up, asks nothing on a batch but again on an account change, and reads once the repair completes")

  // Each view read of the long Thread is counted.
  const countViews = `(() => {
    const read = window.mako.liveRead
    window.__views = 0
    window.mako.liveRead = (id, input) => {
      if (id === ${JSON.stringify(long)} && input?.kind === "snapshot") window.__views++
      return read(id, input)
    }
    return true
  })()`
  const views = () => evaluate("window.__views")
  const viewsRefused = () => warnings.filter((line) => /A conversation's view waits for the account's list/.test(line)).length
  const revision = `import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[${JSON.stringify(long)}]?.revision)`
  // Let go of and opened again during a repair, the long Thread's view is refused: it waits, with nothing held.
  const waitForView = async () => {
    await showLong("&repairing&cloud=signed-in")
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
    await until(`import('/src/state/live-recovery.ts').then(({ unloadLive }) => unloadLive(${JSON.stringify(long)}))`, "the long Thread let go of")
    await evaluate(countViews)
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
    await until(`${refusal}.test(${viewWaiting}?.innerText ?? "")`, "the pane says it's catching up")
  }

  // The long Thread, read whole, hears a batch it can't merge (it skips a revision) once a repair began: the view the
  // batch asks for is refused, so it waits with its view drawn.
  const hydrated = `import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[${JSON.stringify(long)}]?.hydrated === true)`
  const drawnWaits = async () => {
    await showLong("&cloud=signed-in")
    await until(hydrated, "the long Thread read whole")
    const refused = viewsRefused()
    await evaluate("(window.longScene.repair(), window.longScene.gap(), true)")
    await untilHeld(async () => viewsRefused() > refused, "the drawn Thread's view refused")
    assert.ok(await evaluate(hydrated), "its view still held")
  }

  // So it waits, still drawn, with no line over what it draws. Batches it can't merge meanwhile ask nothing, and the
  // repair's naming reads the view once, which brings the Thread to where its stream is.
  {
    await drawnWaits()
    await evaluate(countViews)
    await wait(1_000)
    assert.ok(await evaluate(`${held}.then((count) => count > 0)`), "the Thread still drawn")
    assert.equal(await evaluate(`Boolean(${viewWaiting})`), false, "no catching-up line over what it draws")
    assert.equal(await evaluate("document.querySelectorAll('[data-live-conversation] [data-mend]').length"), 0, "nothing to press")
    await capture("drawn-view-waiting-during-repair")
    await evaluate("(window.longScene.gap(), true)")
    const through = await evaluate("window.longScene.gap()")
    await wait(1_500)
    assert.equal(await views(), 0, "batches meanwhile ask for nothing")
    await evaluate("window.longScene.repaired(), true")
    await until(`${revision}.then((at) => at === ${through})`, "the view read once named, where the stream is")
    await wait(1_500)
    assert.equal(await views(), 1, "the naming reads the view once")
    assert.equal(await evaluate(`Boolean(${viewWaiting})`), false, "no catching-up line once read")
    assert.ok(await evaluate(`${held}.then((count) => count > 0)`), "the Thread still drawn once read")
    console.log("A drawn Thread waits for its view during a repair with no line over it, asks nothing on later batches, and reads once named")
  }

  // Waiting for its view with nothing held, the long Thread is left for another, so it isn't on screen when the
  // repair is named: nothing reads it then.
  {
    await waitForView()
    const asked = await views()
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
    await evaluate("window.longScene.repaired(), true")
    await wait(1_500)
    assert.equal(await views(), asked, "the naming reads nothing that isn't on screen")
    // Named, it no longer waits: opened again, its view is read with no catching-up line meanwhile.
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __released: [], __holding: true })
      window.mako.liveRead = (id, input) => {
        const answer = read(id, input)
        if (!window.__holding || input?.kind !== "snapshot") return answer
        answer.catch(() => {})
        return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
      }
      return true
    })()`)
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
    await until("window.__released.length > 0", "its view read out, held")
    await wait(500)
    assert.equal(await evaluate(`Boolean(${viewWaiting})`), false, "opened once named, it doesn't say it's catching up")
    await evaluate(release)
    await until(`${held}.then((count) => count > 0)`, "its view read once opened")
    console.log("A Thread waiting off screen with nothing held reads nothing when the repair is named, and no longer waits")
  }

  // Waiting for its view while drawn, the long Thread is left for another before the repair is named: nothing reads it
  // then, but it no longer waits, so a batch it can't merge afterwards asks for its view, once.
  {
    await drawnWaits()
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
    await evaluate(countViews)
    await evaluate("window.longScene.repaired(), true")
    await wait(1_500)
    assert.equal(await views(), 0, "the naming reads nothing that isn't on screen")
    const through = await evaluate("window.longScene.gap()")
    await until(`${revision}.then((at) => at === ${through})`, "the view asked for by a batch after the naming")
    await wait(1_500)
    assert.equal(await views(), 1, "the batch asks for the view once")
    console.log("A drawn Thread waiting off screen when the repair is named reads nothing then, and its next batch it can't merge asks for its view once")
  }

  // Its view's read is out when the repair is named, and refused after: read again all the same.
  {
    await showLong("&repairing&cloud=signed-in")
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
    await until(`import('/src/state/live-recovery.ts').then(({ unloadLive }) => unloadLive(${JSON.stringify(long)}))`, "the long Thread let go of")
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __views: 0, __released: [], __holding: true })
      window.mako.liveRead = (id, input) => {
        if (id !== ${JSON.stringify(long)} || input?.kind !== "snapshot") return read(id, input)
        window.__views++
        const answer = read(id, input)
        if (!window.__holding) return answer
        answer.catch(() => {})
        return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
      }
      return true
    })()`)
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
    await until("window.__released.length > 0", "the view's read out, held")
    await evaluate("(window.longScene.repaired(), true)")
    await wait(300)
    await evaluate(release)
    await until(`${held}.then((count) => count > 0)`, "the view read again, its refusal having come after the naming")
    await until(`!${viewWaiting}`, "nothing said once read")
    console.log("A view whose refusal arrives after the repair was named is read again by itself")
  }

  // A read sent while the view waits for its naming is out when the repair names it: the naming leaves that read be,
  // since the host answers it only once repaired. Refused all the same (its pass stalled, the naming came from
  // elsewhere), it's read again, as the naming it would wait for has come.
  {
    await waitForView()
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __released: [], __holding: true })
      window.mako.liveRead = (id, input) => {
        if (id !== ${JSON.stringify(long)} || input?.kind !== "snapshot") return read(id, input)
        const answer = read(id, input)
        if (!window.__holding) return answer
        answer.catch(() => {})
        return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
      }
      return true
    })()`)
    await evaluate(`import('/src/state/live-recovery.ts').then(({ hydrateLive }) => (void hydrateLive(${JSON.stringify(long)}), true))`)
    await until("window.__released.length > 0", "a read sent while it waits, held")
    await evaluate("(window.longScene.repaired(), true)")
    await wait(300)
    await evaluate(release)
    await until(`${held}.then((count) => count > 0)`, "the view read again after its refusal")
    await until(`!${viewWaiting}`, "nothing said once read")
    console.log("A read sent while the view waited, refused after the naming that left it be, is read again")
  }

  // The same read, refused after the naming once the person has gone to another Thread: nothing reads it then, as nothing
  // reads a Thread off screen at its naming. Opening it reads it.
  {
    await waitForView()
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __released: [], __holding: true })
      window.mako.liveRead = (id, input) => {
        if (id !== ${JSON.stringify(long)} || input?.kind !== "snapshot") return read(id, input)
        const answer = read(id, input)
        if (!window.__holding) return answer
        answer.catch(() => {})
        return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
      }
      return true
    })()`)
    await evaluate(`import('/src/state/live-recovery.ts').then(({ hydrateLive }) => (void hydrateLive(${JSON.stringify(long)}), true))`)
    await until("window.__released.length > 0", "a read sent while it waits, held")
    await evaluate("(window.longScene.repaired(), true)")
    await wait(300)
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.deactivate(personNow()), true))")
    const asked = await views()
    await evaluate(release)
    await wait(1_500)
    assert.equal(await views(), asked, "nothing reads it off screen")
    await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => (acp.open(personNow(), ${JSON.stringify(long)}), true))`)
    await until(`${held}.then((count) => count > 0)`, "opened, it's read")
    console.log("A read sent while the view waited, refused after its naming once the Thread is off screen, reads nothing until it's opened")
  }

  // Answered once repaired, a read sent while the view waited is the view the naming asks for, so that naming leaves
  // it be. A later naming while it's still out (the owner back again) is news it can't confirm: the view is read again.
  {
    await waitForView()
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __views: 0, __released: [], __holding: true })
      window.mako.liveRead = (id, input) => {
        if (!window.__holding || id !== ${JSON.stringify(long)} || input?.kind !== "snapshot") return read(id, input)
        return new Promise((resolve, reject) => window.__released.push(() => read(id, input).then(resolve, reject)))
      }
      return true
    })()`)
    await evaluate(`import('/src/state/live-recovery.ts').then(({ hydrateLive }) => (void hydrateLive(${JSON.stringify(long)}), true))`)
    await until("window.__released.length > 0", "a read sent while it waits, held")
    await evaluate("(window.longScene.repaired(), true)")
    await wait(300)
    await evaluate("(window.longScene.repaired(), true)")
    await wait(300)
    await evaluate(release)
    await until(`${held}.then((count) => count > 0)`, "the view read")
    await wait(1_000)
    assert.equal(await views(), 2, "the read that was out, then once more for the later naming")
    console.log("A naming leaves a read sent while the view waited for it be, and a later naming reads the view again")
  }

  // Closed while it waits, the window forgets the wait: the host forgets a closed reader's refusal and never names it.
  {
    await waitForView()
    const before = await evaluate(waitingNow)
    await evaluate("Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => acp.close(personNow()))")
    await until(`import('/src/state/acp-state.ts').then(({ acpStore }) => !acpStore.get().conversations[${JSON.stringify(long)}])`, "the long Thread closed")
    assert.equal(await evaluate(waitingNow), before - 1, "closed, nothing waits for its naming")
    console.log("A Thread closed while it waits for its view no longer waits for its naming")
  }

  // The host's read of the list stalls while the long Thread's view waits: the pane says this computer couldn't catch up
  // and offers to try again, which reads the list again. Stalled again, it still offers it; once a read of the list
  // completes the repair, the view is read.
  {
    await waitForView()
    const mend = `[...document.querySelectorAll('[data-mend]')].find((node) => ${stalledWords}.test(node.innerText))`
    await evaluate("window.longScene.stall(), true")
    await until(`Boolean(${mend})`, "the pane says the repair stalled")
    assert.equal(await evaluate(`Boolean(${viewWaiting})`), false, "it no longer says it loads by itself")
    assert.equal(await evaluate(`${mend}.querySelector('button')?.innerText`), "Try again")
    await capture("view-repair-stalled")
    const asked = await views()
    await evaluate(`${mend}.querySelector('button').click(), true`)
    await until(`window.__views > ${asked} && Boolean(${mend})`, "tried again and stalled again, still offering it")
    assert.equal(await evaluate(held), 0, "nothing held while it can't be read")
    await evaluate("window.longScene.heal(), true")
    const pressed = await views()
    await evaluate(`${mend}.querySelector('button').click(), true`)
    await until(`${held}.then((count) => count > 0)`, "the view read once the list was read again")
    await until(`!${mend} && !${viewWaiting}`, "nothing said once read")
    await wait(1_500)
    assert.equal(await views() - pressed, 1, "the press reads the view once: the naming it brings reads nothing more")
    await capture("view-after-stalled-repair")
    console.log("A view waiting on a repair that stalled offers to try again, which reads the list again, then reads")
  }

  // A drawn Thread whose repair stalls says so over what it draws, and offers to try again. Once the list can be read,
  // the press reads the view once, which brings the Thread to where its stream is.
  {
    await drawnWaits()
    const mend = `[...document.querySelectorAll('[data-mend]')].find((node) => ${stalledWords}.test(node.innerText))`
    await evaluate("window.longScene.stall(), true")
    await until(`Boolean(${mend})`, "the drawn Thread says its repair stalled")
    assert.ok(await evaluate(`${held}.then((count) => count > 0)`), "still drawn")
    await capture("drawn-view-repair-stalled")
    await evaluate("window.longScene.heal(), true")
    const through = await evaluate("window.longScene.gap()")
    await evaluate(countViews)
    await evaluate(`${mend}.querySelector('button').click(), true`)
    await until(`!${mend}`, "the drawn Thread read once the list was read again")
    await until(`${revision}.then((at) => at === ${through})`, "where its stream is")
    await wait(1_500)
    assert.equal(await views(), 1, "the press reads the view once")
    await capture("drawn-view-after-stalled-repair")
    console.log("A drawn Thread whose repair stalled says so over it, and a press once the list can be read reads its view once")
  }

  // Stalled, then this desk's host restarts: the new host's repair never stalled, so a refusal from it says the Thread
  // is catching up, never that it couldn't.
  {
    await drawnWaits()
    const mend = `[...document.querySelectorAll('[data-mend]')].find((node) => ${stalledWords}.test(node.innerText))`
    await evaluate("window.longScene.stall(), true")
    await until(`Boolean(${mend})`, "stalled before the restart")
    await evaluate("(window.longScene.restarted(), true)")
    await until(`!${mend}`, "the restart's read draws it")
    await evaluate(`(() => {
      const read = window.mako.liveRead
      window.mako.liveRead = (id, input) => id === ${JSON.stringify(long)} && input?.kind === "snapshot"
        ? Promise.reject(new Error("Error invoking remote method 'mako:live-read': Error: This computer couldn't read the account's Threads again after it missed an update, so it can't confirm this Session yet. Open it again once it's connected."))
        : read(id, input)
      return true
    })()`)
    const refused = viewsRefused()
    await evaluate("(window.longScene.gap(), true)")
    await untilHeld(async () => viewsRefused() > refused, "refused by the new host")
    await wait(800)
    assert.equal(await evaluate(`Boolean(${mend})`), false, "no line says this computer couldn't catch up")
    console.log("A stall the old host said is forgotten when this desk's host restarts")
  }

  // A turn the window let go of, read again as the reader scrolls back down to it during a repair.
  const releasedTurns = `import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[${JSON.stringify(long)}]?.releasedTurns?.length ?? 0)`
  await showLong("&release")
  await evaluate(holdEarlier(false))
  await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')", "window.__earlier > 2", { timeout: 30_000 })
  // The window looks for turns past its share when what it holds or reads changes, at most every 5 seconds: a reader
  // resting at the top for that long and moving a little lets the turns it read longest ago go.
  await wait(5_500)
  await evaluate("(() => { document.querySelector('[data-transcript-viewport]').scrollTop += 4; return true })()")
  await until(`${releasedTurns}.then((count) => count > 0)`, "turns the window let go of")
  const turn = await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[${JSON.stringify(long)}].releasedTurns[0].id)`)
  const released = `document.querySelector('[data-exchange=${JSON.stringify(turn)}]')`
  await evaluate("window.longScene.repair(), true")
  const saidBefore = warnings.length
  // Only turns near the reader are drawn: the reader wheels down until it's in view.
  await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')",
    `(() => { const box = ${released}?.getBoundingClientRect(); return Boolean(box && box.bottom > 0 && box.top < innerHeight) })()`,
    { deltaY: 400, timeout: 30_000 })
  await until(`${released}?.hasAttribute('data-unloaded') && /Loading turn/.test(${released}.innerText)`, "the turn let go of, in view, asked for")
  await wait(1_500)
  assert.ok(await evaluate(`${released}.hasAttribute('data-unloaded')`), "not read in while refused")
  assert.match(await evaluate(`${released}.innerText`), /Loading turn/, "it waits, offering nothing to press")
  await capture("released-turn-refused-during-repair")
  // Every turn mounted is refused alike: the log says so once until the conversation is named.
  const said = warnings.slice(saidBefore).filter((line) => /Earlier turns wait for the account's list/.test(line)).length
  assert.equal(said, 1, `the refused turns are logged once (${said})`)
  // The host's read of the list stalls: the turn offers to be loaded again, by the one press it has.
  await evaluate("window.longScene.stall(), true")
  await until(`/Try loading this turn again/.test(${released}?.innerText ?? "")`, "the turn let go of offers to load again once the repair stalled")
  await evaluate("window.longScene.repaired(), true")
  await until(`${released} && !${released}.hasAttribute('data-unloaded')`, "the turn read again once the repair completed")
  console.log("A turn the window let go of, refused while the listing was repaired, is read again by itself once the repair completes")

  // A turn let go of whose load is out and refused during a repair, pressed while that load is out (so joining it)
  // after the repair completed, when the view read the naming asks fails: only the turn's own re-ask, judged by the
  // count its load began at, brings it back.
  {
    await showLong("&release")
    await evaluate(holdEarlier(false))
    await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')", "window.__earlier > 2", { timeout: 30_000 })
    await wait(5_500)
    await evaluate("(() => { document.querySelector('[data-transcript-viewport]').scrollTop += 4; return true })()")
    await until(`${releasedTurns}.then((count) => count > 0)`, "turns the window let go of")
    const turn = await evaluate(`import('/src/state/acp-state.ts').then(({ acpStore }) => acpStore.get().conversations[${JSON.stringify(long)}].releasedTurns[0].id)`)
    const released = `document.querySelector('[data-exchange=${JSON.stringify(turn)}]')`
    await evaluate("window.longScene.repair(), true")
    // Snapshots are held while `__holding`; once `__failNext` is set, the next one asked fails outright.
    await evaluate(`(() => {
      const read = window.mako.liveRead
      Object.assign(window, { __snapshots: [], __released: [], __holding: true, __failNext: false })
      window.mako.liveRead = (id, input) => {
        if (input?.kind !== "snapshot") return read(id, input)
        if (window.__failNext) {
          window.__failNext = false
          window.__snapshots.push("failed")
          return Promise.reject(new Error("This view read failed."))
        }
        window.__snapshots.push(window.__holding ? "held" : "passed")
        const answer = read(id, input)
        if (!window.__holding) return answer
        answer.catch(() => {})
        return new Promise((resolve, reject) => window.__released.push(() => answer.then(resolve, reject)))
      }
      return true
    })()`)
    await wheelUntil(window, "document.querySelector('[data-transcript-viewport]')",
      `(() => { const box = ${released}?.getBoundingClientRect(); return Boolean(box && box.bottom > 0 && box.top < innerHeight) })()`,
      { deltaY: 400, timeout: 30_000 })
    await until("window.__released.length > 0", "the turn's load out, held")
    await evaluate("(window.__failNext = true, window.longScene.repaired(), true)")
    await wait(300)
    await evaluate(`${released}.querySelector('button').click(), true`)
    await wait(300)
    await evaluate(release)
    await until(`${released} && !${released}.hasAttribute('data-unloaded')`, "the joined turn read again by its own re-ask")
    console.log(`A turn let go of, pressed while its refused load was out, is read again by its own re-ask (${await evaluate("JSON.stringify(Object.groupBy(window.__snapshots, (read) => read))").then((text) => Object.entries(JSON.parse(text)).map(([how, reads]) => `${reads.length} ${how}`).join(", "))} snapshot reads)`)
  }

  let before = await openLong(holdEarlier(false))
  await wait(1_500)
  const asked = await evaluate("window.__earlier")
  assert.equal(await evaluate(held), before, "the earlier page refused while the listing is repaired")
  assert.doesNotMatch(await evaluate("document.body.innerText"), /could not refresh|Error invoking remote method/, "a view refused during a repair raises no notice")
  await capture("earlier-refused-during-repair")
  await evaluate("window.longScene.repaired(), true")
  await until(`${held}.then((count) => count > ${before})`, "the earlier page read in once the repair completed")
  await wait(1_000)
  await capture("earlier-after-repair")
  const again = (await evaluate("window.__earlier")) - asked
  assert.ok(again >= 1 && again <= 2, `asked again once the repair completed, not in a loop (${again})`)
  console.log(`An earlier page refused while the listing was repaired is read in by itself once the repair completes (${again} more ask)`)

  // Refused, but the refusal arrives after the host said the repair completed: read in all the same, with no scroll.
  before = await openLong(holdEarlier(true))
  await until("window.__released.length > 0", "the earlier page's read on its way")
  await evaluate("window.longScene.repaired(), true")
  await evaluate(release)
  await until(`${held}.then((count) => count > ${before})`, "the earlier page refused as the repair completed read in")
  console.log("An earlier page whose refusal arrives after the repair completed is read in by itself")
  clearTimeout(watchdog)
}
