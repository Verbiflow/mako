import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

// What an agent asked below full access through Mako's tools, on the production components and the mock bridge's Apex
// scene with an ask in its conversation (`&ask=move`): the desk's card above the composer and the phone's in the dock
// say the same words, and an answer on either reaches the conversation's host and takes the card away. Screenshots
// land in the printed folder (or `MAKO_ASK_UI_SHOTS`).
if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const root = testScratch("mako-agent-ask-ui-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-agent-ask-ui", main: fileURLToPath(import.meta.url) }))
  const { createServer } = await import("vite")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  const timestamped = []
  server.httpServer.on("request", (request) => {
    if (request.url?.startsWith("/src/state/notifications.ts?t=")) timestamped.push(request.url)
  })
  await server.listen()
  if (process.argv.includes("--warm-server")) {
    // Reproduce a reused dev server: its next page imports the invalidated module with Vite's timestamp.
    await server.transformRequest("/src/state/acp-live.ts")
    const notifications = await server.moduleGraph.getModuleByUrl("/src/state/notifications.ts")
    assert.ok(notifications, "the UI's notification module is in Vite's graph")
    server.moduleGraph.invalidateModule(notifications, new Set(), Date.now(), true)
  }
  const env = { ...process.env, MAKO_ASK_UI_ROOT: root, MAKO_ASK_UI_URL: server.resolvedUrls.local[0] }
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
  if (process.argv.includes("--warm-server")) assert.ok(timestamped.length, "the fresh profile loaded Vite's timestamped notification module")
  console.log(`Agent ask UI evidence: ${process.env.MAKO_ASK_UI_SHOTS ?? join(root, "shots")}`)
}

const TITLE = "Wants to move this Thread to the cloud"
const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_ASK_UI_ROOT
  const shots = process.env.MAKO_ASK_UI_SHOTS ?? join(root, "shots")
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))
  app.dock?.hide()
  withMotion(app)
  await app.whenReady()
  const base = process.env.MAKO_ASK_UI_URL
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false, contextIsolation: true } })
  atSize(window, 1440, 900)
  const page = window.webContents
  const errors = []
  page.on("console-message", (event) => {
    if (event.level === "error") errors.push(event.message)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}${errors.length ? `; the page said: ${errors.join(" | ")}` : ""}`)
      await new Promise((done) => setTimeout(done, 40))
    }
  }
  // Once its entrance has played, the card has to be on screen and painted, not only in the document.
  const shoot = async (name, selector) => {
    await evaluate("Promise.all(document.getAnimations().filter((each) => each.effect?.getTiming().iterations !== Infinity).map((each) => each.finished.catch(() => undefined)))")
    await new Promise((done) => setTimeout(done, 300))
    const seen = await evaluate(`(() => { const box = document.querySelector('${selector}').getBoundingClientRect(); return { top: box.top, bottom: box.bottom, height: box.height, tall: innerHeight, opacity: getComputedStyle(document.querySelector('${selector}')).opacity } })()`)
    assert.ok(seen.height >= 24 && seen.top >= 0 && seen.bottom <= seen.tall && Number(seen.opacity) > 0.9, `${name}: the card isn't on screen: ${JSON.stringify(seen)}`)
    await writeFile(join(shots, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const answers = () => evaluate("window.apexScene.agentAsks()")

  // The desk: the card above the composer; Keep here reaches the host and takes it away.
  await navigate(window, `${base}?mock&app=apex&ask=move`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('[data-composer]'))", "the Apex's composer")
  await until("Boolean(document.querySelector('[data-agent-ask=move]'))", "the desk's card")
  const desk = await evaluate("document.querySelector('[data-agent-ask=move]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(desk.includes(TITLE), desk)
  await shoot("desk", "[data-agent-ask=move]")
  await evaluate("[...document.querySelectorAll('[data-agent-ask=move] button')].find((node) => node.innerText.includes('Keep here')).click(); true")
  await until("!document.querySelector('[data-agent-ask=move]')", "the answered card leaving the desk")
  const [kept] = await answers()
  assert.equal(kept.allow, false)
  console.log("PASS: the desk's card, and Keep here reaching the host")

  // To another of the person's devices: the card names the device, light and dark, and Move to build-box allows it.
  const { nativeTheme } = await import("electron")
  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    await navigate(window, `${base}?mock&app=apex&ask=move-device`)
    await evaluate(`localStorage.setItem("mako.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("mako.prefs.v1") ?? "{}"), theme: ${JSON.stringify(theme)} })); true`)
    await navigate(window, `${base}?mock&app=apex&ask=move-device`)
    await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
    await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
    await until("Boolean(document.querySelector('[data-agent-ask=move]'))", "the device move's card")
    const words = await evaluate("document.querySelector('[data-agent-ask=move]').innerText.replace(/\\s+/g, ' ')")
    assert.match(words, /wants to move this Thread to build-box/i, words)
    assert.match(words, /Move to build-box/, words)
    await shoot(`desk-device-${theme}`, "[data-agent-ask=move]")
  }
  await evaluate("[...document.querySelectorAll('[data-agent-ask=move] button')].find((node) => node.innerText.includes('Move to build-box')).click(); true")
  await until("!document.querySelector('[data-agent-ask=move]')", "the answered device card leaving the desk")
  assert.equal((await answers()).at(-1)?.allow, true)
  nativeTheme.themeSource = "light"
  await evaluate(`localStorage.removeItem("mako.prefs.v1"); true`)
  console.log("PASS: an ask to move to another device names it, light and dark")

  // The desk's Inbox: the ask is listed once, counted, with the card's two answers, and an answer takes it away.
  await navigate(window, `${base}?mock&app=apex&ask=move`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox]'))", "the Inbox")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask]').length === 1", "the ask in the Inbox, once")
  // Only the selected ask shows its answers: select it as a click on its row does.
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-answer=allow]'))", "the selected ask's answers")
  const inbox = await evaluate("document.querySelector('[data-inbox-kind=agent-ask]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(inbox.includes("Move to the cloud") && inbox.includes("Keep here"), inbox)
  assert.ok(await evaluate("!document.querySelector('[data-inbox]').innerText.includes('Nothing waits on you')"), "the Inbox says what the rail says")
  await shoot("inbox", "[data-inbox-kind=agent-ask]")
  // An answer the host refuses frees the card, so the ask can be answered again.
  await evaluate("window.apexScene.refuseNextAgentAnswer(); document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-answer=allow]').click(); true")
  await until("document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-answer=allow]')?.disabled === false && document.querySelector('[data-inbox-kind=agent-ask]')", "the refused answer freeing the card")
  await new Promise((done) => setTimeout(done, 300))
  assert.equal(await evaluate("document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-answer=allow]').disabled"), false, "a refused answer leaves the ask answerable")
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-answer=allow]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask]').length === 0", "the answered ask leaving the Inbox")
  assert.equal((await answers()).at(-1).allow, true)
  console.log("PASS: the desk's Inbox lists the ask once, and its answer reaches the host")

  // A Fin's ask goes to its Apex first, as its harness's approvals do: the person's Inbox doesn't list it on its own.
  await navigate(window, `${base}?mock&app=apex&ask=fin`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox]'))", "the Inbox")
  // The Fin's conversation held in this window, as it is once opened: its ask is in what the Inbox reads.
  await evaluate("window.mockState.hydrateLive('1ead1ead-5000-4000-8000-000000000004').then(() => true)")
  await until("Boolean(window.mockState.liveState().conversations['1ead1ead-5000-4000-8000-000000000004']?.control?.asks?.length)", "the Fin's ask, held")
  await new Promise((done) => setTimeout(done, 300))
  assert.equal(await evaluate("document.querySelectorAll('[data-inbox-kind=agent-ask]').length"), 0, "a Fin's ask isn't the person's until its Apex leaves it")
  console.log("PASS: a Fin's ask goes through its Apex, not straight to the person's Inbox")

  // On its Apex's row the Fin's ask reads in its own words, as its own card does: never as a command's approval.
  await until("[...document.querySelectorAll('[data-inbox-kind=fin]')].some((node) => node.innerText.includes('Dictation fallback'))", "the Fin's ask in the Inbox, from its Apex's row")
  await evaluate("[...document.querySelectorAll('[data-inbox-kind=fin]')].find((node) => node.innerText.includes('Dictation fallback')).click(); true")
  await until("[...document.querySelectorAll('[data-inbox-kind=fin][data-selected]')].some((node) => node.innerText.includes('Dictation fallback') && node.querySelector('[data-inbox-answer]'))", "the Fin's ask selected")
  const inboxFin = await evaluate("[...[...document.querySelectorAll('[data-inbox-kind=fin]')].find((node) => node.innerText.includes('Dictation fallback')).querySelectorAll('[data-inbox-answer]')].map((node) => node.innerText.trim().replace(/^\\d\\s*/, ''))")
  assert.deepEqual(inboxFin, ["Move to the cloud", "Keep here"], `the Inbox answers in the ask's words: ${JSON.stringify(inboxFin)}`)
  await evaluate("[...[...document.querySelectorAll('[data-inbox-kind=fin]')].find((node) => node.innerText.includes('Dictation fallback')).querySelectorAll('[data-inbox-answer]')][0].click(); true")
  await until("window.apexScene.responds().some((each) => each.allow === true)", "its answer reaching the Apex's host as an allow")
  await navigate(window, `${base}?mock&app=apex&ask=fin`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await evaluate("window.apexScene.setRunning(false); true")
  await until("[...document.querySelectorAll('[data-shiver] [data-fin-ask]')].some((node) => node.innerText.includes('Dictation fallback'))", "the Fin's ask on the Shiver card")
  const shiver = await evaluate("[...document.querySelectorAll('[data-shiver] [data-fin-ask]')].find((node) => node.innerText.includes('Dictation fallback')).innerText.replace(/\\s+/g, ' ')")
  assert.ok(shiver.includes("Move to the cloud") && shiver.includes("Keep here"), `the Shiver card answers in the ask's words: ${shiver}`)
  assert.ok(!shiver.includes("Allow once") && !shiver.includes("waits on this command"), `and not as a command's approval: ${shiver}`)
  await shoot("shiver-fin-ask", "[data-shiver]")
  console.log("PASS: a Fin's ask reads in its own words on its Apex's Shiver card and in the Inbox")

  // An ask arriving with another Thread open is said at once, by the control-only batch that carries it.
  await navigate(window, `${base}?mock&app=apex`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await until("Boolean(window.apexScene)", "the scene")
  await evaluate("window.apexScene.raiseAgentAsk(); true")
  await until("window.mockState.notifications().items.some((item) => item.body.includes('move this Thread to the cloud'))", "the notice of a new ask")
  console.log("PASS: a new ask is said as it arrives")

  // A laptop's browser: the desk's composer draws the card, and the answer reaches the host.
  window.setContentSize(1280, 800)
  await navigate(window, `${base}scripts/web-desk.html?app=apex&thread=apex&ask=move`)
  await until("Boolean(document.querySelector('[data-agent-ask=move]'))", "the laptop browser's card")
  await shoot("laptop", "[data-agent-ask=move]")
  await evaluate("[...document.querySelectorAll('[data-agent-ask=move] button')].find((node) => node.innerText.includes('Move to the cloud')).click(); true")
  await until("!document.querySelector('[data-agent-ask=move]')", "the answered card leaving the laptop browser")
  assert.equal((await answers()).at(-1).allow, true)
  console.log("PASS: the laptop browser's card, and its answer reaching the host")

  // The laptop browser's Shiver card answers a Fin's ask in its own words.
  await navigate(window, `${base}scripts/web-desk.html?app=apex&thread=apex&ask=fin`)
  await until("[...document.querySelectorAll('[data-shiver] [data-fin-ask]')].some((node) => node.innerText.includes('Dictation fallback'))", "the laptop browser's Shiver card")
  const laptopFin = await evaluate("[...document.querySelectorAll('[data-shiver] [data-fin-ask]')].find((node) => node.innerText.includes('Dictation fallback')).innerText.replace(/\\s+/g, ' ')")
  assert.ok(laptopFin.includes("Move to the cloud") && !laptopFin.includes("Allow once"), `the laptop browser answers in the ask's words: ${laptopFin}`)
  console.log("PASS: the laptop browser's Shiver card answers a Fin's ask in its own words")

  // The phone: the dock's card in the same words; Move to the cloud reaches the host and takes it away.
  window.setContentSize(390, 844)
  await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=move&open=${APEX_THREAD}`)
  await until("Boolean(document.querySelector('[data-ask=agent]'))", "the phone's card")
  const phone = await evaluate("document.querySelector('[data-ask=agent]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(phone.includes("Wants to move this Thread to the cloud"), phone)
  assert.equal(await evaluate("document.querySelector('[data-agent-answer=keep]').hasAttribute('data-refuse')"), false, "the safe answer doesn't read as a refusal")
  await shoot("phone", "[data-ask=agent]")
  await evaluate("document.querySelector('[data-agent-answer=allow]').click(); true")
  await until("!document.querySelector('[data-ask=agent]')", "the answered card leaving the phone")
  assert.equal((await answers()).at(-1).allow, true)
  console.log("PASS: the phone's card, and Move to the cloud reaching the host")

  // The phone's Inbox answers a Fin's ask in its own words too.
  await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=fin&screen=inbox`)
  await until("[...document.querySelectorAll('[data-ask=fin]')].some((node) => node.innerText.includes('Wants to move'))", "the Fin's ask in the phone's Inbox")
  const phoneFin = await evaluate("[...document.querySelectorAll('[data-ask=fin]')].find((node) => node.innerText.includes('Wants to move')).innerText.replace(/\\s+/g, ' ')")
  assert.ok(phoneFin.includes("Move to the cloud") && phoneFin.includes("Keep here") && !phoneFin.includes("Allow once"), `the phone answers in the ask's words: ${phoneFin}`)
  await shoot("phone-fin-ask", "[data-ask=fin]")
  console.log("PASS: the phone's Inbox answers a Fin's ask in its own words")

  // From inside a cloud Thread, on the desk: allowed, it's Bring it back on this Mac, which the Inbox leaves to the card.
  window.setContentSize(1440, 900)
  await navigate(window, `${base}?mock&app=apex&ask=back`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask]').length === 1", "the ask to come back in the Inbox")
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-open]'))", "the selected ask")
  assert.equal(await evaluate("document.querySelectorAll('[data-inbox-kind=agent-ask] [data-inbox-answer]').length"), 0, "only the card can press Bring it back")
  assert.ok((await evaluate("document.querySelector('[data-inbox-kind=agent-ask]').innerText")).includes("Bring it back from its Thread"), "the Inbox says where to answer it")
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask] [data-inbox-open]').click(); true")
  await until("Boolean(document.querySelector('[data-agent-ask=back]'))", "the desk's card to come back")
  await evaluate("[...document.querySelectorAll('[data-agent-ask=back] button')].find((node) => node.innerText.includes('Bring it back')).click(); true")
  await until("window.apexScene.returns().length === 1", "the desk's Bring it back")
  console.log("PASS: on the desk, allowing it presses Bring it back, and the Inbox leaves that to the card")

  // In a laptop's browser: allowed, it's the sheet that picks the Mac.
  window.setContentSize(1280, 800)
  await navigate(window, `${base}scripts/web-desk.html?app=apex&thread=apex&ask=back`)
  await until("Boolean(document.querySelector('[data-agent-ask=back]'))", "the laptop browser's card to come back")
  await evaluate("[...document.querySelectorAll('[data-agent-ask=back] button')].find((node) => node.innerText.includes('Bring it back')).click(); true")
  await until("Boolean(document.querySelector('[data-move-ask=device]'))", "the laptop browser's sheet that brings it back")
  console.log("PASS: in a laptop's browser, allowing it opens the Bring it back sheet")

  // From inside a cloud Thread: allowed on the phone, it's the sheet that picks the Mac, as the menu's Bring it back opens.
  window.setContentSize(390, 844)
  await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=back&open=${APEX_THREAD}`)
  await until("Boolean(document.querySelector('[data-ask=agent]'))", "the phone's card to come back")
  const back = await evaluate("document.querySelector('[data-ask=agent]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(back.includes("Wants to bring this Thread back to your Mac") && back.includes("Bring it back"), back)
  await evaluate("document.querySelector('[data-agent-answer=allow]').click(); true")
  await until("Boolean(document.querySelector('[data-move-ask=device]'))", "the sheet that brings it back")
  await shoot("phone-back", "[data-move-ask=device]")
  console.log("PASS: allowed, the phone's Bring it back sheet opens")

  // Values an agent asked for: a secure field each over the composer; Provide writes them as Settings does, then allows.
  window.setContentSize(1440, 900)
  const type = (selector, value) => evaluate(`(() => { const field = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)}); field.dispatchEvent(new Event("input", { bubbles: true })); return true })()`)
  const written = () => evaluate("window.mako.projectVariables('/Users/you/mako').then((view) => view.variables.filter((row) => row.scope === 'project').map((row) => row.name))")
  await navigate(window, `${base}?mock&app=apex&ask=variables`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("document.querySelectorAll('[data-agent-ask=variables] input[type=password]').length === 2", "the desk's variables card, a secure field each")
  const asked = await evaluate("document.querySelector('[data-agent-ask=variables]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(asked.includes("Wants STRIPE_KEY and STRIPE_WEBHOOK_SECRET for this project") && asked.includes("checkout tests") && asked.includes("hears only"), asked)
  assert.ok(asked.includes("from then on"), "a project not on here says its Threads here get its variables once provided")
  assert.equal(await evaluate("document.querySelector('[data-agent-ask=variables] [data-ask-send]').disabled"), true, "Provide waits for every value")
  await type("[data-variable=STRIPE_KEY]", "sk_test_mock_value_1")
  assert.equal(await evaluate("document.querySelector('[data-agent-ask=variables] [data-ask-send]').disabled"), true, "and for the second")
  await type("[data-variable=STRIPE_WEBHOOK_SECRET]", "whsec_mock_value_2")
  await shoot("variables-desk", "[data-agent-ask=variables]")
  await evaluate("document.documentElement.classList.add('light'); true")
  await shoot("variables-desk-light", "[data-agent-ask=variables]")
  await evaluate("document.documentElement.classList.remove('light'); true")
  await evaluate("document.querySelector('[data-agent-ask=variables] [data-ask-send]').click(); true")
  await until("!document.querySelector('[data-agent-ask=variables]')", "the provided card leaving the desk")
  assert.deepEqual((await answers()).at(-1), { conversationId: (await answers()).at(-1).conversationId, ask: "1ead1ead-7000-4000-8000-0000000000a9", allow: true })
  assert.ok((await written()).includes("STRIPE_KEY") && (await written()).includes("STRIPE_WEBHOOK_SECRET"), "each value went the way Settings writes one")
  assert.equal(await evaluate("window.mako.projectVariables('/Users/you/mako').then((view) => view.here)"), true, "the project is on here, so the agent's next app has them")
  assert.ok(!(await evaluate("document.body.innerText")).includes("sk_test_mock_value_1"), "no value is drawn anywhere")
  console.log("PASS: the desk's variables card takes a value each, writes them, then allows")

  // The same ask in the Inbox: the fields under the selected row; Not now declines and writes nothing.
  await navigate(window, `${base}?mock&app=apex&ask=variables`)
  await until("Boolean(document.querySelector('[data-rail-top-row=inbox]'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask]').length === 1", "the ask in the Inbox")
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask] input[type=password]').length === 2", "the Inbox's fields")
  await shoot("variables-inbox", "[data-inbox-kind=agent-ask]")
  await evaluate("document.querySelector('[data-inbox-kind=agent-ask] [data-agent-answer=keep]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=agent-ask]').length === 0", "the declined ask leaving the Inbox")
  assert.equal((await answers()).at(-1).allow, false)
  assert.ok(!(await written()).includes("STRIPE_KEY"), "Not now writes nothing")
  console.log("PASS: the Inbox takes the values in place, and Not now writes nothing")

  // A Fin's ask for values is the person's: its row in the Inbox has the field, and Provide answers through its Apex.
  await navigate(window, `${base}?mock&app=apex&ask=fin-variables`)
  await until("Boolean(document.querySelector('[data-rail-top-row=inbox]'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("[...document.querySelectorAll('[data-inbox-kind=fin]')].some((row) => row.innerText.includes('SPEECH_API_KEY'))", "the Fin's ask in the Inbox")
  await evaluate("[...document.querySelectorAll('[data-inbox-kind=fin]')].find((row) => row.innerText.includes('SPEECH_API_KEY')).click(); true")
  await until("Boolean(document.querySelector('[data-variable=SPEECH_API_KEY]'))", "the Fin's field")
  await type("[data-variable=SPEECH_API_KEY]", "speech_mock_value_3")
  await shoot("variables-fin", "[data-variables-ask]")
  const responded = (await evaluate("window.apexScene.responds()")).length
  await evaluate("document.querySelector('[data-variables-ask] [data-ask-send]').click(); true")
  await until(`window.apexScene.responds().length > ${responded}`, "the Fin's allow, through its Apex")
  assert.ok((await written()).includes("SPEECH_API_KEY"), "the Fin's value was written first")
  console.log("PASS: a Fin's ask for values is answered from its Inbox row, the value written before its allow")

  // Two Fins waiting on one value are one row in the Inbox: typed once, written once, then each Fin's ask allowed.
  await navigate(window, `${base}?mock&app=apex&ask=fin-cause`)
  await until("Boolean(document.querySelector('[data-rail-top-row=inbox]'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=cause]').length === 1", "one row for the two Fins' value")
  assert.equal(await evaluate("[...document.querySelectorAll('[data-inbox-kind=fin]')].filter((row) => row.innerText.includes('SPEECH_API_KEY')).length"), 0, "neither Fin has a row of its own")
  await evaluate("document.querySelector('[data-inbox-kind=cause]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-kind=cause] [data-variable=SPEECH_API_KEY]'))", "the cause's field")
  const causeRow = await evaluate("document.querySelector('[data-inbox-kind=cause]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(causeRow.includes("SPEECH_API_KEY") && causeRow.includes("2 Threads wait on it") && causeRow.includes("Provide to 2"), causeRow)
  await type("[data-inbox-kind=cause] [data-variable=SPEECH_API_KEY]", "speech_mock_value_4")
  await shoot("variables-cause", "[data-inbox-kind=cause]")
  const before = (await evaluate("window.apexScene.responds()")).length
  await evaluate("document.querySelector('[data-inbox-kind=cause] [data-ask-send]').click(); true")
  await until(`window.apexScene.responds().length >= ${before + 2}`, "both Fins' allows, each through its Apex")
  assert.ok((await written()).includes("SPEECH_API_KEY"), "the value was written once, before the allows")
  console.log("PASS: two Fins waiting on one value are one Inbox row, answered once")

  // The phone: the same secure fields; Provide writes each to the account under the phone's own sign-in, then allows.
  window.setContentSize(390, 844)
  for (const theme of ["dark", "light"]) {
    await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=variables&theme=${theme}&open=${APEX_THREAD}`)
    await until("document.querySelectorAll('[data-ask=agent] input[type=password]').length === 2", "the phone's variables card, a secure field each")
    const phoneAsked = await evaluate("document.querySelector('[data-ask=agent]').innerText.replace(/\\s+/g, ' ')")
    assert.ok(phoneAsked.includes("checkout tests") && phoneAsked.includes("hears only") && !phoneAsked.includes("on your Mac"), phoneAsked)
    assert.equal(await evaluate("document.querySelector('[data-ask=agent] [data-agent-answer=allow]').disabled"), true, "Provide waits for every value")
    await type("[data-ask=agent] [data-variable=STRIPE_KEY]", "sk_test_mock_value_6")
    await type("[data-ask=agent] [data-variable=STRIPE_WEBHOOK_SECRET]", "whsec_mock_value_7")
    await shoot(`variables-phone-${theme}`, "[data-ask=agent]")
  }
  await evaluate("document.querySelector('[data-ask=agent] [data-agent-answer=allow]').click(); true")
  await until("!document.querySelector('[data-ask=agent]')", "the provided card leaving the phone")
  assert.equal((await answers()).at(-1).allow, true)
  assert.deepEqual(await evaluate("[...globalThis.mockWebVariables]"), ["project:https://github.com/acme/mako:STRIPE_KEY", "project:https://github.com/acme/mako:STRIPE_WEBHOOK_SECRET"], "each value went to the account by the ask's repository")
  assert.ok(!(await evaluate("document.body.innerText")).includes("sk_test_mock_value_6"), "no value is drawn anywhere")
  console.log("PASS: the phone's variables card writes each value to the account, then allows")

  // A Fin's ask on the phone's Inbox: the field in its row, its allow through its Apex once the value is written.
  await navigate(window, `${base}scripts/phone-apex.html?app=apex&ask=fin-variables&screen=inbox`)
  await until("Boolean(document.querySelector('[data-ask=fin] [data-variable=SPEECH_API_KEY]'))", "the Fin's field on the phone")
  await type("[data-ask=fin] [data-variable=SPEECH_API_KEY]", "speech_mock_value_8")
  await shoot("variables-phone-fin", "[data-ask=fin]")
  const phoneResponded = (await evaluate("window.apexScene.responds()")).length
  await evaluate("document.querySelector('[data-ask=fin] [data-agent-answer=allow]').click(); true")
  await until(`window.apexScene.responds().length > ${phoneResponded}`, "the Fin's allow from the phone, through its Apex")
  assert.ok((await evaluate("[...globalThis.mockWebVariables]")).includes("project:https://github.com/acme/mako:SPEECH_API_KEY"), "the Fin's value was written first")
  console.log("PASS: a Fin's ask for values is answered on the phone, the value written before its allow")
  window.setContentSize(1440, 900)

  // An MCP server's values ask on the same card: kept for that server alone, never the project's variables.
  await navigate(window, `${base}?mock&app=apex&ask=server-values`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("document.querySelectorAll('[data-agent-ask=variables] input[type=password]').length === 1", "the server's values card, the same secure card")
  const serverAsked = await evaluate("document.querySelector('[data-agent-ask=variables]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(serverAsked.includes("Wants Authorization for the MCP server linear") && serverAsked.includes("for the MCP server linear alone") && !serverAsked.includes("account's variables"), serverAsked)
  await type("[data-variable=Authorization]", "Bearer lin_mock_value_5")
  await shoot("server-values-desk", "[data-agent-ask=variables]")
  await evaluate("document.querySelector('[data-agent-ask=variables] [data-ask-send]').click(); true")
  await until("!document.querySelector('[data-agent-ask=variables]')", "the provided card leaving the desk")
  assert.deepEqual(await evaluate("[...globalThis.mockMcpSecrets]"), ["linear/Authorization"], "the value went to the server, by its name")
  assert.ok(!(await written()).includes("Authorization"), "and not to the project's variables")
  assert.ok(!(await evaluate("document.body.innerText")).includes("lin_mock_value_5"), "no value is drawn anywhere")
  console.log("PASS: a server's values ask on the same secure card, and go to that server alone")

  // A server that signs in with OAuth: the same card, one button, which only the person presses; no field, no value.
  await navigate(window, `${base}?mock&app=apex&ask=server-sign-in`)
  await until("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].some((row) => row.innerText.includes('Mobile polish'))", "the rail")
  await evaluate("[...document.querySelectorAll('.thread-jump-scope [data-flip-key]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('[data-agent-ask=variables] [data-sign-in]'))", "the server's sign-in card")
  const signInAsked = await evaluate("document.querySelector('[data-agent-ask=variables]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(signInAsked.includes("Wants you to sign in to the MCP server linear") && signInAsked.includes("Sign in to linear") && signInAsked.includes("opens linear's page in your browser"), signInAsked)
  assert.equal(await evaluate("document.querySelectorAll('[data-agent-ask=variables] input').length"), 0, "no field: the person signs in on the server's own page")
  await shoot("server-sign-in-desk", "[data-agent-ask=variables]")
  await evaluate("document.querySelector('[data-agent-ask=variables] [data-ask-send]').click(); true")
  await until("!document.querySelector('[data-agent-ask=variables]')", "the signed-in card leaving the desk")
  assert.deepEqual(await evaluate("[...globalThis.mockMcpSecrets]"), ["linear/sign-in"], "the person's button started the sign-in")
  console.log("PASS: a server that signs in asks on the same card, with one button the person presses")

  // Two Fins waiting on one server's value are one Inbox row (`secrets:linear`): typed once, then each Fin's ask allowed.
  await navigate(window, `${base}?mock&app=apex&ask=server-cause`)
  await until("Boolean(document.querySelector('[data-rail-top-row=inbox]'))", "the rail")
  await evaluate("document.querySelector('[data-rail-top-row=inbox]').click(); true")
  await until("document.querySelectorAll('[data-inbox-kind=cause]').length === 1", "one row for the two Fins' server value")
  await evaluate("document.querySelector('[data-inbox-kind=cause]').click(); true")
  await until("Boolean(document.querySelector('[data-inbox-kind=cause] [data-variable=Authorization]'))", "the cause's field")
  const serverRow = await evaluate("document.querySelector('[data-inbox-kind=cause]').innerText.replace(/\\s+/g, ' ')")
  assert.ok(serverRow.includes("values for linear") && serverRow.includes("2 Threads wait on it"), serverRow)
  await type("[data-inbox-kind=cause] [data-variable=Authorization]", "Bearer lin_mock_value_6")
  await shoot("server-values-cause", "[data-inbox-kind=cause]")
  const serverBefore = (await evaluate("window.apexScene.responds()")).length
  await evaluate("document.querySelector('[data-inbox-kind=cause] [data-ask-send]').click(); true")
  await until(`window.apexScene.responds().length >= ${serverBefore + 2}`, "both Fins' allows, each through its Apex")
  assert.deepEqual(await evaluate("[...globalThis.mockMcpSecrets]"), ["linear/Authorization"], "the value was written once, for the server")
  console.log("PASS: two Fins waiting on one server's value are one Inbox row, answered once")


  assert.deepEqual(errors.filter((message) => !/Download the React DevTools/.test(message)), [])
  console.log("Agent ask UI: passed")
  app.exit(0)
}
