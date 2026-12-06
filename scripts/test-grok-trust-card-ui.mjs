import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

/**
 * Grok's folder-trust card as a cloud Thread asks it (`grokTrustAsk(…, "cloud")`), against the production transcript
 * and composer on the live workflow fixture: before Grok's session opens on a cloud machine in a project the person
 * never trusted, the card names the project, says its settings run on the cloud machine and what each answer means for
 * the next cloud Thread, and offers "Trust project" and "Start without them". Each answer reaches the bridge as the
 * host's `LiveApprovals.respond` takes it, and the card goes. Screenshots, dark and light, go to
 * MAKO_GROK_TRUST_UI_EVIDENCE when it is set.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-grok-trust-ui-")
  const server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-grok-trust-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolveExit(code ?? 1))
    })
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const evidence = process.env.MAKO_GROK_TRUST_UI_EVIDENCE
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1000, height: 760, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Grok trust card UI verification exceeded its 120-second limit")
    app.exit(1)
  }, 120_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const until = async (code, label = code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) throw new Error(`UI condition timed out: ${label}`)
      await new Promise((resolveWait) => setTimeout(resolveWait, 20))
    }
  }
  const click = async (selector) => {
    const point = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const capture = async (name) => {
    if (!evidence) return
    await evaluate(`Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))).then(() => true)`)
    await frames()
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${JSON.stringify(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  if (evidence) await mkdir(evidence, { recursive: true })

  try {
    window.showInactive()
    await navigate(page, `${process.env.MAKO_UI_TEST_URL}scripts/live-workflow.html`)
    await until("Boolean(document.querySelector('.composer-input'))")
    await evaluate(`(() => { document.head.insertAdjacentHTML('beforeend', '<style>[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("import('/src/state/prefs.ts').then(({bindTheme}) => { bindTheme(); return true })")

    /** A cloud Thread on Grok whose session waits on the person's trust, as the host's `askFolderTrust` asks it there. */
    const ask = () => evaluate(`(async () => {
      const { acpStore } = await import('/src/state/acp-state.ts')
      const { threadsStore } = await import('/src/state/thread-store.ts')
      const { applyLiveSnapshot, applyLiveBatch } = await import('/src/state/live-recovery.ts')
      const { grokTrustAsk } = await import('/packages/host/src/harnesses/grok/trust-words.ts')
      const state = acpStore.get(), live = state.conversations[state.activeKey], key = state.activeKey
      threadsStore.set({ composerHarness: 'grok' })
      const { request } = grokTrustAsk('/home/node/work/acme/app', '/home/node', 'cloud')
      const id = crypto.randomUUID()
      const permission = { id, sessionId: key, ...request }
      window.__snapshot = {
        session: { ...live.session, harness: 'grok', status: 'starting', connection: 'connecting' }, epoch: 'grok-trust-ui', revision: (live.revision ?? 0) + 1, createdAt: 1, base: null,
        requests: [], blocks: [{ type: 'user', text: 'Tighten the retry tests.' }], permissions: [permission], control: { ...live.control, actions: [], transfers: [], approvalResponses: [] },
      }
      applyLiveSnapshot(window.__snapshot)
      window.mako.liveSnapshot = async () => window.__snapshot
      window.__answers = []
      window.mako.livePermission = async (_conversation, requestId, response) => {
        window.__answers.push({ requestId, response })
        window.__snapshot = { ...window.__snapshot, permissions: [], revision: window.__snapshot.revision + 1 }
        applyLiveBatch({ id: key, revision: window.__snapshot.revision, epoch: 'grok-trust-ui', updates: [], permissions: [] })
      }
      return true
    })()`)
    const button = (label) => `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(label)} && button.getClientRects().length)`
    const shownText = "document.body.innerText.replace(/\\s+/g, ' ')"

    for (const shade of ["dark", "light"]) {
      await theme(shade)
      for (const [label, optionId] of [["Trust project", "trust"], ["Start without them", "reject"]]) {
        await ask()
        await until(`Boolean(${button(label)})`, `the card offers ${label}`)
        const text = await evaluate(shownText)
        assert.match(text, /Trust this project in Grok\?/, "the card names what it asks")
        assert.match(text, /~\/work\/acme\/app's own instructions/, "and the project, as the person knows it")
        assert.match(text, /its cloud machine/, "it says the settings run on the cloud machine, not this Mac")
        assert.match(text, /the next one asks again/, "and what not trusting means for the next cloud Thread")
        if (optionId === "trust") await capture(`grok-trust-card-cloud-${shade}`)
        await evaluate(`${button(label)}.setAttribute('data-test-answer', ''); true`)
        await click("[data-test-answer]")
        await until("window.__answers.length === 1", "the answer reached the bridge")
        assert.deepEqual(await evaluate("window.__answers.map(answer => answer.response)"), [{ kind: "choice", optionId }])
        await until(`!(${button(label)})`, "the answered card goes")
      }
    }
    console.log("PASS: a cloud Thread's Grok trust card names the project, where its settings run and what each answer means; each answer is taken and the card goes")
    clearTimeout(watchdog)
    app.exit(0)
  } catch (error) {
    clearTimeout(watchdog)
    throw error
  }
}
