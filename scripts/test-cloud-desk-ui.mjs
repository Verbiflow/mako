import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A Thread already in the cloud on the desk (`?mock&app=cloud-thread`), against the production components:
 * - its Terminal panel opens a shell on its machine (the shell is made for its conversation), never one of this Mac's
 *   in its place, and says where it runs before one exists;
 * - a machine from before shells there (`&shell=older`) says so, with Bring back to this Mac;
 * - its Pull requests tab reads the folder's board, which the host sends to its machine;
 * - Open in editor and Reveal in Finder say they opened this Mac's copy (`&copy=1`), or offer Bring back to edit;
 * - a machine with no GitHub access for its repository (`&github=cloud-off`) offers Give access and Use your GitHub sign-in;
 *   one whose account Mako knows no GitHub account of (`&github=cloud-unknown`) offers Connect GitHub alone.
 * Each is captured dark and light into `MAKO_UI_SHOTS` (or the printed directory) as `cloud-desk-*.png`. The child runs
 * under a scratch HOME, so nothing of the person's is read or shown.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  // The job's shared dev server where CI started one, its pages compiled already (`ui-vite.mjs`); else its own.
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-desk-elsewhere-ui-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-desk-elsewhere-check", main: fileURLToPath(import.meta.url) }))
  const shots = process.env.MAKO_UI_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  await mkdir(join(root, "home"), { recursive: true })
  const env = { ...process.env, HOME: join(root, "home"), MAKO_UI_TEST_ROOT: root, MAKO_UI_SHOTS: shots, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
    console.log(`Screenshots: ${shots}`)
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
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1440, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Cloud desk UI verification exceeded its 180-second limit")
    app.exit(1)
  }, 180_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await writeFile(join(shots, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const settle = async () => {
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** A crop around the nodes `around` matches, padded. */
  const capture = async (name, around) => {
    await settle()
    const rect = await evaluate(`(() => {
      const nodes = ${JSON.stringify(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    assert.ok(rect, `nothing to capture for ${name}`)
    await writeFile(join(shots, `cloud-desk-${name}.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(`${name}-dark`, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const conversation = "c10d0c10-0001-4000-8000-00000000c10d"
  const folder = "/Users/you/src/shop"
  /** The desk with the cloud Thread open and its Terminal dock shown. */
  const open = async (query) => {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&app=cloud-thread${query}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 264, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the composer")
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(conversation)}); return true })`)
    await until(`document.querySelector('[data-run-place="cloud"]') !== null`, "the cloud Thread's Cloud chip")
    await evaluate(`import('/src/state/stage.ts').then(({ stage }) => { stage.toggleDock("terminal"); return true })`)
    await until(`document.querySelector('[data-terminal-panel]') !== null || document.body.innerText.includes("Its shell isn't on its machine yet")`, "the Terminal dock")
  }

  /** The right rail's Changes, whose pull request surface says what the cloud machine lacks. */
  const openChanges = async () => {
    await until(`Boolean(document.querySelector('[data-side-rail] [data-surface-id=changes]'))`, "the right rail's Changes")
    await evaluate(`document.querySelector('[data-side-rail] [data-surface-id=changes]').click(); true`)
  }

  try {
    // 1. Its shell is its machine's: made for its conversation, shown in its panel.
    await open("")
    await until(`window.mako.terminalList().then(list => list.some(each => each.conversation === ${JSON.stringify(conversation)} && each.cwd === ${JSON.stringify(folder)}))`, "a shell made on the Thread's machine")
    const shells = await evaluate(`window.mako.terminalList()`)
    assert.ok(shells.filter((each) => each.cwd === folder).every((each) => each.conversation === conversation), "nothing of this Mac's is opened at a cloud Thread's folder")
    await until(`document.querySelector('[data-terminal-panel] .xterm') !== null`, "the shell's terminal")
    await both("terminal", ["[data-terminal-panel]"])

    // 2. Its Pull requests tab reads the folder's board, which the host answers on its machine.
    await until(`import('/src/state/project-board.ts').then(({ boardStore }) => Object.hasOwn(boardStore.get().projects, ${JSON.stringify(folder)}))`, "the cloud folder's board")

    // 3. Showing or opening its folder here without a copy offers Bring back to edit, in the notice's words.
    await evaluate(`import('/src/state/desktop.ts').then(({ desktop }) => desktop.revealPath(${JSON.stringify(folder)})).then(() => true)`)
    await until(`[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.innerText.includes('no copy of it to open') && node.innerText.includes('Bring back to edit'))`, "Reveal's Bring back to edit")
    await evaluate(`import('/src/state/desktop.ts').then(({ desktop }) => desktop.openInEditor(${JSON.stringify(`${folder}/src/charges.ts`)})).then(() => true)`)
    await until(`[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.innerText.includes('no copy of it to open') && node.innerText.includes('Bring back to edit'))`, "Bring back to edit")
    await both("open-no-copy", ["[data-sonner-toast]"])

    // 4. A Thread moved from here opens this Mac's copy, and says so.
    await open("&copy=1")
    await evaluate(`import('/src/state/desktop.ts').then(({ desktop }) => desktop.openInEditor(${JSON.stringify(folder)})).then(() => true)`)
    await until(`[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.innerText.includes("Opened this Mac's copy"))`, "the copy opened")
    await both("open-copy", ["[data-sonner-toast]"])
    await evaluate(`import('/src/state/desktop.ts').then(({ desktop }) => desktop.revealPath(${JSON.stringify(folder)})).then(() => true)`)
    await until(`[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.innerText.includes("Showed this Mac's copy"))`, "the copy shown in Finder")

    // 5. A machine from before shells there: said, with Bring back, and no shell of this Mac's in its place.
    await open("&shell=older")
    await until(`document.body.innerText.includes("Its shell isn't on its machine yet")`, "the older machine's words")
    assert.ok(await evaluate(`[...document.querySelectorAll('button')].some(node => node.innerText.trim() === 'Bring back to this Mac')`), "Bring back is offered")
    assert.deepEqual((await evaluate(`window.mako.terminalList()`)).filter((each) => each.cwd === folder), [], "no shell was made in its place")
    assert.equal(await evaluate(`document.querySelector('[data-terminal-panel] .xterm')`), null, "no shell of this Mac's shows in its panel")
    await both("terminal-older", ["[data-terminal-panel]"])
    // 6. A machine whose account has no GitHub access for its repository: the pull request surface names both fixes the
    //    person makes from here, never `gh auth login` on a machine they don't sit at.
    await open("&github=cloud-off")
    await openChanges()
    await until(`document.querySelector('[data-cloud-github-access]')?.innerText.includes('Give access') && document.querySelector('[data-cloud-github-access]').innerText.includes('Use your GitHub sign-in')`, "the cloud GitHub access row with both fixes")
    assert.doesNotMatch(await evaluate(`document.querySelector('[data-cloud-github-access]').innerText`), /gh auth login|Copy login command/, "no gh login on a machine")
    await both("github-access", ["[data-cloud-github-access]"])
    // 7. An account Mako knows no GitHub account of: Connect GitHub alone, its code, and Connected once GitHub says so.
    await open("&github=cloud-unknown")
    await openChanges()
    await until(`document.querySelector('[data-cloud-github-access]')?.dataset.cloudGithubAccess === 'no-github'`, "the row for an unknown GitHub account")
    assert.match(await evaluate(`document.querySelector('[data-cloud-github-access]').innerText`), /Mako doesn't know your GitHub account[\s\S]*Connect GitHub/)
    assert.doesNotMatch(await evaluate(`document.querySelector('[data-cloud-github-access]').innerText`), /Give access|Use your GitHub sign-in/, "the one action that fixes it")
    await both("github-connect", ["[data-cloud-github-access]"])
    await evaluate(`document.querySelector('[data-cloud-github-access] [data-connect-github] button').click(); true`)
    await until(`document.querySelector('[data-connect-github]')?.dataset.connectGithub === 'code'`, "the code to enter")
    await both("github-connect-code", ["[data-cloud-github-access]"])
    await until(`document.querySelector('[data-connect-github]')?.dataset.connectGithub === 'connected'`, "connected once GitHub says so")
    await both("github-connected", ["[data-cloud-github-access]"])
    console.log("Cloud desk UI: ok")
  } finally {
    clearTimeout(watchdog)
    app.exit(process.exitCode ?? 0)
  }
}
