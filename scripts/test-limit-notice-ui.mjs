import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, press } from "./lib/test-window.mjs"

// A limit on the production components and the mock bridge's Apex scene as an account ran out (`?mock&app=apex&fins=limit`),
// on the desk, the phone and the laptop's browser. Under continue it is one line of the transcript and nothing asks the
// person; under wait or ask (`&runout=wait`) one notice says the reset and offers the next place; an Apex's own move
// that was refused reads as one calm line. Screenshots of each surface, dark and light, land in the printed folder (or
// `MAKO_LIMIT_UI_SHOTS`).
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-limit-notice-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-limit-notice-ui", main: fileURLToPath(import.meta.url) }))
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, fs: { strict: false }, watch: { ignored: ["**"] } } })
  await server.listen()
  const env = { ...process.env, MAKO_LIMIT_UI_ROOT: root, MAKO_LIMIT_UI_URL: server.resolvedUrls.local[0] }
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
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_LIMIT_UI_ROOT
  const shots = process.env.MAKO_LIMIT_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  // A page that never loads is a failure here, not a job left to time out.
  setTimeout(() => {
    console.error("The limit notice's UI check took over eight minutes")
    app.exit(1)
  }, 480_000).unref()
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  await app.whenReady()
  const base = process.env.MAKO_LIMIT_UI_URL
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what = code) => {
    // Generous: a cold dev server bundles its dependencies and reloads the page first. Nothing here is timed.
    const deadline = Date.now() + 120_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}${errors.length ? `; the page said: ${errors.join(" | ")}` : ""}`)
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  /** The page at rest: fonts in and animations done, or a moment on, since a hidden window may never draw their frames. */
  const settle = () =>
    evaluate("Promise.race([document.fonts.ready.then(() => Promise.all(document.getAnimations().filter((each) => each.effect?.getTiming().iterations !== Infinity).map((each) => each.finished.catch(() => undefined)))), new Promise((done) => setTimeout(done, 1500))]).then(() => true)")
  /** The viewport a surface is drawn at, whatever the screen: a runner's 1024 px one clamps the window. A page first: emulating a window that has drawn nothing crashes. */
  const viewport = async (width, height, mobile = false) => {
    await window.loadURL("about:blank")
    await page.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile })
    await page.debugger.sendCommand("Emulation.setScrollbarsHidden", { hidden: true })
  }
  const theme = (light) => evaluate(`document.documentElement.classList.toggle('light', ${light}); document.documentElement.style.colorScheme = '${light ? "light" : "dark"}'; true`)
  /** The element `selector` names (a selector with no quote in it), cropped with a margin, in both themes. */
  const shoot = async (name, selector) => {
    const files = []
    for (const light of [false, true]) {
      await theme(light)
      await settle()
      await evaluate(`(() => { document.querySelector('${selector}').scrollIntoView({ block: 'center' }); return true })()`)
      await settle()
      // Measured once the scroll has settled: a list that lays out again as it scrolls moves what was measured first.
      const rect = await evaluate(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x - 12)), y: Math.max(0, Math.floor(r.y - 12)), width: Math.ceil(r.width + 24), height: Math.ceil(r.height + 24) } })()`)
      const file = join(shots, `${name}-${light ? "light" : "dark"}.png`)
      await writeFile(file, (await capturedPage(page, rect)).toPNG())
      files.push(file)
    }
    await theme(false)
    console.log(`SHOTS ${files.join(" ")}`)
  }

  /** Brings `node` near the top of the scroller it's in, which follows the transcript's end, and says where it is now. */
  const BRING_UP = "const bringUp = (node) => { let box = node.parentElement; while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement; if (box) { box.style.scrollBehavior = 'auto'; box.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true })); box.scrollTop += node.getBoundingClientRect().top - box.getBoundingClientRect().top - 40 } };"
  // A cold dev server reloads the page once its dependencies are bundled, aborting this load; the waits after it hold.
  const load = (url) => navigate(window, url).catch((error) => {
    if (!/ERR_ABORTED|ERR_FAILED/.test(String(error))) throw error
  })
  const text = (selector) => evaluate(`document.querySelector('${selector}')?.innerText.replace(/\\s+/g, ' ') ?? ''`)
  const rows = (selector) => evaluate(`[...document.querySelectorAll('${selector}')].map((node) => node.innerText.replace(/\\s+/g, ' '))`)
  /** The whole window, in both themes: for what's a screen, not one element. */
  const screen = async (name, setTheme = theme) => {
    const files = []
    for (const light of [false, true]) {
      await setTheme(light)
      await settle()
      const file = join(shots, `${name}-${light ? "light" : "dark"}.png`)
      await writeFile(file, (await capturedPage(page)).toPNG())
      files.push(file)
    }
    await setTheme(false)
    console.log(`SHOTS ${files.join(" ")}`)
  }
  /** A person's press on the first `selector` whose text matches `text` (`press` in `lib/test-window.mjs`). */
  const click = (selector, text) => press(page, selector, { text })
  /**
   * The composer's stacked notices opened, when they're stacked, to reach the row under the front one: a person's press
   * on "N more" (`press`), which fails if the button moved or went between aim and press. The pointer on its way to it
   * opens the stack, and until 2026-12-09 the count went as the stack opened, so the press landed on the front notice's
   * words instead (CI, 2026-12-08). Once open, the count is still there, where it was.
   */
  const FRONT = "[data-composer-notices] [data-notice-place=front]"
  const MORE = `${FRONT} [data-notice-more]`
  const openMore = async () => {
    if (!(await evaluate(`Boolean(document.querySelector('${MORE}'))`))) return
    const before = await evaluate(`(() => { const r = document.querySelector('${MORE}').getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`)
    await press(page, MORE)
    await until("Boolean(document.querySelector('[data-composer-notices][data-expanded]'))", "the stack opened by its count")
    const after = await evaluate(`(() => { const node = document.querySelector('${MORE}'); if (!node) return null; const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()`)
    assert.deepEqual(after, before, '"N more" stays where it was with the stack open')
    assert.equal(await evaluate(`document.querySelector('${MORE}').getAttribute('aria-expanded')`), "true", '"N more" says the stack is open')
  }
  const MOVED = "Continued on "
  const OUT = "Out of accounts until Sun 12:00 AM PST: Cursor and Claude Code (work)"

  await viewport(1440, 900)
  console.log("LOADING the desk")
  await load(`${base}?mock&app=apex&fins=limit`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the Apex's row")
  await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
  await click(".thread-jump-scope [data-flip-key]", "Mobile polish")
  await until("Boolean(document.querySelector('[data-composer]'))", "the Apex's composer")
  await evaluate("window.apexScene.setRunning(false); true")
  await until("Boolean(document.querySelector('[data-shiver]'))", "the Shiver card")
  await settle()

  console.log("LOADED the desk")
  // `MAKO_LIMIT_NOTICE_PART` runs one part, as CI's UI shards do: `first`, sections 1 to 4; `middle`, 5 to 7; or `later`, 8 on. Unset,
  // the whole check runs.
  // `MAKO_UI_SMOKE`: the core of it alone, for CI's smoke set (`ci-suites.mjs --smoke`): on the desk, a Thread a limit
  // holds gets one card, and its one click (Continue on work) reaches the host once.
  const SMOKE = process.env.MAKO_UI_SMOKE === "1"
  const part = SMOKE ? "middle" : process.env.MAKO_LIMIT_NOTICE_PART
  // What holds a Thread at its limit, which both parts ask for.
  const HOLD_AT_LIMIT = `import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => { const state = acpStore.get(); const current = activeAcp(state); const at = Date.now() + 3 * 60 * 60_000; acpStore.set({ conversations: { ...state.conversations, [current.key]: { ...current, requests: [...(current.requests ?? []), { id: 'held-at-limit', text: 'Keep going.', attachments: [], status: 'held', retry: { at, until: at, attempt: 1, since: Date.now(), cause: 'rate-limited', reason: "You've hit your usage limit" } }] } } }); return { key: current.key, at } })`
  // How the phone sections draw a theme, which section 5 uses too.
  const phoneTheme = (light) => evaluate(`document.documentElement.classList.toggle('light', ${light}); document.documentElement.classList.toggle('dark', ${!light}); document.documentElement.style.colorScheme = '${light ? "light" : "dark"}'; true`)
  if (!part || part === "first") {
    // 1. The Shiver card: a move reads as one, a Fin out of accounts stands apart from what finished, never folded.
    const header = await text("[data-shiver] header")
    assert.match(header, /1 failed/, `an unfinished Fin counts apart from done: ${header}`)
    const moved = await rows("[data-shiver] [data-shiver-row] [data-fin-moved]")
    assert.equal(moved.length, 3, `three moved, all of them on the card: ${moved}`)
    assert.ok(moved.every((line) => line.startsWith(MOVED)), `a moved Fin says so: ${moved}`)
    assert.equal(await evaluate("document.querySelectorAll('[data-limit-notice], [data-fin-ask]').length"), 1, "under continue no notice on the card: the one ask left is a Fin's own")
    assert.equal(await evaluate("document.querySelectorAll('[data-limit-notice]').length"), 0, "and none of it is the limit's")
    await shoot("shiver-card", "[data-shiver]")
    await evaluate("(() => { const el = document.querySelector('[data-shiver-scroller]'); el.scrollTop = el.scrollHeight; return true })()")
    await settle()
    await until("[...document.querySelectorAll('[data-shiver] [data-shiver-row]')].some((node) => node.innerText.includes('Review screen hunks'))", "the Fin out of accounts")
    const out = await evaluate("(() => { const node = [...document.querySelectorAll('[data-shiver] [data-shiver-row]')].find((each) => each.innerText.includes('Review screen hunks')); return { group: node.dataset.childGroup, text: node.innerText.replace(/\\s+/g, ' '), moved: Boolean(node.querySelector('[data-fin-moved]')) } })()")
    console.log("OUT", JSON.stringify(out))
    assert.equal(out.group, "failed", "a Fin out of accounts never reads as done")
    assert.ok(out.text.includes(OUT), "and says why, once")
    assert.equal(out.moved, false, "without the arrows: it didn't move")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-shiver] [data-shiver-row]')].find((each) => each.innerText.includes('Review screen hunks')).querySelector('[data-live-mark]')?.dataset.liveMark"), "failed", "its mark says it stopped, as its group does")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-shiver] [data-shiver-row]')].find((each) => each.innerText.includes('Review screen hunks')).querySelector('[title^=Out]')?.title ?? ''"), OUT, "its whole line is one hover away, where the row cuts it")
    await shoot("shiver-card-end", "[data-shiver]")
    await evaluate("(() => { const el = document.querySelector('[data-shiver-scroller]'); el.scrollTop = 0; return true })()")
    console.log("PASS: the Shiver card shows moves, and a Fin out of accounts apart from what finished")

    // 1b. The Apex's own move of a Fin, refused: one calm line, not red, no JSON; opened, its reasons in words.
    const REFUSED_ROW = "document.querySelector('[data-tool-refused]')"
    // Each folded group that may hold it, opened by a press of its own, one after another as a person would.
    // The next is marked before its press, so the wait is for that one to open: a group opened may show folded ones
    // of its own.
    const NEXT_FOLDED = "(() => { const next = [...document.querySelectorAll('button[aria-expanded=false]')].find((each) => /steps?|Moved fin:dictation|Didn't move/.test(each.innerText)); document.querySelector('[data-check-next]')?.removeAttribute('data-check-next'); next?.setAttribute('data-check-next', ''); return Boolean(next) })()"
    for (let groups = 0; !(await evaluate(`Boolean(${REFUSED_ROW})`)) && (await evaluate(NEXT_FOLDED)); groups++) {
      assert.ok(groups < 20, "the refused row within 20 folded groups")
      await click("button[data-check-next]")
      await until("document.querySelector('[data-check-next]')?.getAttribute('aria-expanded') !== 'false'", "the group opened")
    }
    await until(`Boolean(${REFUSED_ROW})`, "the refused move's row")
    await evaluate(`${REFUSED_ROW}.scrollIntoView({ block: 'center' }); true`)
    assert.equal(await text("[data-tool-refused]"), "Didn't move fin:dictation to Codex · dictation stayed on Claude Code: Its harness wouldn't let go of it.", "what it didn't do and why, in one line")
    const tone = await evaluate(`(() => { const row = ${REFUSED_ROW}.closest('[data-transcript-tool]'); return { red: [...row.querySelectorAll('*')].some((node) => /negative/.test(node.getAttribute('class') ?? '')), failed: /failed/.test(row.innerText) } })()`)
    assert.deepEqual(tone, { red: false, failed: false }, "no failure's red, no failed")
    await click("button:has([data-tool-refused])")
    await until("Boolean(document.querySelector('[data-tool-refusal]'))", "its reasons, opened")
    const opened = await evaluate(`${REFUSED_ROW}.closest('[data-transcript-tool]').innerText`)
    assert.doesNotMatch(opened, /[{}]|refused: unavailable|clientKey/, `words, not JSON: ${opened}`)
    assert.match(opened, /Nothing changed/)
    // The two rows, the refused one open and the one that moved, as one picture. The transcript follows its end, where
    // the Shiver card floats, so the rows are brought up and drawn in the same moment.
    for (const light of [false, true]) {
      await theme(light)
      await settle()
      const ROWS = `[${REFUSED_ROW}.closest('[data-transcript-tool]'), [...document.querySelectorAll('[data-transcript-tool]')].find((each) => each.innerText.startsWith('Moved fin:dictation'))].filter(Boolean)`
      await evaluate(`(() => { ${BRING_UP} bringUp(${ROWS}[0]); return true })()`)
      await settle()
      const rect = await evaluate(`(() => { const rows = ${ROWS}; const boxes = rows.map((each) => each.getBoundingClientRect()); const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y)); return { x: Math.max(0, Math.floor(x - 12)), y: Math.max(0, Math.floor(y - 12)), width: Math.ceil(Math.max(...boxes.map((b) => b.right)) - x + 24), height: Math.ceil(Math.max(...boxes.map((b) => b.bottom)) - y + 24) } })()`)
      const file = join(shots, `apex-moves-${light ? "light" : "dark"}.png`)
      await writeFile(file, (await capturedPage(page, rect)).toPNG())
      console.log(`SHOTS ${file}`)
    }
    await theme(false)
    console.log("PASS: an Apex's refused move reads as one calm line, its reasons in words")

    // 2. The Thread says it once, and the composer warned before the wall.
    await until(`[...document.querySelectorAll('[data-fin-asks], [data-composer]')].length > 0`, "the composer")
    const asks = await evaluate("document.querySelector('[data-fin-asks]')?.innerText.replace(/\\s+/g, ' ') ?? ''")
    console.log("FIN ASKS", asks.slice(0, 240))
    await evaluate(`import('/src/state/accounts.ts').then(({ accounts, accountsStore }) => { accountsStore.set({ providers: [{ provider: 'claude', label: 'Claude Code', mode: 'selectable', loginCommand: 'claude login' }], accounts: [{ harness: 'claude', name: 'default', email: 'you@example.com', active: true }] }); accounts.offered({ harness: 'claude', because: 'near-limit', from: { name: 'default', email: 'you@example.com', window: { usedPercent: 92, windowMinutes: 10080, resetsAt: Date.now() + 86400000, scope: 'account' } } }) })`)
    await until("Boolean(document.querySelector('[data-account-limit]'))", "the warning before the wall")
    const warned = await text("[data-account-limit]")
    console.log("WARNING", warned)
    assert.match(warned, /When it runs out, you choose where work goes on/, "nothing moves by itself: the person chooses")
    await evaluate("import('/src/state/fin-defaults.ts').then(({ chooseRunOut }) => chooseRunOut('wait'))")
    await until("document.querySelector('[data-account-limit]')?.innerText.includes('work waits until it resets')", "the warning under wait")
    await evaluate("import('/src/state/fin-defaults.ts').then(({ chooseRunOut }) => chooseRunOut('ask'))")
    await until("document.querySelector('[data-account-limit]')?.innerText.includes('you choose')", "the warning under ask")
    assert.doesNotMatch(warned, /Switch to/, "one account has nothing to switch to")
    await shoot("warning-before-the-limit", "[data-account-limit]")
    await evaluate(`import('/src/state/accounts.ts').then(({ accounts }) => accounts.declineOffer('claude'))`)
    await evaluate(`(() => { const node = [...document.querySelectorAll('*')].find((each) => each.children.length <= 2 && each.innerText?.startsWith('Cursor is out until') && each.innerText.includes('continued 3 Fins on Claude Code')); node?.setAttribute('data-limit-test', 'line'); node?.scrollIntoView({ block: 'center' }); return Boolean(node) })()`)
    await until("Boolean(document.querySelector('[data-limit-test=line]'))", "the transcript's line")
    for (const light of [false, true]) {
      await theme(light)
      await settle()
      await evaluate(`(() => { ${BRING_UP} bringUp(document.querySelector('[data-limit-test=line]')); return true })()`)
      await settle()
      const rect = await evaluate(`(() => { const node = document.querySelector('[data-limit-test=line]'); const r = node.getBoundingClientRect(); return { x: Math.max(0, Math.floor(r.x - 12)), y: Math.max(0, Math.floor(r.y - 12)), width: Math.ceil(r.width + 24), height: Math.ceil(r.height + 24) } })()`)
      const file = join(shots, `thread-line-${light ? "light" : "dark"}.png`)
      await writeFile(file, (await capturedPage(page, rect)).toPNG())
      console.log(`SHOTS ${file}`)
    }
    await theme(false)
    const said = await text("[data-limit-test=line]")
    console.log("THREAD LINE", said)
    assert.ok(said.startsWith("Cursor is out until Sun 12:00 AM PST"), "the transcript says who is out, until when, as the tree's row does")
    assert.equal(said.split(" is out until").length, 2, "once")
    console.log("PASS: the Thread says it once, and warns before the wall")

    // 3. The Inbox: under continue the limit asks nothing, so nothing of it waits there.
    await click('[data-rail-top-row="inbox"]')
    await until("Boolean(document.querySelector('[data-inbox]'))", "the Inbox")
    await settle()
    const items = await rows("[data-inbox-item]")
    assert.equal(items.filter((item) => item.includes(" is out until") || item.includes("Got it")).length, 0, `nothing of the limit in the Inbox: ${items}`)
    await shoot("inbox", "[data-inbox]")
    console.log("PASS: under continue the Inbox holds nothing of the limit")

    // 4. The phone: its row, its Inbox, its Thread and its Agents sheet, the moved line whole.
    await viewport(390, 844, true)
    await load(`${base}scripts/phone-apex.html?app=apex&fins=limit`)
    await until("document.querySelectorAll('[data-fin-row]').length > 0", "the phone's rows")
    await settle()
    const phone = await rows("[data-fin-row]")
    assert.equal(phone.filter((row) => row.includes(" is out until")).length, 0, `the phone's rows ask nothing of it: ${phone}`)
    await screen("phone-list", phoneTheme)
    // The Inbox stands in the phone's bar, beside Search (#2737).
    await click("[data-bar-inbox]")
    await until("Boolean(document.querySelector('[data-inbox]'))", "the phone's Inbox")
    await settle()
    await screen("phone-inbox", phoneTheme)
    await load(`${base}scripts/phone-apex.html?app=apex&fins=limit`)
    await until("document.querySelectorAll('[data-fin-row]').length > 0", "the phone's rows")
    // The Apex's row: its Fins counted in its counts (`data-fin-counts`), not its text, on the calm list.
    await click('[data-thread][data-apex-row][data-fin-counts^="12 Fins"]', "Mobile polish")
    await until("Boolean(document.querySelector('[data-apex-count]'))", "the phone's Thread")
    // The notice stands in the Shiver card, which mounts after the bar does: the card is what a read of it waits for.
    await until("Boolean(document.querySelector('[data-shiver]'))", "the phone's Shiver card")
    await settle()
    assert.equal(await evaluate("document.querySelectorAll('[data-limit-notice]').length"), 0, "a phone's Thread holds no notice under continue")
    // A long line ends in its ellipsis, short of the time: a `nowrap` line takes its whole width unless the row gives it one.
    const shiver = await evaluate("[...document.querySelectorAll('button[data-shiver-row]')].map((row) => ({ text: row.innerText, over: [...row.querySelectorAll('.truncate')].some((each) => each.getBoundingClientRect().right > row.children[1].getBoundingClientRect().right + 1) }))")
    assert.ok(shiver.length > 0, "the phone's Shiver rows")
    assert.deepEqual(shiver.filter((row) => row.over).map((row) => row.text), [], "a phone's Shiver line stops short of its time")
    await screen("phone-thread", phoneTheme)
    await click("[data-apex-count]")
    await until("Boolean(document.querySelector('[data-agents-sheet]'))", "the phone's Agents sheet")
    await settle()
    await screen("phone-agents", phoneTheme)
    const line = await evaluate("(() => { const node = document.querySelector('[data-agents-sheet] [data-fin-moved] span'); return node ? { lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)), text: node.innerText, cut: node.scrollHeight > node.clientHeight + 1 } : null })()")
    console.log("PHONE MOVED", JSON.stringify(line))
    assert.ok(line, "the sheet shows the move")
    assert.equal(line.cut, false, "and all of it, on a phone with no hover to read the rest")
    console.log("PASS: the phone shows the notice once, and a move whole")

  }
  if (!part || part === "middle") {
    if (!SMOKE) {
      // 5. The laptop's browser: the Apex's Fins and their moves are on its Shiver card, its only list.
      await viewport(1280, 800)
      await load(`${base}scripts/web-desk.html?app=apex&thread=apex&fins=limit`)
      await until("document.querySelectorAll('[data-shiver] [data-shiver-row]').length > 0 || document.body.innerText.includes('Mobile polish')", "the laptop's Apex")
      await until("document.querySelectorAll('[data-shiver] [data-shiver-row] [data-fin-moved]').length >= 3", "the laptop's moves on its card")
      await settle()
      const web = await rows("[data-shiver] [data-shiver-row] [data-fin-moved]")
      console.log("LAPTOP", JSON.stringify(web.slice(0, 4)))
      await screen("laptop", phoneTheme)
      assert.equal(web.length, 3, "the laptop's browser shows the moves")
      console.log("PASS: the laptop's browser shows the moves")
    }

    // 6. An Apex whose Fins asked nothing else: under continue nothing needs the person, here or over the composer.
    await viewport(1440, 900)
    await load(`${base}?mock&app=apex&fins=limit`)
    await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the Apex's row again")
    await click(".thread-jump-scope [data-flip-key]", "Mobile polish")
    await until("Boolean(document.querySelector('[data-composer]'))", "the Apex's composer again")
    await evaluate("window.apexScene.setRunning(false); true")
    await until("Boolean(document.querySelector('[data-shiver] [data-fin-ask]'))", "the other ask on the card")
    await click("[data-shiver] [data-fin-ask] [data-fin-answer]")
    await until("!document.querySelector('[data-shiver] [data-fin-ask]')", "the other ask answered")
    await settle()
    assert.equal(await evaluate("document.querySelectorAll('[data-shiver-needs], [data-limit-notice]').length"), 0, "nothing needs the person, and no notice stands")
    await shoot("thread-notice", "[data-shiver]")
    const banner = await evaluate(`Promise.all([import('/src/state/acp-live.ts'), import('/src/state/acp.ts')]).then(([{ noteFinAsks }, { acpStore, activeAcp }]) => { noteFinAsks({ ...activeAcp(acpStore.get()), key: 'banner-probe' }); return window.mockState.notifications().items.some((each) => each.id.includes(':limit:')) })`)
    assert.equal(banner, false, "no banner for it")
    const thread = await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get()).threadId)")
    await evaluate(`import('/src/state/shiver-card-view.ts').then(({ mountShiverCard }) => mountShiverCard(${JSON.stringify(thread)}, false))`)
    await settle()
    assert.equal(await evaluate("document.querySelectorAll('[data-shiver-away]').length"), 0, "the card away, no line over the composer either")
    await evaluate(`import('/src/state/shiver-card-view.ts').then(({ mountShiverCard }) => mountShiverCard(${JSON.stringify(thread)}, true))`)
    console.log("PASS: under continue nothing of the limit needs the person, on the card, the banner or over the composer")

    // 7. Automatic sending at reset stays in place; one optional action moves this Thread sooner.
    const visibleLimitAction = `(() => { const button = [...document.querySelectorAll('[data-limit-continue] button')].find(node => node.innerText === 'Continue on work'); if (!button) return false; const r = button.getBoundingClientRect(); return r.width > 0 && r.height > 0 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`
    const revealLimitAction = async (where) => {
      await until("Boolean(document.querySelector('[data-limit-continue]'))", `${where}: its status`)
      // Higher-priority fixture notices remain intact; open the existing stack to reach the info row.
      await openMore()
      await until(visibleLimitAction, where)
    }
    const held = await evaluate(HOLD_AT_LIMIT)
    await revealLimitAction("the visible alternative action")
    assert.match(await text("[data-limit-continue]"), /^Out until .+ · personal@example\.com is out of usage\s*Continue on work\s*Wait$/, "until when, whose account, the one click to the account with room, and Wait; what's out until when, the one click to the account with room, and Wait")
    assert.equal(await evaluate("[...document.querySelectorAll('[data-limit-continue] button')].filter((each) => each.getAttribute('aria-label') !== 'More about this').length"), 3, "Continue on work, Wait and ⋯, beside the line's whole words where it's cut")
    assert.doesNotMatch(await text("[data-limit-continue]"), /Not now|Resume|Send again|Use Codex/, "another harness waits under ⋯, never beside the account")
    assert.equal(await evaluate("Number(document.querySelector('[data-usage-limit-wait]').dataset.usageLimitWait)"), held.at, "the status names the retained reset wait")
    assert.equal(await evaluate("document.querySelectorAll('[data-limit-continue]').length"), 1, "one card")
    await shoot("continue-card", "[data-limit-continue]")
    // An account offer does not replace the automatic wait with another choice card.
    await evaluate("Promise.all([import('/src/state/accounts.ts'), import('/src/state/acp.ts')]).then(([{ accountsStore }, { acpStore, activeAcp }]) => { const harness = activeAcp(acpStore.get()).harness; accountsStore.set({ limitOffers: { [harness]: { harness, because: 'refused', from: { name: 'personal' }, to: { name: 'work' } } } }) })")
    await settle()
    assert.equal(await evaluate("document.querySelectorAll('[data-limit-continue]').length"), 1, "the automatic wait remains the one status")
    assert.equal(await evaluate("document.querySelectorAll('[data-account-limit]').length"), 0, "no duplicate account choice")
    await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => accountsStore.set({ limitOffers: {} }))")
    await until("Boolean(document.querySelector('[data-limit-continue]'))", "the card back")
    await revealLimitAction("the alternative action after account offers change")
    await click("[data-limit-continue] button", "Continue on work")
    await until("window.apexScene.continues().length === 1", "the press to reach the host")
    assert.deepEqual(await evaluate("window.apexScene.continues()"), [await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get()).key)")], "for this Thread, once")
    if (!SMOKE) {
      // The laptop's browser and a phone's dock have it too: being away from the desk is when it's needed.
      for (const [name, width, height, mobile, path] of [["laptop-continue", 1280, 800, false, "scripts/web-desk.html?app=apex&thread=apex&fins=limit"], ["phone-continue", 390, 844, true, "scripts/phone-apex.html?app=apex&fins=limit"]]) {
        await viewport(width, height, mobile)
        await load(`${base}${path}`)
        if (mobile) {
          await until("document.querySelectorAll('[data-fin-row]').length > 0", `${name}: its rows`)
          // The Apex's row: its Fins counted in its counts (`data-fin-counts`), not its text, on the calm list.
          await click('[data-thread][data-apex-row][data-fin-counts^="12 Fins"]', "Mobile polish")
        }
        await until("Boolean(document.querySelector('[data-apex-count], [data-shiver]'))", `${name}: its Thread`)
        // A phone's page opens the Thread before its conversation is the active one.
        for (const deadline = Date.now() + 30_000; !(await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => Boolean(activeAcp(acpStore.get())))")); await new Promise((done) => setTimeout(done, 100))) assert.ok(Date.now() < deadline, `${name}: its conversation`)
        const held = await evaluate(HOLD_AT_LIMIT)
        await revealLimitAction(`${name}: the visible alternative action`)
        assert.match(await text("[data-limit-continue]"), /^Out until .+personal@example\.com is out of usage.*Continue on work/, `${name}: the same line`)
        assert.ok(await evaluate("[...document.querySelectorAll('[data-limit-continue] button')].some((each) => each.innerText === 'Continue on work')"), `${name}: the one click to the account with room`)
        assert.doesNotMatch(await text("[data-limit-continue]"), /Not now|Resume|Send again/)
        assert.equal(await evaluate("Number(document.querySelector('[data-usage-limit-wait]').dataset.usageLimitWait)"), held.at)
        await shoot(name, "[data-limit-continue]")
        const retained = await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get()).requests.find(request => request.id === 'held-at-limit'))")
        assert.equal(retained.status, "held", `${name}: leaving the action alone retains automatic sending`)
        assert.equal(retained.retry.at, held.at, `${name}: no dismissal or second wait replaces the reset`)
      }
    }
    console.log("PASS: a Thread a limit holds gets one card, on the desk, the laptop's browser and a phone")

  }
  if (!part || part === "later") {
    // 8. Under wait or ask, a Shiver limit is one quiet notice of the reset, not a Got it task. Its one action binds exact
    // held work, and that press is the whole answer.
    for (const [name, width, height, mobile, path] of [["shiver-reset-desk", 1440, 900, false, "?mock&app=apex&fins=limit&runout=wait"], ["shiver-reset-phone", 390, 844, true, "scripts/phone-apex.html?app=apex&fins=limit&runout=wait"]]) {
      await viewport(width, height, mobile)
      await load(`${base}${path}`)
      if (mobile) {
        await until("document.querySelectorAll('[data-fin-row]').length > 0", `${name}: rows`)
        await click('[data-thread][data-apex-row][data-fin-counts^="12 Fins"]', "Mobile polish")
      }
      await until("Boolean(document.querySelector('[data-shiver] [data-limit-notice]'))", `${name}: its notice`)
      await until("Boolean(document.querySelector('[data-limit-use]'))", `${name}: with the next place`)
      assert.equal(await evaluate("Number(document.querySelector('[data-limit-count]').dataset.limitCount)"), await evaluate("document.querySelectorAll('[data-shiver] [data-limit-notice] [data-limit-fin]').length"), `${name}: the count is the rows`)
      assert.match(await text("[data-limit-notice]"), /^Cursor is out until \w{3},? .+ · 2 Fins wait\s*They go on by themselves at the reset\.\s*Wait, all\s*Switch all to Codex.*Continue on Codex\s*Wait.*Continue on Codex\s*Wait$/, `${name}: what ran out until when, that they go on by themselves, and the click that moves them`)
      // An account's reading landing asks for the place again; the one found stays on screen while it does. The readings
      // land one by one as the desk opens, and the button went with each until the answer came back.
      assert.equal(await evaluate(`import('/src/state/accounts.ts').then(async ({ accountsStore }) => {
        let went = false
        const watching = new MutationObserver((records) => {
          for (const record of records) for (const node of record.removedNodes) if (node instanceof Element && (node.matches('[data-limit-use]') || node.querySelector('[data-limit-use]'))) went = true
        })
        watching.observe(document.body, { childList: true, subtree: true })
        accountsStore.set((state) => ({ usage: { ...state.usage, ["codex:reading-" + crypto.randomUUID()]: { status: "unavailable" } } }))
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        went ||= !document.querySelector('[data-limit-use]')
        watching.disconnect()
        return went
      })`), false, `${name}: an account's reading landing keeps the next place on screen`)
      await evaluate("document.querySelector('[data-limit-notice]').scrollIntoView({ block: 'center' }); true")
      await shoot(`${name}-waiting`, "[data-shiver]")
      const at = await evaluate(`(() => {
        window.apexScene.shiverLimitRoom(false)
        const at = Date.now() + 3 * 60 * 60_000
        window.apexScene.setChildren(window.apexScene.children().map(agent => agent.child?.limitNotice ? { ...agent, child: { ...agent.child, limitNotice: { ...agent.child.limitNotice, waiting: { count: 1, at, resets: true, version: crypto.randomUUID() } } } } : agent))
        return at
      })()`)
      await until(`document.querySelector('[data-limit-auto]')?.dataset.limitAuto === '${at}'`, `${name}: exact reset`)
      assert.match(await text("[data-limit-notice]"), /1 Fin waits\s*It goes on by itself at the reset/)
      assert.doesNotMatch(await text("[data-limit-notice]"), /Got it|Wait until|Continue on|Resume/)
      assert.equal(await evaluate("document.querySelectorAll('[data-limit-notice] button').length"), 0, `${name}: no button with nowhere to go`)
      await evaluate("document.querySelector('[data-limit-auto]').scrollIntoView({ block: 'center' }); true")
      await until("(() => { const node = document.querySelector('[data-limit-auto]'); const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()", `${name}: reset status is visible`)
      await shoot(`${name}-no-room`, "[data-limit-notice]")
      await screen(`${name}-no-room-full`)
      await evaluate("import('/src/state/accounts.ts').then(async ({ accounts }) => { await accounts.reload(); return true })")
      await until("import('/src/state/accounts.ts').then(({ accountsStore, usageKey }) => { const state = accountsStore.get(); return state.accounts.length > 0 && state.accounts.every(account => Boolean(state.usage[usageKey(account.harness, account.name)]) === !account.missing); })", `${name}: initial account readings arrived`)
      await settle()
      const reads = await evaluate("window.apexScene.shiverReads()")
      await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => { const state = accountsStore.get(); accountsStore.set({ accounts: state.accounts.map(account => ({ ...account })) }); window.apexScene.setChildren(window.apexScene.children().map(agent => agent.child?.limitNotice ? { ...agent, title: agent.title + ' update', child: { ...agent.child } } : agent)); return true })")
      await settle()
      await capturedPage(page)
      assert.equal(await evaluate("window.apexScene.shiverReads()"), reads, `${name}: unrelated roster narration does not read capacity again`)
      await evaluate("window.apexScene.setChildren(window.apexScene.children().map(agent => agent.child?.limitNotice ? { ...agent, child: { ...agent.child, limitNotice: { ...agent.child.limitNotice, waiting: { ...agent.child.limitNotice.waiting, version: crypto.randomUUID() } } } } : agent)); true")
      await until(`window.apexScene.shiverReads() > ${reads}`, `${name}: a newer exact wait refreshes its action`)

      await evaluate("window.apexScene.setChildren(window.apexScene.children().map(agent => agent.child?.limitNotice ? { ...agent, child: { ...agent.child, limitNotice: { ...agent.child.limitNotice, waiting: { ...agent.child.limitNotice.waiting, resets: false } } } } : agent)); true")
      await until("document.querySelector('[data-limit-auto]')?.innerText.includes('Next try')", `${name}: unknown reset is an automatic retry`)
      assert.doesNotMatch(await text("[data-limit-notice]"), /on by itself at|Got it/)
      await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => { window.apexScene.shiverLimitRoom(true); const state = accountsStore.get(); accountsStore.set({ usage: { ...state.usage, 'codex:shiver-fixture': { status: 'ok', windows: [] } } }); return true })")
      await until("Boolean(document.querySelector('[data-limit-use]'))", `${name}: real alternative`)
      assert.match(await text("[data-limit-notice]"), /Continue on Codex/)
      assert.equal(await evaluate("document.querySelectorAll('[data-limit-notice] button:not([data-limit-wait])').length"), 1, `${name}: one place to go, beside its Wait`)
      // In view once the card has laid out again around its Wait: a phone's card scrolls as its notice's rows land.
      await until("(() => { const button = document.querySelector('[data-limit-use]'); button.scrollIntoView({ block: 'center' }); const r = button.getBoundingClientRect(); return r.width > 0 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()", `${name}: the action is visible and clickable`)
      await settle()
      await shoot(`${name}-use-other`, "[data-limit-notice]")
      const before = await evaluate("window.apexScene.responds().length")
      await click("[data-limit-use]")
      await until("window.apexScene.shiverContinues().length === 1", `${name}: exact move reaches the host`)
      const calls = await evaluate("window.apexScene.shiverContinues()")
      assert.equal(calls[0].choice.place, "codex")
      assert.equal(calls[0].choice.waits.length, 1)
      assert.ok(calls[0].choice.waits[0].request)
      assert.equal(await evaluate("window.apexScene.responds().length"), before, `${name}: the move is never a Got it response`)
      await until("!document.querySelector('[data-limit-notice]')", `${name}: recovery clears its notice`)
    }
    console.log("PASS: pending Shiver limits have exact reset/retry status, no dismissal with no room, and one verified move on desk and phone")

    // 9. Several accounts (`docs/multiple-accounts.md`): the person's clicks, on the desk. The Thread's line opens its Wait
    // choices; a reset no one knows is a time Mako checks again; the line before sending moves this Thread to an account
    // with room; extra usage offers another account; the tree's notice switches all its Fins, or one; the way back.
    {
      // Its pictures only when asked for (`MAKO_LIMIT_UI_SHOTS`): every assertion runs in CI either way, within its time.
      const pictures = process.env.MAKO_LIMIT_UI_SHOTS !== undefined
      const shotOf = (name, selector) => pictures ? shoot(name, selector) : Promise.resolve()
      const screenOf = (name) => pictures ? screen(name) : Promise.resolve()
      await viewport(1440, 900)
      await load(`${base}?mock&app=apex&fins=limit&runout=ask`)
      await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "accounts: the Apex's row")
      await click(".thread-jump-scope [data-flip-key]", "Mobile polish")
      await until("Boolean(document.querySelector('[data-composer]'))", "accounts: the composer")
      await evaluate("window.apexScene.setRunning(false); true")
      await until("Boolean(document.querySelector('[data-shiver] [data-limit-notice]'))", "accounts: the tree's notice")
      await evaluate("window.apexScene.treeOnAccount(true)")
      await until("Boolean(document.querySelector('[data-limit-switch-all]'))", "accounts: Switch all")
      assert.match(await text("[data-limit-notice]"), /^personal@example\.com is out until .+ · 3 Fins wait.+Switch all to work@example\.com/, "what's out, by its account, and the click that moves every waiting Fin")
      assert.equal(await evaluate("Number(document.querySelector('[data-limit-count]').dataset.limitCount)"), await evaluate("document.querySelectorAll('[data-limit-fin]').length"), "the count is the rows: one list for both")
      assert.deepEqual(await rows("[data-limit-fin]"), ["Sheet motion on iPad Continue on work@example.com Wait", "Docs pass Continue on work@example.com Wait", "Icon audit Continue on work@example.com Wait"], "each Fin on its own row, to move alone or leave waiting")
      // The notice in the Apex's Overview, with Switch all and its per-Fin rows in frame, and the whole card around it.
      // The Overview's own card: the inspector may hold the tree's card too, out of view.
      await evaluate("(() => { const notice = [...document.querySelectorAll('[data-limit-notice]')].find((node) => node.querySelector('[data-limit-switch-all]') && node.getClientRects().length && !node.closest('[inert]')); notice.setAttribute('data-shot', 'tree-notice'); notice.scrollIntoView({ block: 'center' }); return true })()")
      await settle()
      assert.ok(await evaluate("(() => { const button = document.querySelector('[data-shot=tree-notice] [data-limit-switch-all]'); const r = button.getBoundingClientRect(); return r.width > 0 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()"), "Switch all is in view and clickable in the Overview")
      await shotOf("accounts-tree-switch-all", "[data-shot=tree-notice]")
      await screenOf("accounts-tree-overview")
      // Needs you: the same click on the tree's row.
      await evaluate("import('/src/state/inbox-view.ts').then(({ inboxView }) => { inboxView.open(); return true })")
      await until("Boolean(document.querySelector('[data-inbox-answer=switch-all]'))", "accounts: Switch all in Needs you")
      assert.match(await evaluate("document.querySelector('[data-inbox-answer=switch-all]').innerText"), /Switch all to work@example\.com/)
      await evaluate("(() => { const row = document.querySelector('[data-inbox-answer=switch-all]').closest('[data-inbox-item]'); row.scrollIntoView({ block: 'center' }); row.setAttribute('data-shot', 'inbox-limit'); return true })()")
      await shotOf("accounts-needs-you-switch-all", "[data-shot=inbox-limit]")
      await evaluate("import('/src/state/inbox-view.ts').then(({ inboxView }) => { inboxView.close(); return true })")
      await until("Boolean(document.querySelector('[data-limit-notice]'))", "accounts: back on the Apex")
      // A Fin's own Wait ▾, until the reset: the host holds it there, and its row folds away.
      const waitsBefore = await evaluate("window.apexScene.waitChoices().length")
      await evaluate("(() => { const trigger = [...document.querySelectorAll('[data-limit-fin] [data-limit-wait]')][0]; trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true })()")
      await until("Boolean(document.querySelector('[data-limit-wait-choice=custom]'))", "accounts: a Fin's Wait choices")
      assert.equal(await evaluate("document.querySelectorAll('[data-limit-wait-choice=hour], [data-limit-wait-choice=morning]').length"), 0, "a reset days off: no time before it is offered")
      await screenOf("accounts-tree-wait-menu")
      await click("[data-limit-wait-choice=reset]")
      await until(`window.apexScene.waitChoices().length === ${waitsBefore + 1}`, "accounts: the Fin's wait reaches the host")
      const fin = (await evaluate("window.apexScene.waitChoices()")).at(-1)
      assert.deepEqual([fin.until, fin.choice.waits.length], [{ kind: "reset" }, 1], "one Fin, at the reset")
      await until("document.querySelectorAll('[data-limit-fin]').length === 2", "accounts: a Fin left to wait folds away")
      const before = await evaluate("window.apexScene.shiverContinues().length")
      await click("[data-limit-switch-all]")
      await until(`window.apexScene.shiverContinues().length === ${before + 1}`, "accounts: Switch all reaches the host")
      const all = (await evaluate("window.apexScene.shiverContinues()")).at(-1)
      assert.equal(all.choice.place, "claude:account-work")
      assert.equal(all.choice.waits.length, 2, "Switch all takes every Fin still waiting, never the one left to wait")
      await evaluate("window.apexScene.treeOnAccount(false)")

      const key = await evaluate("import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => activeAcp(acpStore.get()).key)")
      // The host names the window the account hit, from its reading or cooldown (`LimitPlaces.window`).
      await evaluate("window.apexScene.limitWindow(true)")
      await evaluate(HOLD_AT_LIMIT)
      await until("Boolean(document.querySelector('[data-limit-line=out]'))", "accounts: the Thread's line")
      await until("document.querySelector('[data-limit-line]')?.innerText.includes('hit its 5-hour limit')", "accounts: the line names its window")
      assert.match(await text("[data-limit-line]"), /^Out until .+ · personal@example\.com hit its 5-hour limit\s*Continue on work\s*Wait$/, "when it's back first, then the account and the window it hit, and the one click")
      await openMore()
      await shotOf("accounts-thread-out", "[data-limit-line]")
      // In the narrowest composer the desk draws (a 640-wide window with its panes closed leaves it about 440 wide), the
      // time and the click stay whole; the account's words give way. Measured with the longest time the line says, a
      // reset past today at a two-digit hour ("Out until Fri 12:59 PM PST"), whatever day and hour the test runs at: a
      // reset three hours off reads that long only late in the evening, and the time was cut then (2026-12-03, 21:16 UTC).
      const LONGEST_RESET = `import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => { const state = acpStore.get(); const current = activeAcp(state); const reset = new Date(Date.now() + 2 * 24 * 60 * 60_000); reset.setHours(12, 59, 0, 0); const at = reset.getTime(); const held = current.requests.find((request) => request.id === 'held-at-limit'); acpStore.set({ conversations: { ...state.conversations, [current.key]: { ...current, requests: current.requests.map((request) => request === held ? { ...request, retry: { ...request.retry, at, until: at } } : request) } } }); return held.retry })`
      const usual = await evaluate(LONGEST_RESET)
      await until("/^Out until \\w{3},? 12:59 PM/.test(document.querySelector('[data-limit-line] p')?.previousElementSibling?.innerText ?? '')", "accounts: the line says the longest time")
      await evaluate("(() => { const stack = document.querySelector('[data-limit-line]').closest('[data-composer-notices]'); stack.dataset.narrowed = stack.style.width || ' '; stack.style.width = '440px'; return true })()")
      await settle()
      const narrow = await evaluate("(() => { const line = document.querySelector('[data-limit-line]'); const time = line.querySelector('p').previousElementSibling; const button = [...line.querySelectorAll('button')].find((each) => each.innerText.startsWith('Continue on')); const r = button.getBoundingClientRect(); const t = time.getBoundingClientRect(); return { time: time.innerText, timeWhole: time.scrollWidth <= time.clientWidth + 1 && t.right <= r.left + 1, click: r.width > 0 && r.right <= line.getBoundingClientRect().right + 1 } })()")
      assert.ok(narrow.time.startsWith("Out until") && narrow.timeWhole, `the time is never the part cut off: ${JSON.stringify(narrow)}`)
      assert.ok(narrow.click, `the click stays in the line: ${JSON.stringify(narrow)}`)
      await shotOf("accounts-thread-out-narrow", "[data-limit-line]")
      await evaluate("(() => { const stack = document.querySelector('[data-composer-notices][data-narrowed]'); stack.style.width = stack.dataset.narrowed.trim(); delete stack.dataset.narrowed; return true })()")
      // The reset the rest of the test reads, as it was.
      await evaluate(`import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => { const state = acpStore.get(); const current = activeAcp(state); acpStore.set({ conversations: { ...state.conversations, [current.key]: { ...current, requests: current.requests.map((request) => request.id === 'held-at-limit' ? { ...request, retry: ${JSON.stringify(usual)} } : request) } } }); return true })`)
      await settle()
      await evaluate("(() => { const trigger = document.querySelector('[data-limit-line] [data-notice-menu=Wait]'); trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true })()")
      await until("Boolean(document.querySelector('[data-notice-choice]'))", "accounts: the Wait choices")
      assert.ok((await rows("[data-notice-choice]")).some((row) => row.startsWith("Until the reset")) && (await rows("[data-notice-choice]")).some((row) => row.startsWith("At a time")), "until the reset, or a time of the person's own")
      await screenOf("accounts-thread-wait-menu")
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")
      await settle()
      await evaluate("(() => { const trigger = document.querySelector('[data-limit-line] [data-notice-menu=\\'More ways to go on\\']'); trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true })()")
      await until("Boolean(document.querySelector('[data-notice-choice=\\'Manage accounts\\']'))", "accounts: the line's ⋯")
      assert.deepEqual(await rows("[data-notice-choice]"), ["Try now", "Use Codex", "Switch model or harness…", "Manage accounts"], "the rest of the ways on, none of them hidden from the line it has room for")
      await screenOf("accounts-thread-more-menu")
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")
      await evaluate(`import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => { const state = acpStore.get(); const current = activeAcp(state); acpStore.set({ conversations: { ...state.conversations, [current.key]: { ...current, requests: current.requests.map((request) => request.id === 'held-at-limit' ? { ...request, retry: { ...request.retry, until: undefined, at: Date.now() + 15 * 60_000 } } : request) } } }); return true })`)
      await until("Boolean(document.querySelector('[data-limit-line=checking]'))", "accounts: no reset known")
      assert.match(await text("[data-limit-line]"), /^Out · checking again at .+ · personal@example\.com hit its 5-hour limit/, "a reset no one knows is a time Mako looks again, never a promise")
      await shotOf("accounts-thread-checking", "[data-limit-line]")
      // The click, and the transcript's line for it in the same words as the composer's: the window, not "ran out".
      await click("[data-limit-line] button", /^Continue on work$/)
      await until("Boolean(document.querySelector('[data-event^=\"Continued on\"]'))", "accounts: the move's line in the transcript")
      const moved = await text("[data-event^=\"Continued on\"]")
      assert.match(moved, /Continued on work@example\.com/, `the line says where it went: ${moved}`)
      assert.match(moved, /you chose it when personal@example\.com hit its 5-hour limit/, `and the window it hit, as the composer's line says it: ${moved}`)
      assert.doesNotMatch(moved, /ran out/, `never "ran out" once the window is known: ${moved}`)
      await evaluate("window.apexScene.limitWindow(false)")
      await evaluate(`import('/src/state/acp.ts').then(({ acpStore, activeAcp }) => { const state = acpStore.get(); const current = activeAcp(state); acpStore.set({ conversations: { ...state.conversations, [current.key]: { ...current, requests: current.requests.filter((request) => request.id !== 'held-at-limit') } } }); return true })`)
      await until("!document.querySelector('[data-limit-line]')", "accounts: the line goes with the wait")

      const until2 = Date.now() + 2 * 60 * 60_000
      await evaluate(`window.apexScene.accountRoom({ account: "default", label: "personal@example.com", until: ${until2}, instead: { name: "account-work", label: "work@example.com" } })`)
      await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => { const state = accountsStore.get(); accountsStore.set({ usage: { ...state.usage, ['claude:room-' + crypto.randomUUID()]: { status: 'unavailable' } } }); return true })")
      await until("Boolean(document.querySelector('[data-account-room]'))", "accounts: the line before sending")
      assert.match(await text("[data-account-room]"), /^Out until .+ · personal@example\.com is out of usage\s*Continue on work$/, "said before a message goes, with the one click")
      await shotOf("accounts-before-send", "[data-account-room]")
      await click("[data-account-room] button", /^Continue on work$/)
      await until("window.apexScene.switches().length === 1", "accounts: the Thread moves")
      assert.deepEqual(await evaluate("window.apexScene.switches()"), [{ conversation: key, account: "account-work" }], "this Thread, to work, once")
      await evaluate("window.apexScene.accountRoom(null)")
      await until("Boolean(document.querySelector('[data-picker-account=account-work]'))", "accounts: the composer follows the pin")
      // The pin was withdrawn and only the active login remains. The picker must still let us move there.
      await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => accountsStore.set(state => ({ accounts: state.accounts.filter(entry => entry.harness !== 'claude' || entry.active) })))")
      await until("Boolean(document.querySelector('[data-account-picker]:not([data-picker-account])'))", "accounts: no silent fallback")
      await click(".composer-input")
      await page.debugger.sendCommand("Input.insertText", { text: "Keep my draft" })
      await click("[data-account-picker]")
      await click("[data-account-row=default]")
      await until("Boolean(document.querySelector('[data-picker-account=default]'))", "accounts: back to personal")
      assert.equal(await evaluate("window.apexScene.switches().length"), 2)
      assert.equal(await evaluate("document.querySelector('.composer-input').value"), "Keep my draft")

      // The offer is about the account this Thread runs on, as the store lists it.
      await evaluate("Promise.all([import('/src/state/accounts.ts'), import('/src/state/acp.ts')]).then(([{ accountsStore }, { acpStore, activeAcp }]) => { const harness = activeAcp(acpStore.get()).harness; const state = accountsStore.get(); const active = state.accounts.find((account) => account.harness === harness && account.active); accountsStore.set({ accounts: active ? state.accounts : [...state.accounts, { harness, name: 'personal', dir: '', active: true }], limitOffers: { [harness]: { harness, because: 'overage', from: { name: active?.name ?? 'personal', ...(active?.email && { email: active.email }) }, to: { name: 'account-work', email: 'work@example.com' } } } }) })")
      await until("Boolean(document.querySelector('[data-account-limit=overage]'))", "accounts: extra usage")
      assert.match(await text("[data-account-limit=overage]"), / is on extra usage · work@example\.com has room.*Continue on work@example\.com/, "extra usage offers the account with room")
      await shotOf("accounts-overage", "[data-account-limit=overage]")
      await evaluate("import('/src/state/accounts.ts').then(({ accountsStore }) => accountsStore.set({ limitOffers: {} }))")

      await evaluate(`window.apexScene.limitBack(${JSON.stringify(key)}, "personal", Date.now() - 1_000)`)
      await evaluate("window.apexScene.setRunning(true); true")
      await settle()
      await evaluate("window.apexScene.setRunning(false); true")
      await until("Boolean(document.querySelector('[data-limit-back]'))", "accounts: the way back")
      assert.match(await text("[data-limit-back]"), /^personal has room again.*Back to personal$/)
      await shotOf("accounts-back", "[data-limit-back]")

      for (const [label, detail] of [["Running on work@example.com", "you moved it from personal@example.com"], ["Back on personal@example.com", "you moved it back: it has room again"], ["Started a new session on work@example.com with this conversation", "personal@example.com's history couldn't continue there"]])
        await evaluate(`window.apexScene.note(${JSON.stringify(key)}, ${JSON.stringify(label)}, ${JSON.stringify(detail)})`)
      await until("document.querySelectorAll('[data-event^=\"Back on\"], [data-event^=\"Continued on\"]').length >= 2", "accounts: the Thread's lines")
      await evaluate(`(() => { ${BRING_UP} bringUp(document.querySelector('[data-event^="Continued on"]')); return true })()`)
      await screenOf("accounts-transcript-lines")
      // The model picker says the account in use, and its accounts table every account's room and health.
      await evaluate("import('/src/state/accounts.ts').then(async ({ accounts }) => { await accounts.reload(); return true })")
      await until("Boolean(document.querySelector('[data-picker-account]'))", "accounts: the picker's account")
      await click("[data-account-picker]")
      await until("document.querySelectorAll('[data-accounts-table] [data-account-row]').length >= 2", "accounts: the accounts table")
      assert.ok(await evaluate("Boolean(document.querySelector('[data-accounts-table] [data-account-in-use]'))"), "the account in use is marked")
      assert.ok(await evaluate("Boolean(document.querySelector('[data-accounts-table] [data-account-health=signed-out]'))"), "a signed-out account says so, with Sign in again")
      const table = await rows("[data-accounts-table] [data-account-row]")
      assert.ok(table.some((row) => row.startsWith('work@example.com · Team Sign in again')), `each account as the person knows it, a signed-out one with its one action: ${JSON.stringify(table)}`)
      assert.ok(table.some((row) => /^team@example\.com · Enterprise \d+% left · resets /.test(row)), `every row with its room and its reset: ${JSON.stringify(table)}`)
      assert.ok(!table.some((row) => /account-(work|team)/.test(row)), "no random account id shows")
      await screenOf("accounts-picker-table")
      await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")
      await settle()
      // The composer's meter says the account and its windows.
      if (await evaluate("Boolean(document.querySelector('[data-context-meter]'))")) {
        await click("[data-context-meter]")
        await until("Boolean(document.querySelector('[data-usage-details]'))", "accounts: the meter's popover")
        await until("Boolean(document.querySelector('[data-account-windows]'))", "accounts: the account's windows in the meter")
        assert.ok((await rows("[data-account-windows] [data-usage-meter]")).length >= 2, "its 5-hour and weekly windows")
        await shotOf("accounts-meter", "[data-usage-details]")
        await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")
      }
      console.log("PASS: several accounts: the tree's Switch all and per-Fin rows, the Thread's line and its Wait choices, a reset no one knows, the line before sending, extra usage, the way back and the Thread's lines")
    }

  }

  if (!part || part === "later" || part === "draft") {
    await viewport(1440, 900)
    // A draft choice must not silence its own warning. The host can answer an earlier
    // query after the new account has already been selected.
    await load(`${base}?mock&plugins=none`)
    await until("Boolean(document.querySelector('[data-picker-account=default]'))", "draft: personal")
    await evaluate(`import('/src/state/accounts.ts').then(({ accounts }) => {
      window.spent = { status: "ok", readAt: Date.now(), windows: [{ usedPercent: 100, windowMinutes: 300, resetsAt: Date.now() + 3600000 }] }
      accounts.observed("claude", "default", window.spent)
      accounts.observed("claude", "account-team", { status: "ok", windows: [{ usedPercent: 0, windowMinutes: 300, resetsAt: Date.now() + 3600000 }] })
      return true
    })`)
    await evaluate(`window.mako.agentsAccountRoom = async (harness, name) => {
      if (harness !== "claude") return null
      if (name === "account-team") return new Promise(resolve => { window.answerTeam = resolve })
      if (window.spent.balances?.[0]?.prepaid) return null
      return { account: "default", label: "personal@example.com", until: window.spent.windows[0].resetsAt, instead: { name: "account-team", label: "team@example.com" } }
    }; true`)
    await click("[data-account-picker]")
    await until("Boolean(document.querySelector('[data-account-row=default][data-account-health=out]'))", "draft: personal is spent")
    assert.match(await text("[data-account-row=account-team]"), /100% left/)
    if (process.env.MAKO_LIMIT_UI_SHOTS) await screen("accounts-draft-choices")
    await click("[data-account-row=account-team]")
    await until("Boolean(window.answerTeam && document.querySelector('[data-picker-account=account-team]'))", "draft: Team is queried")
    await until("!document.querySelector('[data-accounts-table]')", "draft: account menu closed")
    await settle()
    await click("[data-account-picker]")
    await until("Boolean(document.querySelector('[data-account-row=default]'))", "draft: personal available")
    await click("[data-account-row=default]")
    await until("Boolean(document.querySelector('[data-picker-account=default]') && document.querySelector('[data-account-room=new]'))", "draft: returning to personal restores the warning")
    await evaluate('window.answerTeam({ account: "account-team", label: "team@example.com", until: null }); true')
    await settle()
    assert.match(await text("[data-account-room]"), /personal@example[.]com is out of usage.*Start on team/s)
    if (process.env.MAKO_LIMIT_UI_SHOTS) await screen("accounts-draft-return")
    await evaluate(`import('/src/state/accounts.ts').then(({ accounts }) => {
      window.spent = { ...window.spent, balances: [{ label: "Credits", remaining: 5, unit: "credits", prepaid: true }] }
      accounts.observed("claude", "default", window.spent)
      return true
    })`)
    await until("!document.querySelector('[data-account-room]') && Boolean(document.querySelector('[data-picker-account=default][data-account-health=connected]'))", "draft: prepaid credits restore room without a timestamp change")
    console.log("PASS: Returning to the draft's first account restores its warning despite a late response")
  }

  // A ResizeObserver whose loop the browser defers to the next frame is its notice, not the page's error.
  const failures = errors.filter((message) => !/Download the React DevTools|ResizeObserver loop completed with undelivered notifications/.test(message))
  assert.deepEqual(failures, [], JSON.stringify(failures))
  console.log("Limit notice UI: passed")
  app.exit(0)
}
