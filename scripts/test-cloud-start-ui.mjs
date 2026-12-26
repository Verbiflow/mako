import "./lib/harness-launch-guard.mjs"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A new Thread's Cloud choice saying what its start starts from and what stays here, against the production components
 * and the mock bridge: "From origin/main · 3 uncommitted files and 2 commits stay here" with Bring them, which the
 * start then carries (and Leave them undoes), saying what never leaves as a cloud checkpoint says it; an unpushed commit
 * that holds a secret offers nothing to bring; a clean folder says only where it starts; a private repository Mako's
 * GitHub App can't read offers Give access before the send, and reads again on coming back; one the person's GitHub
 * account can't read offers Run on this Mac; a folder whose remote isn't on GitHub keeps the choice on this Mac and
 * says why on the cloud's row in the chip's list, which can't be chosen; and a project the cloud has no setup for, or whose last build failed,
 * offers Let an agent set it up, which starts the setup Thread at once, while a snapshot behind its published version
 * is built again; and a harness a cloud machine doesn't run (Cursor) says so beside Cloud with the switch to the nearest
 * that does, and a send on it is refused before anything starts. The chip's place picker lists the account's other
 * devices, a machine that's online choosable and a quiet one or one behind on Mako saying why; one chosen starts the
 * Thread there, and a project with no remote can't start elsewhere. With a machine chosen, the harness and model chip
 * lists that machine's harnesses, models and accounts, read from it, and a start carries the model and account chosen
 * there; a harness not installed there offers Install on it, one not signed in there the nearest that's ready there,
 * and a send on either is held here rather than refused there. Each state is photographed dark and light.
 *
 *   node scripts/test-cloud-start-ui.mjs [--shots <dir>]
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-start-ui-")
  const shotsAt = process.argv.indexOf("--shots")
  const shots = shotsAt > 0 ? resolve(process.argv[shotsAt + 1]) : root
  await mkdir(shots, { recursive: true })
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-start-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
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
  const shots = process.env.MAKO_UI_TEST_SHOTS
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 900)
  const page = window.webContents
  const watchdog = setTimeout(() => {
    console.error("Cloud start UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const settle = async () => {
    await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  const rectOf = (around, pad = 24) =>
    evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = ${pad}
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
  const capture = async (name, around) => {
    await settle()
    const rect = around ? await rectOf(around) : null
    await writeFile(join(shots, `${name}.png`), (rect ? await capturedPage(page, rect) : await capturedPage(page)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const composer = [".composer-input", "[data-run-place]"]
  const both = async (name, around = composer) => {
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("cloud-start-failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const text = async (selector) => (await evaluate(`document.querySelector('${selector}')?.innerText ?? ''`)).replace(/\s+/g, " ").trim()
  const click = (selector) => evaluate(`document.querySelector('${selector}').click(), true`)
  /** The desk on `scene`, a new Thread in the mock's project, and Cloud chosen unless asked not to. */
  const open = async (scene, inCloud = true) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited${scene}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
    await evaluate(`Promise.all([import('/src/state/session.ts'), import('/src/state/screen-origin.ts')]).then(([{ actions }, { claimOpen }]) => actions.newConversationIn(claimOpen(), '/Users/you/mako')).then(() => true)`)
    await until(`Boolean(document.querySelector('[data-run-place]'))`, "the place picker's chip")
    if (!inCloud) return
    await choose("cloud")
    await until(`Boolean(document.querySelector('[data-run-place="cloud"]'))`, "Cloud chosen")
  }
  /** The chip's list opened, as a press opens it. */
  const openPicker = async () => {
    // Pressed again while it hasn't opened: a chip drawn again as the page settles can drop the first press.
    for (let tries = 0; tries < 20 && !(await evaluate(`Boolean(document.querySelector('[data-place-picker] [data-place-option]'))`)); tries += 1) {
      if (!(await evaluate(`Boolean(document.querySelector('[data-place-picker]'))`))) await click("[data-run-place]")
      await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    }
    await until(`Boolean(document.querySelector('[data-place-picker] [data-place-option]'))`, "the places, listed")
  }
  /** A place chosen from the chip's list, by its key: `here`, `cloud` or a device's ID. */
  const choose = async (key) => {
    await openPicker()
    await click(`[data-place-option="${key}"]`)
  }
  /** Each place the list offers: its key, name, line and whether it can be chosen, in order. */
  const listed = () =>
    evaluate(`[...document.querySelectorAll('[data-place-picker] [data-place-option]')].map((row) => [row.dataset.placeOption, row.innerText.replace(/\\s+/g, ' ').trim(), row.getAttribute('aria-disabled') !== 'true', row.getAttribute('aria-checked') === 'true'])`)
  const runPlace = () => evaluate(`import('/src/state/run-place.ts').then(({ runPlaceStore }) => { const { cloud, device, bring } = runPlaceStore.get(); return { cloud, bring, ...(device ? { device } : {}) } })`)

  // 1. Changes stay unless brought: the line says what, Bring them carries them on the next start, Leave them doesn't.
  await open("&cloud-start=changes")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'stays'`, "what stays here")
  assert.equal(await text("[data-cloud-start]"), "From origin/main · 3 uncommitted files and 2 commits stay here Bring them")
  assert.match(await evaluate(`document.querySelector('[data-cloud-start] [title]').title`), /clones acme\/mako at origin\/main\. This folder's 3 uncommitted files and 2 commits stay here/)
  await both("cloud-start-01-stays")
  await click('[data-cloud-start-act="bring"]')
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'brings'`, "brought")
  assert.equal(await text("[data-cloud-start]"), "From origin/main, bringing 3 uncommitted files and 2 commits Leave them")
  assert.deepEqual(await runPlace(), { cloud: true, bring: true }, "the next start brings them")
  assert.match(await evaluate(`document.querySelector('[data-cloud-start] [title]').title`), /This folder keeps its own\. Ignored files, secrets, dependency and build folders, and files over 8 MB stay here\.$/, "what never leaves, in a cloud checkpoint's words")
  await both("cloud-start-02-brings")
  await click('[data-cloud-start-act="leave"]')
  assert.deepEqual(await runPlace(), { cloud: true, bring: false })
  await choose("here")
  await until(`!document.querySelector('[data-cloud-start]')`, "nothing said for a start on this Mac")

  // 1b. An unpushed commit holding a secret keeps every change here, as it keeps a cloud checkpoint: nothing to bring,
  // and a Bring asked before it came is dropped.
  await open("&cloud-start=held")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'held'`, "held by a secret")
  assert.equal(await text("[data-cloud-start]"), "From origin/main · 3 uncommitted files and 2 commits stay here Can't bring them")
  assert.match(await evaluate(`document.querySelector('[data-cloud-start-held]').title`), /an unpushed commit holds \.env\.production, and a commit goes whole or not at all\. Remove it from the commit to bring them\.$/)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-cloud-start-act]'))`), false, "no Bring them")
  await evaluate(`import('/src/state/run-place.ts').then(({ runPlaceStore }) => runPlaceStore.set({ bring: true })).then(() => true)`)
  await until(`import('/src/state/run-place.ts').then(({ runPlaceStore }) => runPlaceStore.get().bring === false)`, "a Bring dropped")
  await both("cloud-start-01b-held")

  // 2. A clean folder says only where it starts.
  await open("&cloud-start=clean")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'clean'`, "a clean folder")
  assert.equal(await text("[data-cloud-start]"), "From origin/main")
  await both("cloud-start-03-clean")

  // 3. A private repository the App can't read: Give access before the send, read again on coming back.
  await open("&cloud-start=private")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'no-access'`, "a private repository")
  assert.equal(await text("[data-cloud-start]"), "acme/mako is private, and Mako's GitHub App can't read it yet Give access")
  await both("cloud-start-04-private")
  await evaluate(`(() => { window.__opened = []; window.mako.openUrl = async (url) => void window.__opened.push(url); return true })()`)
  await click('[data-cloud-start-act="give-access"]')
  assert.deepEqual(await evaluate("window.__opened"), ["https://github.com/apps/mako/installations/new"])
  await evaluate(`window.__mockGitHubAccessGiven = true, window.dispatchEvent(new Event("focus")), true`)
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'stays'`, "read again on coming back, the line as for any other")

  // 4. One the person's GitHub account can't read: Run on this Mac.
  await open("&cloud-start=denied")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'no-access'`, "denied")
  assert.equal(await text("[data-cloud-start]"), "Your GitHub account can't read acme/mako, so a cloud machine can't clone it Run on this Mac")
  await both("cloud-start-05-denied")
  await click('[data-cloud-start-act="run-here"]')
  await until(`Boolean(document.querySelector('[data-run-place="local"]'))`, "back on this Mac")

  // 4b. An account Mako knows no GitHub account of: Connect GitHub, a code to enter on GitHub's page, and once GitHub
  // says it's approved, the line reads again as for any other.
  await open("&cloud-start=unknown")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'no-access'`, "no GitHub account known")
  assert.equal(await text("[data-cloud-start]"), "Mako doesn't know your GitHub account, so a cloud machine can't read acme/mako Connect GitHub")
  await both("cloud-start-05b-connect-github")
  await click('[data-cloud-start-act="connect-github"] button')
  await until(`document.querySelector('[data-connect-github]')?.dataset.connectGithub === 'code'`, "the code to enter")
  assert.match(await text("[data-connect-github]"), /^Enter WDJB-MJHT Copy and open github\.com\/login\/device/)
  await both("cloud-start-05c-connect-code")
  await evaluate(`(() => { window.__opened = []; window.mako.openUrl = async (url) => void window.__opened.push(url); return true })()`)
  await click('[data-connect-github] button')
  assert.deepEqual(await evaluate("window.__opened"), ["https://github.com/login/device"], "GitHub's own page, opened")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'stays'`, "linked, the line as for any other")

  // 5. A remote not on GitHub: the cloud is listed, its line says why, and choosing it changes nothing.
  await open("&cloud-start=away", false)
  await openPicker()
  const cloudRow = `document.querySelector('[data-place-option="cloud"]')`
  await until(`${cloudRow}?.getAttribute('aria-disabled') === 'true'`, "the cloud, listed but not choosable")
  assert.equal(await text('[data-place-option="cloud"]'), "Cloud This project's remote is on gitlab.com, not GitHub, so a cloud machine can't clone it yet.")
  await both("cloud-start-06-away", [...composer, "[data-place-picker]"])
  await click('[data-place-option="cloud"]')
  await frames()
  assert.equal(await evaluate(`document.querySelector('[data-run-place]').dataset.runPlace`), "local", "pressing it changes nothing")
  assert.equal((await runPlace()).cloud, false)

  // 6. A project the cloud has no setup for: one press starts the setup Thread; the line says it's setting up.
  await open("&cloud-start=clean&setup=none")
  await until(`Boolean(document.querySelector('[data-cloud-setup="none"]'))`, "no setup yet")
  assert.equal(await text("[data-cloud-start]"), "From origin/main No cloud setup yet · Let an agent set it up")
  await both("cloud-start-07-no-setup")
  await click('[data-cloud-setup="none"]')
  // The setup Thread starts at once, in front, on this Mac in a worktree of its own.
  await until(`[...document.querySelectorAll('[data-thread-row], [data-tab-title], h1, h2, span')].some((node) => node.textContent?.trim() === 'Set up mako')`, "the setup Thread, opened")
  await capture("cloud-start-08-setup-thread")
  // Back on the new cloud Thread, the line says the project is being set up, with nothing more to press.
  await evaluate(`Promise.all([import('/src/state/session.ts'), import('/src/state/screen-origin.ts')]).then(([{ actions }, { claimOpen }]) => actions.newConversationIn(claimOpen(), '/Users/you/mako')).then(() => true)`)
  await until(`Boolean(document.querySelector('[data-cloud-setup="started"]'))`, "setting up, said on the line")
  assert.equal(await text("[data-cloud-start]"), "From origin/main · Setting up")
  await both("cloud-start-09-setting-up")

  await open("&cloud-start=changes&setup=failed")
  await until(`Boolean(document.querySelector('[data-cloud-setup="failed"]'))`, "a failed build")
  assert.match(await evaluate(`document.querySelector('[data-cloud-setup="failed"]').title`), /Its cloud setup failed: setup 2 exited with 1/)
  await both("cloud-start-10-setup-failed")

  await open("&cloud-start=clean&setup=behind")
  await until(`Boolean(document.querySelector('[data-cloud-setup="behind"]'))`, "a snapshot behind")
  assert.equal(await text('[data-cloud-setup="behind"]'), "Build setup v5")
  await both("cloud-start-11-setup-behind")

  // 7. A harness a cloud machine doesn't run (its declaration, `HarnessDescriptor.cloud`): Cloud says so in one quiet
  // line, its reason on hover and on the chip, with the switch to the nearest harness that runs there; the switch
  // takes, and the line is the clone's again. A send that came anyway is refused with the same switch, never started.
  await open("&cloud-start=clean")
  const setHarness = (harness) => evaluate(`import('/src/state/thread-tuning.ts').then(({ setComposerHarness }) => setComposerHarness(${JSON.stringify(harness)})).then(() => true)`)
  await setHarness("cursor")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'harness'`, "Cursor's line")
  assert.equal(await text("[data-cloud-start]"), "Cursor can't run in the cloud yet Use Claude Code")
  assert.match(await evaluate(`document.querySelector('[data-cloud-start] [title]').title`), /^Mako hasn't proven it on a cloud machine: /, "its reason on hover")
  assert.match(await evaluate(`document.querySelector('[data-run-place]').title`), /^Cursor can't run in the cloud yet: Mako hasn't proven it/, "and on the chip")
  await both("cloud-start-12-harness")
  await click('[data-cloud-start-act="use"]')
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'clean'`, "switched: the clone's line again")
  assert.equal(await evaluate(`import('/src/state/thread-store.ts').then(({ threadsStore }) => threadsStore.get().composerHarness)`), "claude")
  await setHarness("cursor")
  await until(`document.querySelector('[data-cloud-start]')?.dataset.cloudStart === 'harness'`, "Cursor's line again")
  const sent = await evaluate(`Promise.all([import('/src/state/new-thread-start.ts'), import('/src/state/screen-origin.ts')]).then(([{ startNewThread }, { personNow }]) => startNewThread(personNow(), 'cursor', '/Users/you/mako', 'look into the flaky login test', []))`)
  assert.equal(sent, false, "a cloud send on Cursor is refused before anything starts")
  assert.deepEqual(await runPlace(), { cloud: true, bring: false }, "and Cloud stays chosen, the message kept")
  await setHarness("claude")

  // 8. The account's other devices: this Mac first, then those that can take a Thread, then those that can't, each
  // saying why, then the cloud. A machine chosen starts the Thread there, in its checkout of the folder's remote, and
  // the chip names it.
  await open("&mac-asleep", false)
  await openPicker()
  await until(`document.querySelectorAll('[data-place-picker] [data-place-option]').length >= 6`, "every device that runs Threads")
  const places = await listed()
  assert.deepEqual(places.map(([key, , can]) => [key === "here" || key === "cloud" ? key : places.find((row) => row[0] === key)[1].split(" ")[0], can]), [["here", true], ["build-box", true], ["gpu-rig", false], ["nas", false], ["Studio", false], ["cloud", true]], "the online machine first, the rest after, never a terminal")
  const line = (name) => places.find(([, said]) => said.startsWith(`${name} `))?.[1]
  assert.equal(line("build-box"), "build-box Online")
  // Each says why it can't, and what brings it back: an action from here where there is one, else what to do on it.
  assert.match(line("gpu-rig"), /^gpu-rig Off since .+ Wake gpu-rig or check its network; Mako reconnects by itself\.$/, "quiet without a word: off")
  assert.match(line("Studio"), /^Studio Asleep since .+ Wake Studio: press a key or open its lid\. Mako reconnects by itself\.$/, "asleep, as its link said going")
  assert.equal(line("nas"), "nas Needs Mako's update")
  const actions = () => evaluate(`Object.fromEntries([...document.querySelectorAll('[data-place-picker] [data-place-action]')].map((node) => [node.dataset.placeAction, node.innerText.trim()]))`)
  const nasKey = places.find(([, said]) => said.startsWith("nas "))[0]
  await until(`document.querySelector('[data-place-action="${nasKey}"]')?.innerText.trim() === 'Update nas'`, "Update nas: this Mac set it up over SSH")
  assert.deepEqual(Object.values(await actions()), ["Update nas"], "the one action here; Wake waits for something that wakes")
  assert.equal(places[0][3], true, "this Mac, checked")
  await both("cloud-start-13-places", [...composer, "[data-place-picker]"])
  // Update nas: set up again over SSH from this build, its steps on its row, then it's on this build's Mako and Online.
  await click(`[data-place-action="${nasKey}"]`)
  await until(`/^nas (Reaching|Sending|Installing|Starting)/.test(document.querySelector('[data-place-option="${nasKey}"]')?.innerText.replace(/\\s+/g, ' ') ?? '')`, "nas's setup on its row")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-place-action="${nasKey}"]'))`), false, "no second press while it goes")
  await both("cloud-start-13b-updating", [...composer, "[data-place-picker]"])
  await until(`document.querySelector('[data-place-option="${nasKey}"]')?.innerText.replace(/\\s+/g, ' ').trim() === 'nas Online'`, "nas updated, online")
  // Studio and this Mac on one wired network (`&wake`): Studio's row offers Wake in place of the words, the shared Wake
  // (`@/lib/wake-device`) its quiet line has, says "Waking Studio…" while it's sent, and the row is Online once it answers.
  await open("&mac-asleep&wake", false)
  await openPicker()
  const woken = (await listed()).find(([, said]) => said.startsWith("Studio "))[0]
  await until(`document.querySelector('[data-place-action="${woken}"]')?.innerText.trim() === 'Wake Studio'`, "Wake Studio, sent from this Mac")
  await click(`[data-place-action="${woken}"]`)
  await until(`document.querySelector('[data-place-action="${woken}"]')?.innerText.trim() === 'Waking Studio…'`, "Waking Studio… on its row")
  await until(`!document.querySelector('[data-place-action="${woken}"]') && !/Asleep/.test(document.querySelector('[data-place-option="${woken}"]')?.innerText ?? '')`, "Studio back on its row")
  // A Mac that's on and behind on Mako: asked over the account, it installs once its turns end, then takes Threads.
  await open("&stale-mac", false)
  await openPicker()
  await until(`[...document.querySelectorAll('[data-place-picker] [data-place-action]')].some((node) => node.innerText.trim() === 'Update Studio')`, "Update Studio")
  const stale = (await listed()).find(([, said]) => said.startsWith("Studio "))
  assert.deepEqual([stale[1], stale[2]], ["Studio Needs Mako's update", false])
  await click(`[data-place-action="${stale[0]}"]`)
  await until(`/^Studio Updating… it installs once Studio's turns end/.test(document.querySelector('[data-place-option="${stale[0]}"]')?.innerText.replace(/\\s+/g, ' ') ?? '')`, "Studio updating")
  await both("cloud-start-13c-mac-updating", [...composer, "[data-place-picker]"])
  await until(`document.querySelector('[data-place-option="${stale[0]}"]')?.innerText.replace(/\\s+/g, ' ').trim() === 'Studio Online'`, "Studio updated, online")
  const quiet = places.find(([, said]) => said.startsWith("gpu-rig "))[0]
  await click(`[data-place-option="${quiet}"]`)
  await frames()
  assert.equal((await runPlace()).device, undefined, "a quiet machine isn't chosen")
  const box = places[1][0]
  await click(`[data-place-option="${box}"]`)
  await until(`document.querySelector('[data-run-place]')?.dataset.runPlace === 'device'`, "the machine chosen")
  assert.deepEqual(await runPlace(), { cloud: false, bring: false, device: box })
  assert.equal(await text("[data-run-place]"), "build-box")
  assert.equal(await evaluate(`document.querySelector('[data-run-place]').title`), "Runs on build-box, in its checkout of this project")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-cloud-start]'))`), false, "no cloud line for a machine")
  await both("cloud-start-14-on-machine")
  await evaluate(`(window.__mockDeviceStarts.length = 0, true)`)
  const onBox = await evaluate(`Promise.all([import('/src/state/new-thread-start.ts'), import('/src/state/screen-origin.ts')]).then(([{ startNewThread }, { personNow }]) => startNewThread(personNow(), 'claude', '/Users/you/mako', 'rebuild the search index', []))`)
  assert.equal(onBox, true, "started")
  await until(`window.__mockDeviceStarts.length === 1`, "the start sent to the machine")
  const [start] = await evaluate("window.__mockDeviceStarts")
  assert.equal(start.device, box)
  assert.equal(start.cwd, "/Users/you/mako", "this Mac's folder: its host finds the machine's checkout from the folder's remote")

  // 8b. With build-box chosen, the harness and model chip lists build-box's harnesses, models and accounts, read from
  // it: Claude Code with its models and two accounts there, Codex installed and not signed in, Cursor to install there.
  // A harness that can't start there says so beside the place with the one fix (Install on build-box, or Use the
  // nearest that's ready there), and a send on it is held here, never refused by build-box.
  /** A press as a pointer makes one: a menu's trigger opens on its pointerdown, a submenu's on the pointer over it, an item on its click. */
  const press = async (selector) => {
    await frames()
    await evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)})
      const at = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", pointerId: 1, isPrimary: true }
      node.dispatchEvent(new PointerEvent("pointermove", at))
      node.dispatchEvent(new PointerEvent("pointerdown", at))
      node.dispatchEvent(new PointerEvent("pointerup", at))
      node.click()
      return true
    })()`)
    await frames()
  }
  const pickOpus = async () => {
    await press('[data-device-harness="claude"]')
    await until(`Boolean(document.querySelector('[data-device-model="opus"]'))`, "Claude Code's models on build-box")
    await press('[data-device-model="opus"]')
    await until(`document.querySelector('[data-device-model-picker]')?.getAttribute('aria-label') === 'Model on build-box: Opus 4.6'`, "Opus chosen there")
    await until(`!document.querySelector('[role="menu"]')`, "the menu closed by the choice")
  }
  const deviceLine = () => evaluate(`document.querySelector('[data-device-start]')?.dataset.deviceHarnessBlock ?? null`)
  await open("", false)
  await setHarness("claude")
  await choose(box)
  await until(`Boolean(document.querySelector('[data-device-model-picker]'))`, "the chip, build-box's")
  assert.equal(await evaluate(`document.querySelector('[data-device-model-picker]').getAttribute('aria-label')`), "Model on build-box: Sonnet 4.6", "build-box's default model, not this Mac's")
  assert.equal(await deviceLine(), null, "nothing to say while Claude Code can start there")
  await press("[data-device-model-picker]")
  await until(`document.querySelectorAll('[data-device-harness]').length === 4`, "build-box's four harnesses")
  const rows = await evaluate(`[...document.querySelectorAll('[data-device-harness]')].map((row) => [row.dataset.deviceHarness, row.dataset.deviceHarnessState, row.innerText.replace(/\\s+/g, ' ').trim()])`)
  assert.deepEqual(rows.map(([harness, state]) => [harness, state]).sort(), [["claude", "ready"], ["codex", "signed-out"], ["cursor", "missing"], ["grok", "signed-out"]])
  assert.match(rows.find(([harness]) => harness === "cursor")[2], /Install on build-box$/)
  assert.match(rows.find(([harness]) => harness === "codex")[2], /Sign in on build-box/, "signed in there from here")
  assert.match(rows.find(([harness]) => harness === "grok")[2], /Not signed in there$/, "a harness build-box can't sign in from elsewhere")
  await both("cloud-start-16-machine-harnesses", [...composer, '[role="menu"]'])
  // Opus there, on the work account there: what the start carries, nothing of this Mac's.
  await pickOpus()
  await press("[data-device-model-picker]")
  await press('[data-device-accounts="claude"]')
  await until(`Boolean(document.querySelector('[data-device-account="work"]'))`, "build-box's Claude Code accounts")
  await both("cloud-start-17-machine-accounts", [...composer, '[role="menu"]'])
  await press('[data-device-account="work"]')
  await until(`document.querySelector('[data-device-model-picker] [data-picker-account]')?.dataset.pickerAccount === 'work'`, "the work account there, on the chip")
  await evaluate(`(() => {
    window.__mockDeviceStarts.length = 0
    const read = window.mako.deviceHarnesses
    window.mako.deviceHarnesses = async (...args) => {
      if (window.stale === "offline") throw new Error("Offline")
      const catalog = await read(...args)
      const harness = catalog.harnesses.find(each => each.harness === "claude")
      if (window.stale === "model") harness.models = harness.models.filter(each => each.id !== "opus")
      if (window.stale === "account") harness.accounts = harness.accounts.filter(each => each.name !== "work")
      if (window.stale === "signed-out") harness.accounts.find(each => each.name === "work").signedOut = true
      return catalog
    }
    return true
  })()`)
  await evaluate("document.querySelector('.composer-input').focus()")
  await page.insertText("profile the importer")
  const send = (missing) => evaluate(`Promise.all([import('/src/state/new-thread-start.ts'), import('/src/state/screen-origin.ts')]).then(([{ startNewThread }, { personNow }]) => {
    window.stale = ${JSON.stringify(missing)}
    return startNewThread(personNow(), 'claude', '/Users/you/mako', 'profile the importer', [])
  })`)
  for (const missing of ["model", "account", "signed-out", "offline"]) {
    assert.equal(await send(missing), false, `a stale ${missing} choice holds the send`)
    assert.equal(await evaluate("window.__mockDeviceStarts.length"), 0)
    assert.equal(await evaluate("document.querySelector('.composer-input').value"), "profile the importer")
    if (missing === "offline") continue
    await until(`Boolean(document.querySelector('[data-device-start-act="defaults"]'))`, "a choice before switching to the device defaults")
    if (missing === "account") await both("device-choice-unavailable", [...composer, "[data-device-start]"])
  }
  await evaluate("window.stale = 'ready'")
  await click('[data-device-start-act="defaults"]')
  await until(`!document.querySelector('[data-device-start]')`, "only the missing account reset")
  assert.equal(await evaluate("window.__mockDeviceStarts.length"), 0, "the reset does not resend")
  await press("[data-device-model-picker]")
  await press('[data-device-accounts="claude"]')
  await press('[data-device-account="work"]')
  assert.equal(await send("ready"), true, "the original choices still stand when both return")
  await until(`window.__mockDeviceStarts.length === 1`, "the start sent to build-box")
  const [loaded] = await evaluate("window.__mockDeviceStarts")
  assert.deepEqual([loaded.harness, loaded.tuning, loaded.account], ["claude", { model: "opus" }, "work"], "build-box's model and account")

  // Codex, installed there and not signed in: the line offers Sign in on build-box; a send is held here meanwhile.
  await open("", false)
  await choose(box)
  await setHarness("codex")
  await until(`document.querySelector('[data-device-start]')?.dataset.deviceHarnessBlock === 'sign-in'`, "Codex's line")
  assert.equal(await text("[data-device-start]"), "Codex isn't signed in on build-box Sign in on build-box")
  await both("cloud-start-18-machine-signed-out", [...composer, "[data-device-start]"])
  await evaluate(`(window.__mockDeviceStarts.length = 0, true)`)
  assert.equal(await evaluate(`Promise.all([import('/src/state/new-thread-start.ts'), import('/src/state/screen-origin.ts')]).then(([{ startNewThread }, { personNow }]) => startNewThread(personNow(), 'codex', '/Users/you/mako', 'look into the flaky login test', []))`), false, "held here")
  assert.equal(await evaluate("window.__mockDeviceStarts.length"), 0, "build-box was never asked")
  // Its sign-in runs on build-box, its page opens here, and the code it shows goes back to build-box.
  await click('[data-device-start-act="sign-in"]')
  await until(`document.querySelector('[data-device-sign-in]')?.dataset.deviceSignIn === 'waiting'`, "the sign-in's card over the line")
  assert.match(await text("[data-device-sign-in]"), /^Sign in to Codex for build-box Its page opened in your browser\..*Open sign-in page Copy link Cancel Then paste the code the page shows Continue$/)
  await both("cloud-start-18b-machine-sign-in", [...composer, "[data-device-sign-in]"])
  await evaluate(`(() => {
    const field = document.querySelector('[data-device-sign-in-paste]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'ABCD-1234')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await frames()
  await click('[data-device-sign-in-act="send"]')
  await until(`!document.querySelector('[data-device-sign-in]') && !document.querySelector('[data-device-start]')`, "signed in there, nothing to say")
  assert.equal(await evaluate(`import('/src/state/device-harnesses.ts').then(({ deviceHarnessesStore }) => Object.values(deviceHarnessesStore.get().byDevice)[0].harnesses.find((each) => each.harness === 'codex').ready)`), true, "build-box read again: Codex ready there")

  // Grok, installed there and not signed in, which build-box doesn't sign in from elsewhere: the nearest that's ready.
  await setHarness("grok")
  await until(`document.querySelector('[data-device-start]')?.dataset.deviceHarnessBlock === 'switch'`, "Grok's line")
  assert.equal(await text("[data-device-start]"), "Grok isn't signed in on build-box Use Claude Code")
  await click('[data-device-start-act="switch"]')
  await until(`!document.querySelector('[data-device-start]')`, "switched to Claude Code, nothing to say")
  assert.equal(await evaluate(`import('/src/state/threads.ts').then(({ threadsStore }) => threadsStore.get().composerHarness)`), "claude")

  // Cursor, not on build-box: Install on build-box installs it there, and the line goes once build-box lists it.
  await setHarness("cursor")
  await until(`document.querySelector('[data-device-start]')?.dataset.deviceHarnessBlock === 'install'`, "Cursor's line")
  assert.equal(await text("[data-device-start]"), "Cursor isn't installed on build-box Install on build-box")
  await both("cloud-start-19-machine-install", [...composer, "[data-device-start]"])
  await click('[data-device-start-act="install"]')
  await until(`!document.querySelector('[data-device-start]')`, "installed there, nothing to say")

  // 9. A project with no remote can't start elsewhere: each device's row says exactly why, never that it's away, and
  // the choice comes back here.
  await open("&remote=none", false)
  await choose(box)
  await until(`document.querySelector('[data-place-option="${box}"]')?.getAttribute('aria-disabled') === 'true'`, "no remote to clone")
  assert.equal(await text(`[data-place-option="${box}"]`), "build-box build-box doesn't have this project yet, and its repository has no remote build-box can clone.")
  await both("cloud-start-15-no-remote", [...composer, "[data-place-picker]"])

  // 9b. A project folder of three repositories, one with no remote: the row names it, and can't be chosen.
  await open("&remote=project-partial", false)
  await openPicker()
  await until(`document.querySelector('[data-place-option="${box}"]')?.getAttribute('aria-disabled') === 'true'`, "docs has no remote")
  assert.equal(await text(`[data-place-option="${box}"]`), "build-box build-box doesn't have this project yet, and docs has no remote build-box can clone.")
  await both("cloud-start-15b-project-unclonable", [...composer, "[data-place-picker]"])

  // 9c. Every repository has a remote: build-box offers to set the project up, finding its own folder of it or
  // cloning all three; the cloud, which clones one repository, says so precisely.
  await open("&remote=project", false)
  await openPicker()
  await until(`document.querySelector('[data-place-option="${box}"]')?.innerText.includes('clones its 3 repositories')`, "the set-up offer")
  assert.equal(await text(`[data-place-option="${box}"]`), "build-box Uses its folder of this project, or clones its 3 repositories there")
  assert.equal(await evaluate(`document.querySelector('[data-place-option="${box}"]').getAttribute('aria-disabled')`), null)
  assert.equal(await text(`[data-place-option="cloud"]`), "Cloud A cloud start clones one repository, and this project folder holds 3: docs, mako and api. Start it in one of them to run it in the cloud.")
  await both("cloud-start-15c-project-set-up", [...composer, "[data-place-picker]"])
  await click(`[data-place-option="${box}"]`)
  await until(`document.querySelector('[data-run-place]')?.title === 'Runs on build-box, in its folder of this project, cloned there if it has none'`, "build-box chosen")

  // 9d. build-box lists a Thread in its own folder of the same project, under another name: the row offers that
  // folder, and the start goes there, as a listed project's does.
  await open("&remote=same", false)
  await openPicker()
  await until(`document.querySelector('[data-place-option="${box}"]')?.innerText.includes('/home/example/monorepo')`, "build-box's own folder of the project")
  assert.equal(await text(`[data-place-option="${box}"]`), "build-box /home/example/monorepo")
  await both("cloud-start-15d-same-project", [...composer, "[data-place-picker]"])
  await click(`[data-place-option="${box}"]`)
  await until(`document.querySelector('[data-run-place]')?.title === 'Runs on build-box in /home/example/monorepo'`, "its folder there, on the chip")
  await setHarness("claude")
  await evaluate(`(window.__mockDeviceStarts.length = 0, true)`)
  assert.equal(await evaluate(`Promise.all([import('/src/state/new-thread-start.ts'), import('/src/state/screen-origin.ts')]).then(([{ startNewThread }, { personNow }]) => startNewThread(personNow(), 'claude', '/Users/you/mako', 'tidy the release notes', []))`), true)
  await until(`window.__mockDeviceStarts.length === 1`, "the start sent to build-box")
  assert.equal(await evaluate("window.__mockDeviceStarts[0].cwd"), "/home/example/monorepo", "in its own folder of the project, not a clone")

  // The host tab for a listed project is only a placeholder. The composer owns the model and destination.
  await open("&app=synced-project", false)
  const welcome = "[data-empty-transcript]"
  await until(`document.querySelector('[data-empty-transcript]')?.innerText.includes('Claude Opus 5')`, "an ordinary local session retains its own model")
  await evaluate(`Promise.all([import('/src/state/session.ts'), import('/src/state/screen-origin.ts')]).then(([{ actions }, { claimOpen }]) => actions.newConversationIn(claimOpen(), '/unlisted/example', 'remote'))`)
  await until(`document.querySelector('[data-project-chip]')?.textContent === "example"`, "a draft with no owner selected")
  assert.doesNotMatch(await text(welcome), /Claude Opus 5/)
  const newStore = async () => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', newThreadsInWorktree: false}))`)
    await until(`Boolean(document.querySelector('[aria-label="New thread in store"]'))`, "the listed project")
    await click('[aria-label="New thread in store"]')
    await until(`document.querySelector('[data-run-place]')?.innerText.includes("Choose device")`, "a remote project awaits a destination")
    await choose(box)
    await until(`!document.querySelector('[data-place-picker]')`, "the destination picker finished closing")
    await setHarness("claude")
    await until(`document.querySelector('[data-device-model-picker]')?.ariaLabel === 'Model on build-box: Sonnet 4.6'`, "the device default")
    assert.equal(await text(welcome), "What are we working on? store")
  }
  const enterDraft = async (value) => {
    await evaluate("document.querySelector('.composer-input').focus()")
    await page.insertText(value)
    await until(`document.querySelector('.composer-input').value === ${JSON.stringify(value)}`)
  }
  const enter = async () => {
    await evaluate("document.querySelector('.composer-input').focus()")
    page.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
    page.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
  }
  const submit = async (tuning) => {
    await enter()
    await until("window.__mockDeviceStarts.length === 1", "a single start on the chosen device")
    assert.deepEqual(await evaluate("window.__mockDeviceStarts"), [
      { device: box, harness: "claude", cwd: "/home/example/store", worktree: false, cloud: false, tuning },
    ])
  }
  await newStore()
  await enterDraft("Check the device default")
  await capture("project-default")
  await submit({})

  await open("&app=synced-project", false)
  await newStore()
  await evaluate(`(() => {
    const { liveStart, projectHere } = window.mako
    window.starts = []
    window.previews = []
    window.mako.projectHere = (request, approved) => {
      window.previews.push(request)
      if (window.previews.length === 1) throw new Error("AdmissionRefusedError: This conversation is no longer shared by this device.")
      return projectHere(request, approved)
    }
    window.mako.liveStart = (harness, cwd, input) => {
      window.starts.push({ cwd, away: Boolean(input.device || input.cloud || input.listedProject) })
      return liveStart(harness, cwd, input)
    }
  })()`)
  await enterDraft("Keep this on the device")
  await openPicker()
  const checkout = label => evaluate(`[...document.querySelectorAll('[data-place-picker] button')].find(button => button.innerText === '${label}').click(), true`)
  await checkout("Start here…")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes("shared on build-box")`)
  assert.doesNotMatch(await text("[data-place-picker]"), /GitHub|AdmissionRefused|Open here|Review trusted devices/)
  assert.equal(await evaluate("window.previews.length"), 1)
  await capture("project-sharing")
  await checkout("Start here…")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes('Open here')`)
  assert.match(await text("[data-place-picker]"), /clone the default branch/)
  await capture("project-review")
  await checkout("Open here")
  await until(`document.querySelector('[data-run-place="local"]') && document.querySelector('.composer-input').value === ""`, "a separate local composer")
  assert.equal(await evaluate("window.__mockDeviceStarts.length"), 0)
  const previews = await evaluate("window.previews")
  assert.deepEqual(previews, Array(3).fill(previews[0]), "no quiet fallback to a different source")
  assert.equal(await evaluate("import('/src/state/session.ts').then(({ store }) => store.get().meta.cwd)"), "/Users/someone/store")
  assert.ok(await evaluate(`Boolean(document.querySelector('[data-tip="Keep this on the device"]'))`), "the remote draft stays in Drafts")
  assert.doesNotMatch(await text(welcome), /Claude Opus 5/, "the new local project draft uses its own composer")
  await capture("project-start-here")
  assert.deepEqual(await evaluate("window.starts"), [], "approval opens a composer without starting the Thread")
  await enterDraft("Work here")
  await enter()
  await until("window.starts.length === 1", "a local start in the verified checkout")
  assert.deepEqual(await evaluate("window.starts"), [{ cwd: "/Users/someone/store", away: false }])
  await open("&app=synced-project", false)
  await until(`Boolean(document.querySelector('[data-tip="Keep this on the device"]'))`, "the original draft after reload")
  await click('[data-tip="Keep this on the device"]')
  await until(`document.querySelector('.composer-input').value === 'Keep this on the device' && document.querySelector('[data-device-model-picker]')?.ariaLabel === 'Model on build-box: Sonnet 4.6'`, "the reopened draft on its device")
  await press("[data-device-model-picker]")
  await pickOpus()
  assert.equal(await text(welcome), "What are we working on? store")
  await capture("project-reopened")
  await submit({ model: "opus" })

  await open("&app=synced-project", false)
  await newStore()
  const { PROJECT_GITHUB_VERIFICATION_REQUIRED, PROJECT_SIGNER_UNLISTED } = await import("@mako/host/contracts/synced-project")
  await evaluate(`(() => {
    const { projectHere, deviceTrust } = window.mako
    const failures = ${JSON.stringify([PROJECT_SIGNER_UNLISTED, PROJECT_GITHUB_VERIFICATION_REQUIRED])}
    window.mako.projectHere = (request, approved) => {
      if (approved) throw new Error("Error invoking remote method 'mako:project-here': Error: " + failures.shift())
      return projectHere(request)
    }
    window.mako.deviceTrust = async () => {
      const view = await deviceTrust()
      return { ...view, key: { ...view.key, listed: false }, asks: [], pairings: [] }
    }
    window.trustActions = 0
    window.mako.deviceTrustAct = () => { window.trustActions++ }
  })()`)
  await openPicker()
  await checkout("Start here…")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes('Open here')`)
  await checkout("Open here")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes('Review trusted devices')`)
  assert.doesNotMatch(await text("[data-place-picker]"), /sign in to Mako/)
  await checkout("Start here…")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes('Open here')`)
  await checkout("Open here")
  await until(`document.querySelector('[data-place-picker]')?.innerText.includes('sign in to Mako with GitHub')`)
  await capture("project-verification", ["[data-place-picker]"])
  await checkout("Review trusted devices")
  const verification = '[data-setting-row="trusted-devices"][data-device-key="unlisted"]'
  await until(`(() => {
    const rect = document.querySelector('${verification}')?.getBoundingClientRect()
    return rect && rect.top > 0 && rect.bottom < innerHeight
  })()`, "the device verification row in view")
  await capture("project-trusted-devices", [verification])
  assert.equal(await evaluate("window.trustActions"), 0, "opening Settings never pairs or grants access")
  assert.equal(await evaluate("window.__mockDeviceStarts.length"), 0)

  clearTimeout(watchdog)
  console.log(`Cloud start UI passed. Screenshots: ${shots}`)
  app.exit(0)
}
