import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, pageIdle, press, wheelIntoView } from "./lib/test-window.mjs"

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-workspace-ui-")
  const server = await createServer({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates(), {
      name: "mako-update-test",
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (request.url !== "/__mako-test-update" || request.method !== "POST") return next()
          server.environments.client.hot.send({ type: "update", updates: [{ type: "js-update", path: "/src/dev/live-workflow-check.tsx", acceptedPath: "/src/dev/live-workflow-check.tsx", timestamp: Date.now() }] })
          server.environments.client.hot.send({ type: "full-reload", path: "*" })
          response.end("notified")
        })
      },
    }],
    server: { host: "127.0.0.1", port: Number(process.env.PORT) || 0, strictPort: true },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-workspace-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    // The window draws macOS's overlay scrollers, as the interface is made for (`index.css`, "No drawn scrollbars"),
    // whatever the Mac running it shows: a CI Mac always shows scrollbars, each 15 px of its list's width, so the rail's
    // rows moved 15 px left as its list first overflowed, a moment after the desk came up.
    const scrollers = process.platform === "darwin" ? ["-AppleShowScrollBars", process.env.MAKO_UI_TEST_SCROLLBARS ?? "WhenScrolling"] : []
    const child = spawn(resolve("node_modules/.bin/electron"), [root, ...scrollers], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    await server.close()
  }
}


async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  let page = window.webContents
  page.debugger.attach("1.3")
  const type = (text) => page.debugger.sendCommand("Input.insertText", { text })
  const watchdog = setTimeout(() => {
    console.error("Workspace UI verification exceeded its 90-second limit")
    app.exit(1)
  }, 90_000)
  page.on("console-message", (details) => {
    if (details.level === "error" || details.level === "warning") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const capture = async (name) => {
    await evaluate(`Promise.all([...document.querySelectorAll('[data-slot="popover-content"]')].flatMap(node => node.getAnimations()).map(animation => animation.finished.catch(() => {})))`)
    await evaluate("Promise.all([...document.images].map(image => image.decode().catch(() => {}))).then(() => true)")
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
    await writeFile(join(root, name), (await capturedPage(page)).toPNG())
  }
  const until = async (code) => {
    const deadline = Date.now() + 15_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure.png")
        // Where CI keeps evidence (the job uploads it on failure), and what the composer and focus were, in the log.
        if (process.env.MAKO_TEST_EVIDENCE) {
          await mkdir(join(process.env.MAKO_TEST_EVIDENCE, "workspace-ui"), { recursive: true })
          await writeFile(join(process.env.MAKO_TEST_EVIDENCE, "workspace-ui", "failure.png"), (await capturedPage(page)).toPNG())
        }
        const seen = await evaluate(`JSON.stringify({ composer: document.querySelector('.composer-input')?.value, focus: document.activeElement ? document.activeElement.tagName + ' ' + [...document.activeElement.attributes].map(a => a.name + '=' + a.value.slice(0, 40)).join(' ').slice(0, 240) : null, focused: document.hasFocus() })`).catch(() => "unreadable")
        throw new Error(`UI condition timed out: ${code}; the page had ${seen}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }
  // A person's press, failing if its target moved between aim and press (`press` in `lib/test-window.mjs`). The rail's
  // New button moved 15 px so, its press opened the menu beside it, and all the failure said was that the project
  // never changed (suites 3, 2026-11-20 and 21).
  const click = (selector) => press(page, selector)
  // Orbs paint in a worker and pause while the page is hidden, as this test
  // window is; the main-thread orb draws the same motion and can be read back.
  await window.loadURL("about:blank")
  await page.debugger.sendCommand("Page.enable")
  await page.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", {
    source: "delete HTMLCanvasElement.prototype.transferControlToOffscreen",
  })
  if (process.env.MAKO_PROJECT_REQUEST_TEST) {
    const project = '[data-project-name="mako"] [data-open-project]'
    const ready = async (flags = "", desk = window, beforeOpen = "", offline = false) => {
      await navigate(desk, `${base}?mock&app=apex&idle=1${flags}`)
      await evaluate(`new Promise(resolve => {
        const loaded = () => {
          if (!window.apexScene || !document.querySelector('[data-thread-row]')) return
          observer.disconnect()
          resolve(true)
        }
        const observer = new MutationObserver(loaded)
        observer.observe(document.body, { childList: true, subtree: true })
        loaded()
      })`)
      await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => getMako().setPreference('rail.grouping', 'project'))`)
      await until(`document.querySelector('${project}') && Boolean(window.apexScene)`)
      await evaluate("window.apexScene.setChildren([])")
      if (beforeOpen) await evaluate(beforeOpen)
      await click(project)
      if (offline) {
        await until('document.body.innerText.includes("Project Apex unavailable")')
        await evaluate(`[...document.querySelectorAll("button")].find(b => b.innerText.trim() === "Project details").click()`)
        await until('document.querySelector("[data-project-owner-controls]")')
        await evaluate('document.querySelector("[data-project-owner-controls]").open = true')
        return
      }
      await until('document.querySelector("[data-project-chat]") && document.querySelector(".composer-input")')
    }
    const compose = async words => {
      await click(".composer-input")
      await type(words)
      await until(`document.querySelector('button[aria-label="Send"]:enabled')`)
    }
    const send = async words => {
      await compose(words)
      await click('button[aria-label="Send"]')
    }
    await ready()
    await until('document.querySelector("[data-project-chat]")?.innerText.includes("Latest decision")')
    await capture("project.png")
    await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => {
      const bridge = getMako()
      window.projectLookups = 0
      bridge.routeToApex = async () => { window.projectLookups++; return {level:"unsure", why:"No routing needed"} }
      window.projectStarts = []
      const start = bridge.liveStart
      bridge.liveStart = async (harness, cwd, input) => {
        window.projectStarts.push([input.conversationId, input.projectApexAccount !== undefined])
        const accepted = await start(harness, cwd, input)
        if (window.projectStarts.length === 2) {
          window.lostReply = input.initialRequest.id
          throw new Error("The launch reply was lost.")
        }
        return accepted
      }
      const lookup = bridge.projectApex
      bridge.projectApex = async (...args) => {
        if (window.offline) throw new Error("Check your connection.")
        return lookup(...args)
      }
    })`)
    await compose("Fix the TestFlight crash in ios/Launch.swift today")
    assert.equal(await evaluate('document.querySelector("[data-project-title]").innerText'), "mako")
    assert.ok(await evaluate('!document.querySelector("[data-apex-addressee]")'))
    await capture("draft.png")
    await click('[data-project-name="api"] [data-open-project]')
    await until('document.querySelector("[data-project-chat]")?.innerText.includes("api")')
    assert.equal(await evaluate("window.projectStarts.length"), 0)
    await capture("empty.png")
    await send("Explain this project")
    await until('document.body.innerText.includes("Explain this project") && document.querySelector("[data-project-chat]")')
    await capture("fresh.png")
    await click(project)
    await until(`document.querySelector('.composer-input')?.value.includes("TestFlight")`)
    // Two real composers, one mock host identity. Hold one start across the other's acceptance.
    const first = await evaluate(`import('/src/state/run-place.ts').then(({runPlaceStore}) => runPlaceStore.get().project.key.split(':').at(-1))`)
    const second = new BrowserWindow({ width: 1100, height: 800, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    page = second.webContents
    page.debugger.attach("1.3")
    const race = `import('/src/lib/bridge.ts').then(({getMako}) => {
      const bridge = getMako()
      window.attempts = []
      const snapshot = bridge.liveSnapshot
      bridge.liveSnapshot = async id => id === "${first}" ? window.accepted ?? null : snapshot(id)
      bridge.projectApex = async () => ({conversation: "${first}", thread: window.accepted?.threadId})
      bridge.liveStart = async (_harness, _cwd, input) => {
        window.attempts.push([input.conversationId, input.initialRequest.text])
        await new Promise(resolve => { window.release = resolve })
        if (window.accepted.session.id !== input.conversationId) throw new Error("Wrong project")
        throw new Error("Open the project again to check its Apex before sending.")
      }
    })`
    await ready("", second, race)
    await evaluate(`window.dispatchEvent(new CustomEvent("mako:compose", { detail: {text:""} }))`)
    await until(`document.querySelector('.composer-input')?.value === ""`)
    await send("Review the release notes")
    await until('Boolean(window.release)')
    page = window.webContents
    await click('button[aria-label="Send"]')
    await until('window.projectStarts.length === 2 && document.body.innerText.includes("Fix the TestFlight crash")')
    const target = await evaluate('window.projectStarts[1][0]')
    assert.notEqual(target, await evaluate(`import('/src/dev/mock-apex-thread.ts').then(module => module.APEX_CONVERSATION)`))
    const received = words => until(`import('/src/state/acp-state.ts').then(({acpStore}) => acpStore.get().conversations["${target}"]?.requests?.some(row => row.text.startsWith("${words}")))`)
    await received("Fix the TestFlight crash")
    await until('document.querySelector("[data-project-chat]")')
    await capture("sent.png")
    assert.equal(target, first)
    const snapshot = await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => getMako().liveSnapshot("${target}"))`)
    assert.equal(snapshot.requests.length, 1)
    assert.equal(snapshot.requests[0].id, await evaluate("window.lostReply"))
    assert.match(snapshot.requests[0].text, /^Fix the TestFlight crash/)
    page = second.webContents
    assert.deepEqual(await evaluate("window.attempts"), [[first, "Review the release notes"]])
    await evaluate(`window.accepted = ${JSON.stringify(snapshot)}; window.release()`)
    await until(`import('/src/state/drafts.ts').then(({draftsStore}) => draftsStore.get().rejected.some(row => row.text === "Review the release notes"))`)
    await evaluate(`import('/src/state/live-recovery.ts').then(({applyLiveSnapshot}) => applyLiveSnapshot(window.accepted))`)
    await click(project)
    await until('document.querySelector("[data-rejected-drafts]") && document.body.innerText.includes("Fix the TestFlight crash")')
    await compose("Keep this newer draft")
    await capture("race.png")
    await evaluate(`[...document.querySelectorAll('button')].find(button => button.innerText.trim() === 'Restore').click()`)
    await until(`document.querySelector('.composer-input')?.value === "Keep this newer draft\\n\\nReview the release notes"`)
    await capture("recovered.png")
    assert.equal(await evaluate("window.attempts.length"), 1)
    assert.deepEqual(await evaluate(`import('/src/state/acp-state.ts').then(({acpStore}) => acpStore.get().conversations["${target}"].requests.map(row => row.id))`), [snapshot.requests[0].id])
    // A different device wins. Its Session and draft are independent of the losing local composer.
    const local = crypto.randomUUID()
    const remote = crypto.randomUUID()
    const filesRace = `import('/src/lib/bridge.ts').then(({getMako}) => {
      const bridge = getMako()
      bridge.projectApexDraft = async () => "${local}"
      window.localStarts = 0
      window.remoteSends = 0
      window.winner = ${JSON.stringify(snapshot)}
      window.winner.session.id = "${remote}"
      window.winner.sessionId = crypto.randomUUID()
      window.winner.elsewhere = "Studio"
      const prior = bridge.liveSnapshot
      bridge.liveSnapshot = async id => id === "${remote}" ? window.winner : id === "${local}" ? null : prior(id)
      bridge.livePrompt = async () => { window.remoteSends++ }
      bridge.projectApex = async () => window.localStarts
        ? { conversation: "${remote}", localDraft: "${local}", ownerSession: window.winner.sessionId, thread: window.winner.threadId }
        : { conversation: "${local}" }
      bridge.liveStart = async () => {
        window.localStarts++
        throw new Error("Another device reserved this project.")
      }
    })`
    await ready("&peerFiles", second, filesRace)
    await evaluate(`window.dispatchEvent(new CustomEvent("mako:compose", {detail:{
      text:"Review @ctx:proof", attachments:[{id:"proof", index:1, name:"proof.txt", reference:"@ctx:proof",
        kind:"text", mimeType:"text/plain", size:5, stagedPath:"/retained/proof.txt"}]
    }}))`)
    await until(`document.querySelector('button[aria-label="Send"]:enabled')`)
    await click('button[aria-label="Send"]')
    await until(`import('/src/state/drafts.ts').then(({draftsStore}) => draftsStore.get().rejected.some(item =>
      item.key === "project-draft:apex:${local}" && item.attachments[0]?.id === "proof"))`)
    assert.deepEqual(await evaluate("[window.localStarts, window.remoteSends]"), [1, 0])
    await evaluate(`(async () => {
      const { rememberDraft } = await import('/src/state/drafts.ts')
      rememberDraft("project-draft:apex:${local}", "Keep my newer words")
      rememberDraft("${remote}", "Keep the remote reply")
      const { assertDraftsSaved } = await import('/src/lib/draft-persistence.ts')
      assertDraftsSaved()
    })()`)
    // A fresh renderer has no in-memory drafts or pending launch callbacks from the race.
    await ready("&peerFiles&reopen", second, `(async () => {
      await ${filesRace}
      const { getMako } = await import('/src/lib/bridge.ts')
      const { applyLiveSnapshot } = await import('/src/state/live-recovery.ts')
      const { updateAcpConversation } = await import('/src/state/acp-state.ts')
      getMako().projectApex = async () => ({ conversation: "${remote}", localDraft: "${local}",
        ownerSession: window.winner.sessionId, thread: window.winner.threadId, admission: "held" })
      applyLiveSnapshot(window.winner)
      updateAcpConversation("${remote}", live => ({ ...live, accountListed: true }))
    })()`)
    await until(`document.querySelector("[data-open-local-draft]") && document.querySelector(".composer-input").value === "Keep the remote reply"`)
    assert.equal(await evaluate('Boolean(document.querySelector("[data-rejected-drafts]"))'), false)
    await capture("remote-recovery.png")
    await click("[data-open-local-draft]")
    await until('document.querySelector("[data-project-recovery]") && document.querySelector("[data-rejected-drafts]")')
    await evaluate(`[...document.querySelectorAll("button")].find(button => button.innerText.trim() === "Restore").click()`)
    await until(`import('/src/lib/draft-persistence.ts').then(({readAttachmentDrafts}) =>
      readAttachmentDrafts()["project-draft:apex:${local}"]?.[0]?.stagedPath === "/retained/proof.txt")`)
    await until(`import('/src/state/drafts.ts').then(({draftText}) =>
      draftText("project-draft:apex:${local}") === "Keep my newer words\\n\\nReview @ctx:proof")`)
    assert.equal(await evaluate('Boolean(document.querySelector("[data-rejected-drafts]"))'), false)
    await evaluate('window.dispatchEvent(new CustomEvent("mako:composer-send"))')
    await capture("local-files.png")
    await click("[data-project-recovery] button")
    await until(`document.querySelector("[data-open-local-draft]") && document.querySelector(".composer-input").value === "Keep the remote reply"`)
    assert.deepEqual(await evaluate(`import('/src/lib/draft-persistence.ts').then(({readAttachmentDrafts}) =>
      [window.localStarts, window.remoteSends, readAttachmentDrafts()["${remote}"]?.length ?? 0])`), [0, 0, 0])
    // Move the same replacement here and back. Each reopen must retain both draft buckets.
    const checkDrafts = async () => {
      assert.deepEqual(await evaluate(`(async () => {
        const { draftText } = await import('/src/state/drafts.ts')
        const { readAttachmentDrafts } = await import('/src/lib/draft-persistence.ts')
        const key = "project-draft:apex:${local}"
        return [draftText(key), readAttachmentDrafts()[key]?.[0]?.stagedPath, readAttachmentDrafts()["${remote}"]?.length ?? 0,
          window.localStarts, window.remoteSends]
      })()`), ["Keep my newer words\n\nReview @ctx:proof", "/retained/proof.txt", 0, 0, 0])
    }
    const stableSession = await evaluate("window.winner.sessionId")
    for (const away of [false, true]) {
      await ready("&peerFiles&move=" + away, second, `(async () => {
        await ${filesRace}
        const { applyLiveSnapshot } = await import('/src/state/live-recovery.ts')
        const { updateAcpConversation } = await import('/src/state/acp-state.ts')
        const session = "${stableSession}"
        window.winner.sessionId = session
        if (!${away}) delete window.winner.elsewhere
        window.mako.projectApex = async () => ({ conversation: "${remote}", localDraft: "${local}",
          thread: window.winner.threadId, ...${away} && { ownerSession: session, admission: "returned" } })
        applyLiveSnapshot(window.winner)
        updateAcpConversation("${remote}", live => ({ ...live, accountListed: true }))
      })()`)
      await until(`document.querySelector("[data-open-local-draft]") && document.querySelector(".composer-input").value === "Keep the remote reply"`)
      await checkDrafts()
    }
    // The earlier strict client rejects an unfamiliar reply. A missing origin beside an old
    // journal is a conflict. Both still allow local-only recovery through project details.
    for (const reason of ["Reconnect the project’s device and reopen the project.", "Two project Apexes disagree."]) {
      await ready("&peerFiles&incompatible", second, `(async () => {
        await ${filesRace}
        window.mako.projectApex = window.mako.projectApexRelease = async () => { throw new Error(${JSON.stringify(reason)}) }
      })()`, true)
      await until('document.querySelector("[data-project-owner-controls] [data-open-local-draft]")')
      await click("[data-project-owner-controls] [data-open-local-draft]")
      await until('document.querySelector("[data-project-recovery]") && document.querySelector(".composer-input").value.includes("Keep my newer words")')
      await evaluate('window.dispatchEvent(new CustomEvent("mako:composer-send"))')
      await checkDrafts()
    }
    await ready("&peerFiles&offlineOwner", second, `(async () => {
      await ${filesRace}
      window.mako.projectApex = window.mako.projectApexRelease = async () => { throw new Error("Offline") }
    })()`, true)
    await until('document.querySelector("[data-project-owner-controls] [data-open-local-draft]")')
    await evaluate(`(async () => {
      const { cloudAccountStore } = await import('/src/state/cloud-account.ts')
      window.original = cloudAccountStore.get().account
      window.mako.projectApexDraft = async () => {
        const previous = cloudAccountStore.get
        cloudAccountStore.get = () => ({ ...previous(), account: { state: { status:"signed-in", account:{ id:"different" } } } })
        window.restoreAccount = () => { cloudAccountStore.get = previous }
        return "${local}"
      }
    })()`)
    await click("[data-project-owner-controls] [data-open-local-draft]")
    await until('!!window.restoreAccount')
    await evaluate('window.restoreAccount()')
    assert.equal(await evaluate('!!document.querySelector("[data-project-recovery]")'), false)
    await ready("&peerFiles&offlineAgain", second, `(async () => {
      await ${filesRace}
      window.mako.projectApex = window.mako.projectApexRelease = async () => { throw new Error("Offline") }
    })()`, true)
    await until('document.querySelector("[data-project-owner-controls] [data-open-local-draft]")')
    await click("[data-project-owner-controls] [data-open-local-draft]")
    await until('document.querySelector("[data-project-recovery]") && document.querySelector(".composer-input").value.includes("Keep my newer words")')
    await evaluate('window.dispatchEvent(new CustomEvent("mako:composer-send"))')
    await capture("offline-files.png")
    assert.deepEqual(await evaluate(`import('/src/lib/draft-persistence.ts').then(({readAttachmentDrafts}) =>
      [window.localStarts, window.remoteSends, readAttachmentDrafts()["project-draft:apex:${local}"]?.[0]?.stagedPath])`), [0, 0, "/retained/proof.txt"])
    page = window.webContents
    second.destroy()
    await click('[data-project-name="api"] [data-open-project]')
    await until('document.querySelector("[data-project-chat]")?.innerText.includes("api")')
    await click(project)
    await until('document.body.innerText.includes("Fix the TestFlight crash") && document.querySelector("[data-project-chat]")')
    await evaluate("window.offline = true")
    await send("Check the same fix on iPad")
    await until('document.body.innerText.includes("Check your connection.")')
    assert.ok(await evaluate(`document.querySelector('.composer-input').value.includes('iPad')`))
    await evaluate("window.offline = false")
    await click('button[aria-label="Send"]')
    await received("Check the same fix")
    window.setSize(720, 820)
    await capture("follow-up.png")
    window.setSize(1280, 900)
    assert.equal(await evaluate("window.projectLookups"), 0)
    await click('[aria-label="New thread in mako"]')
    await until('!document.querySelector("[data-project-chat]") && document.querySelector(".composer-input")')
    await compose("Fix the TestFlight crash in ios/Launch.swift today")
    assert.ok(await evaluate('!document.querySelector("[data-project-owner], [data-apex-addressee]")'))
    await click('button[aria-label="Send"]')
    await until('window.projectStarts.length === 3 && !document.querySelector("[data-project-chat]")')
    const direct = await evaluate("window.projectStarts[2][0]")
    assert.notEqual(direct, target)
    await until(`import('/src/state/acp-state.ts').then(({acpStore}) => acpStore.get().conversations["${direct}"]?.requests?.some(row => row.text.includes("Fix the TestFlight crash")))`)
    assert.equal(await evaluate("window.projectLookups"), 0)
    assert.deepEqual(await evaluate("window.projectStarts.map(row => row[1])"), [true, true, false])
    // Opening a local project can select a listed remote Session. The normal composer sends to its
    // current conversation and cannot create a local replacement if that owner disappears.
    await evaluate(`(async () => {
      const { getMako } = await import('/src/lib/bridge.ts')
      const { updateAcpConversation } = await import('/src/state/acp-state.ts')
      const bridge = getMako()
      const id = "${target}"
      const snapshot = bridge.liveSnapshot
      const ownerSession = crypto.randomUUID()
      const remote = { elsewhere: "Studio", accountListed: true, sessionId: ownerSession }
      const held = updateAcpConversation(id, live => ({ ...live, ...remote }))
      bridge.liveSnapshot = async (...args) => {
        const value = await snapshot(...args)
        return args[0] === id && value ? { ...value, ...remote } : value
      }
      window.projectReplies = []
      window.links = []
      const prompt = bridge.livePrompt
      bridge.livePrompt = async (...args) => {
        window.projectReplies.push([args[0], args[2], args[6], args[7]])
        return prompt(...args)
      }
      bridge.projectApex = async (_folder, _account, expected, link) => {
        if (link) window.links.push(link)
        if (window.lostOwner && expected) throw new Error("Reconnect the project’s device.")
        return { thread: held.threadId, conversation: id, ownerSession, admission: "held" }
      }
    })()`)
    await click(project)
    await until('document.querySelector("[data-project-chat]") && document.body.innerText.includes("Fix the TestFlight crash")')
    await capture("remote.png")
    await send("Check this on the same device")
    await until("window.projectReplies.length === 1")
    assert.deepEqual(await evaluate("window.projectReplies"), [[target, "Check this on the same device", "held", target]])
    await received("Check this on the same device")
    await evaluate("window.lostOwner = true")
    await send("Keep this draft here")
    await until('document.body.innerText.includes("Reconnect the project’s device.")')
    assert.ok(await evaluate('document.querySelector(".composer-input").value.includes("Keep this draft here")'))
    assert.deepEqual(await evaluate("[window.projectReplies.length, window.projectStarts.length, window.links.length]"), [1, 3, 0])
    await capture("lost-owner.png")
    // This desk still sees the same owner. Only the destination knows about release.
    await evaluate(`(() => {
      window.lostOwner = false
      window.refused = []
      window.mako.livePrompt = async (id, request, text, files, tuning, queue, proof) => {
        window.refused.push([id, files[0]?.name, proof])
        throw new Error("Reopen the project on its current device before sending.")
      }
      window.dispatchEvent(new CustomEvent("mako:compose", { detail: {
        text: "Retain @ctx:kept", attachments: [{ id:"kept", index:1, name:"kept.txt", reference:"@ctx:kept",
          kind:"text", mimeType:"text/plain", size:5, stagedPath:"/retained/kept.txt" }]
      }}))
    })()`)
    await until('document.querySelector(".composer-input").value.includes("Retain")')
    await click('button[aria-label="Send"]')
    await until('document.body.innerText.includes("Reopen the project on its current device") && document.querySelector(".composer-input").value.includes("Retain")')
    await until(`import('/src/lib/draft-persistence.ts').then(({readAttachmentDrafts}) =>
      Object.values(readAttachmentDrafts()).some(files => files.some(file => file.stagedPath === "/retained/kept.txt")))`)
    await capture("released-owner.png")
    assert.deepEqual(await evaluate("window.refused"), [[target, "kept.txt", "held"]])
    assert.deepEqual(await evaluate("[window.projectReplies.length, window.projectStarts.length]"), [1, 3])
    await ready("&memoryError&mailError")
    await until('document.querySelector("[data-project-chat]")?.innerText.includes("Retry")')
    await capture("unavailable.png")
    await send("Continue without saved decisions")
    await until('document.body.innerText.includes("Continue without saved decisions") && document.querySelector("[data-project-chat]")')
    await capture("offline-send.png")
    await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => {
      getMako().ruleLayers = async () => ({ memories: [
        { id: "saved", topic: "Release cadence", lesson: "Ship weekly", scope: "folder", kind: "decision", confirmedAt: 1 },
      ] })
    })`)
    await click("[data-project-details]")
    await until('document.querySelector("[data-project-view]")')
    await evaluate(`[...document.querySelectorAll("summary")].find(row => row.innerText.includes("Thread messaging")).click()`)
    await until('document.body.innerText.includes("Retry loading permissions")')
    await capture("details.png")
    await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => {
      getMako().projectCoordination = async () => ({ threads: [], claims: [], decisions: [], evidence: [] })
    })`)
    await click('[aria-label="Refresh shared decisions and findings"]')
    await until('document.querySelector("[data-project-view]").innerText.includes("Threads haven’t shared")')
    assert.match(await evaluate('document.querySelector("[data-project-view]").innerText'), /Saved instructions and memory.*Release cadence.*Shared by threads/s)
    await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => {
      window.releaseCalls = []
      getMako().projectApexRelease = async (_folder, _account, choice) => {
        window.releaseCalls.push(choice ?? "read")
        if (choice) throw new Error("Reply lost")
        return window.releaseCalls.length === 1 ? { kind:"owner", choice:"current" } : { kind:"released" }
      }
      const details = document.querySelector("[data-project-owner-controls]")
      details.open = true
      details.scrollIntoView({ block: "center" })
    })`)
    const ownerAction = async label => {
      const find = `[...document.querySelectorAll("[data-project-owner-controls] button")].find(button => button.innerText.trim() === ${JSON.stringify(label)})`
      await until(`Boolean(${find})`)
      await evaluate(`${find}.click()`)
    }
    await ownerAction("Release Apex")
    await ownerAction("Cancel")
    assert.deepEqual(await evaluate("window.releaseCalls"), ["read"])
    await ownerAction("Release Apex")
    await capture("confirm-release.png")
    await ownerAction("Confirm release")
    await ownerAction("Check current owner again")
    await until('document.querySelector("[data-project-owner-controls]").innerText.includes("Apex released")')
    assert.deepEqual(await evaluate("window.releaseCalls"), ["read", "current", "read"])
    await capture("released.png")
    await evaluate(`(() => {
      const start = window.mako.liveStart
      window.nextApex = crypto.randomUUID()
      window.replacements = []
      const local = crypto.randomUUID()
      window.mako.projectApex = async () => ({ conversation: local, replacement: window.nextApex })
      window.mako.liveStart = async (...args) => {
        window.replacements.push(args[2].conversationId)
        return start(...args)
      }
    })()`)
    const replace = async () => {
      await click(project)
      const button = '[data-sonner-toast] button'
      const action = `[...document.querySelectorAll('${button}')].find(b => b.innerText.trim() === "New Apex")`
      await until(`Boolean(${action})`)
      await capture("replace-offer.png")
      await evaluate(`${action}.click()`)
      await until('document.querySelector("[data-project-chat]") && document.querySelector(".composer-input")')
      assert.deepEqual(await evaluate("window.replacements"), [])
    }
    await replace()
    await compose("Keep this after another release")
    await evaluate("window.nextApex = crypto.randomUUID()")
    await click('button[aria-label="Send"]')
    await until('document.body.innerText.includes("Reopen this project to continue")')
    assert.deepEqual(await evaluate("window.replacements"), [])
    await replace()
    await until('document.querySelector("[data-rejected-drafts]")')
    await evaluate(`[...document.querySelectorAll("button")].find(button => button.innerText.trim() === "Restore").click()`)
    await until('document.querySelector(".composer-input").value.includes("Keep this after another release")')
    await click('button[aria-label="Send"]')
    await until('window.replacements.length === 1')
    assert.deepEqual(await evaluate("window.replacements"), [await evaluate("window.nextApex")])
    console.log("PASS: project Apex first send, draft return, direct New Thread, follow-up, decisions and failures")
    clearTimeout(watchdog)
    window.destroy()
    app.exit(0)
    return
  }
  await navigate(window, `${base}scripts/live-workflow.html`)
  console.log("UI fixture loaded")
  await until(`Boolean(document.querySelector('.composer-input'))`)
  await evaluate(`(async () => {
    const {store} = await import('/src/state/session.ts');
    const {acpStore} = await import('/src/state/acp-state.ts');
    const {threadsStore} = await import('/src/state/threads.ts');
    const session = store.get(), live = acpStore.get(), threads = threadsStore.get();
    window.restoreDraftTarget = () => { store.set(session); threadsStore.set(threads); acpStore.set(live); };
    acpStore.set({activeKey:null}); threadsStore.set({viewing:null,opening:null}); store.set({meta:null,phase:'booting'});
  })()`)
  await until(`document.querySelector('.composer-input').readOnly`)
  assert.equal(await evaluate(`document.querySelector('.composer-input').placeholder`), "Opening workspace…")
  await evaluate(`document.querySelector('.composer-input').focus()`)
  await type("This must not become a root-workspace draft")
  assert.equal(await evaluate(`document.querySelector('.composer-input').value`), "")
  assert.equal(await evaluate(`import('/src/state/drafts.ts').then(({draftText,projectDraftKey}) => draftText(projectDraftKey('')))`), "")
  await capture("composer-starting.png")
  await evaluate(`window.restoreDraftTarget()`)
  await until(`!document.querySelector('.composer-input').readOnly`)
  console.log("Startup composer refuses input until its draft target is known")
  await evaluate("document.fonts.ready.then(() => true)")
  const geometry = await evaluate(`(() => { const input = document.querySelector('.composer-input'); const send = document.querySelector('button[aria-label="Send"]'); return {height: input.getBoundingClientRect().height, width: send.getBoundingClientRect().width, radius: getComputedStyle(send).borderRadius}; })()`)
  // One line tall at rest (#367's calm composer: `min-h-12`, where it had been 80 px).
  assert.ok(geometry.height >= 48 && geometry.height < 80, `the empty composer is one line tall, not ${geometry.height} px`)
  assert.equal(geometry.width, 32)
  assert.equal(geometry.radius, "0px")
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.composer-input')).fontSize`), '16px')
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Context and spend"]'))`), false)
  await click('button[aria-label="Add to message"]')
  await until(`document.querySelector('[data-slot="popover-content"][aria-label="Add to message"]')?.textContent.includes('Manage MCP tools')`)
  assert.ok(await evaluate(`document.querySelector('[aria-label="Attach a screenshot"]') !== null`))
  await capture('composer-add-menu.png')
  await click('[aria-label="Attach a screenshot"]')
  // The picker lists what the host's driver finds: nothing on a CI runner, a Mac's own windows where someone works.
  await until(`document.body.textContent.includes('No visible windows to capture') || document.querySelector('button[aria-label^="Capture "]') !== null`)
  await capture('screenshot-picker.png')
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
  await until(`document.querySelector('[data-add="reference"]') !== null`)
  await click('[data-add="reference"]')
  await until(`document.querySelector('.composer-input').value === '@' && document.activeElement === document.querySelector('.composer-input')`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:''}}))`)
  await click('button[aria-label="Add to message"]')
  await click('[data-add="skill"]')
  // Skills and commands open on `/` since 2026-10-13 (470ea75a4), where they were `$`.
  await until(`document.querySelector('.composer-input').value === '/' && document.activeElement === document.querySelector('.composer-input')`)
  await until(`document.querySelector('[data-mention-menu="/"]') !== null`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:''}})); window.addEventListener('mako:settings', event => {window.settingsSection = event.detail}, {once:true})`)
  // Replacing the draft from outside closes a menu opened for the old text.
  await until(`document.querySelector('[data-mention-menu]') === null`)
  await click('button[aria-label="Add to message"]')
  await click('[data-add="mcp"]')
  await until(`window.settingsSection === 'integrations#mcp-servers'`)
  await click(".composer-input")
  await type("Keep this unfinished paragraph")
  await until(`document.querySelector('.composer-input').value === 'Keep this unfinished paragraph'`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail: {text: 'Review [Screenshot.png]', attachments: [{id:'image', index:1, name:'Screenshot.png', reference:'[Screenshot.png]', kind:'image', mimeType:'image/png', size:42, stagedPath:'/retained/image.png', preview:${JSON.stringify(`${base}icons/app-icon.png`)}}]}}))`)
  await until(`document.querySelectorAll('[aria-label="Remove Screenshot.png"]').length === 1 && document.querySelector('[aria-label="Preview Screenshot.png"] canvas[data-ready]')?.width > 0`)
  // The attachment's place in the draft is a context chip with nothing to press in the field (since 2026-10-13; it was
  // an inline token, `data-attachment-reference`, that nothing draws now).
  assert.equal(await evaluate(`(() => { const chip = document.querySelector('[data-context-chip]'); return chip ? chip.querySelector('button') : 'no chip' })()`), null)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail: {text:'Review [Screenshot.png] [Second.png]', attachments:[{id:'second', index:2, name:'Second.png', reference:'[Second.png]', kind:'image', mimeType:'image/png', size:42, stagedPath:'/retained/second.png', preview:${JSON.stringify(`${base}icons/app-icon.png`)}}]}}))`)
  await until(`document.querySelectorAll('[aria-label="Attachments"] canvas[data-ready]').length === 2`)
  assert.equal(await evaluate(`(() => { const images = [...document.querySelectorAll('[aria-label="Attachments"] canvas')].map(image => image.getBoundingClientRect()); return images[0].top === images[1].top && images[1].left > images[0].right; })()`), true)
  console.log("Composer input and both previews verified")
  await capture("composer-preview.png")
  await click('[aria-label="Remove Second.png"]')
  await until(`document.querySelectorAll('[aria-label="Attachments"] canvas[data-ready]').length === 1`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'Review [Screenshot.png]'}}))`)
  await click(".composer-input")
  await evaluate(`(() => { const input = document.querySelector('.composer-input'); input.setSelectionRange(input.value.length, input.value.length); })()`)
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 })
  await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 })
  await until(`!document.querySelector('[aria-label="Remove Screenshot.png"]')`)
  assert.equal(await evaluate(`document.querySelector('.composer-input').value`), "Review ")
  await click('nav[aria-label="Previous prompts"] button')
  // The navigator's list stays open while the pointer rests on it or its button holds focus, and at this window's size it covers the prompt's actions.
  await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x: 4, y: 4 })
  await evaluate(`document.activeElement?.blur()`)
  await evaluate(`(async () => { const {getMako} = await import('/src/lib/bridge.ts'); getMako().copy = async text => {window.copiedText = text}; })()`)
  // Each brought into view with the wheel, as a reader brings it: moved by script, the transcript would still follow its
  // end, and go back there under the press at its next change.
  await wheelIntoView(page, `document.querySelector('[aria-label="Copy question"]')`)
  await click('[aria-label="Copy question"]')
  await until(`window.copiedText === 'Keep the reply in the same Claude conversation.'`)
  await wheelIntoView(page, `document.querySelector('[aria-label="Copy answer"]')`)
  await click('[aria-label="Copy answer"]')
  await until(`window.copiedText?.startsWith('The provider session ID now owns continuation.')`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:Array.from({length:100}, (_, i) => 'Draft line ' + i).join('\\n')}}))`)
  await until(`document.querySelector('.composer-input').value.split('\\n').length === 100`)
  const collapsedHeight = await evaluate(`document.querySelector('[data-composer]').getBoundingClientRect().height`)
  assert.ok(collapsedHeight <= await evaluate("innerHeight * 0.55 + 1"))
  await click('[aria-label="Expand draft"]')
  await until(`document.querySelector('[aria-label="Collapse draft"]') !== null`)
  assert.ok(await evaluate(`document.querySelector('[data-composer]').getBoundingClientRect().height`) > collapsedHeight)
  await capture("expanded-draft.png")
  await click('[aria-label="Collapse draft"]')
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'Review '}}))`)
  await until(`document.querySelector('.composer-input').value === 'Review ' && Boolean(document.querySelector('nav[aria-label="Previous prompts"]'))`)
  await evaluate(`document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`)
  // The rail's card opens level with its tick, and the pointer, on its way from the tick to the card's Copy, crosses the
  // tick above without the card following it or closing. The card of a short conversation had opened far above its
  // tick, and the way there switched it to each tick crossed and then closed it as the pointer left the rail.
  const mouse = (x, y) => page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y })
  const tickAt = (row) => evaluate(`(() => { const r = document.querySelector('nav [data-row="${row}"]').getBoundingClientRect(); return {x: Math.round(r.right - 17), y: Math.round(r.top + r.height / 2), pitch: r.height}; })()`)
  const cardSays = `document.querySelector('[data-navigator-flyout]')?.getAttribute('aria-label') ?? null`
  const lastRow = await evaluate(`document.querySelectorAll('nav [data-navigator-tick]').length - 1`)
  const tick = await tickAt(lastRow)
  await mouse(tick.x + 20, tick.y)
  await mouse(tick.x, tick.y)
  // Level with it from the frame it shows, not slid there: it is visible as soon as it has a height.
  await until(`Boolean(document.querySelector('[data-navigator-flyout]')?.offsetHeight) && getComputedStyle(document.querySelector('[data-navigator-flyout]')).visibility === 'visible'`)
  const level = await evaluate(`(() => { const card = document.querySelector('[data-navigator-flyout]').getBoundingClientRect(); return card.top + card.height / 2; })()`)
  assert.ok(Math.abs(level - tick.y) < 2, `the card opens level with its tick: its middle at ${level}, the tick at ${tick.y}`)
  const opened = await evaluate(cardSays)
  const copyAt = await evaluate(`(() => { const r = document.querySelector('[data-navigator-flyout] [data-copy-question]').getBoundingClientRect(); return {x: r.x + r.width / 2, y: r.y + r.height / 2}; })()`)
  const way = Array.from({ length: 6 }, (_, step) => ({ x: tick.x - step - 1, y: tick.y - ((step + 1) * tick.pitch * 1.2) / 6 }))
  const turn = way.at(-1)
  for (let step = 1; step <= 12; step += 1) way.push({ x: turn.x + ((copyAt.x - turn.x) * step) / 12, y: turn.y + ((copyAt.y - turn.y) * step) / 12 })
  const crossed = new Set()
  for (const point of way) {
    await mouse(point.x, point.y)
    crossed.add(await evaluate(`document.elementFromPoint(${point.x}, ${point.y})?.closest('[data-navigator-tick]')?.dataset.row ?? 'card'`))
      assert.equal(await evaluate(cardSays), opened, `the card stays on its tick's question at ${Math.round(point.x)}, ${Math.round(point.y)}`)
  }
  assert.ok(crossed.has(String(lastRow - 1)), `the way to the card crosses the tick above: ${[...crossed]}`)
  await click('[data-navigator-flyout] [data-copy-question]')
  await until(`window.copiedText === document.querySelector('[data-navigator-flyout] p')?.textContent`)
  await capture("navigator-card.png")
  // A tick's press jumps to its question and closes the card.
  await click('nav [data-row="0"]')
  await until(`document.querySelector('.scroll-fade-scroller').scrollTop < 30 && !document.querySelector('[data-navigator-flyout]')`)
  window.setSize(760, 900)
  await until(`document.querySelector('main').getBoundingClientRect().width < 620`)
  assert.equal(await evaluate(`Boolean(document.querySelector('nav[aria-label="Previous prompts"]'))`), true)
  await capture("navigator-narrow.png")
  window.setSize(1280, 900)
  await evaluate(`window.testSentinel = 'unchanged'`)
  const updateResponse = await fetch(`${base}__mako-test-update`, { method: "POST" })
  assert.equal(await updateResponse.text(), "notified")
  // Changes ready: a dot on Reload UI, its tooltip saying what.
  await until(`Boolean(document.querySelector('button[aria-label="Reload UI"] [data-dot]'))`)
  assert.equal(await evaluate("window.testSentinel"), "unchanged")
  assert.equal(await evaluate(`document.querySelector('.composer-input').value`), "Review ")
  await click('[data-fixture="running"]')
  await click('[data-transcript-jump] > button')
  // This view draws no orb for a running turn now, so the checks of one that stood here are gone.
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('[aria-label="Queued messages"]')).borderRadius`), "0px")
  // The queue lines up with the composer's box (`.composer-box`), not the column around it, which #367 gave a margin.
  assert.ok(await evaluate(`Math.abs(document.querySelector('[aria-label="Queued messages"]').getBoundingClientRect().width - document.querySelector('.composer-box').getBoundingClientRect().width) < 2`))
  assert.equal(await evaluate(`document.querySelectorAll('[data-agent-activity]').length`), 1)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-agent-activity] [data-size="64"]'))`), false)
  await capture("working.png")
  // No second "Jump to latest" here: the view is at the end, so it isn't offered (inert, under the transcript), and
  // the press that stood here landed on the transcript behind it.
  await click('[data-fixture="responding"]')
  await until(`document.querySelectorAll('[data-agent-activity]').length === 0`)
  await capture('responding-clean.png')
  await evaluate(`(async () => { const {acpStore, activeLiveAcp} = await import('/src/state/acp.ts'); const {applyLiveBatch} = await import('/src/state/live-recovery.ts'); const live = activeLiveAcp(acpStore.get()); applyLiveBatch({id: live.key, revision: live.revision + 1, updates: [], session: {...live.session, status: 'ready'}, requests: live.requests.map(request => ({...request, status: 'completed'}))}); })()`)
  await evaluate(`(async () => { const {acpStore,activeLiveAcp} = await import('/src/state/acp.ts'); const {applyLiveBatch} = await import('/src/state/live-recovery.ts'); const live = activeLiveAcp(acpStore.get()); applyLiveBatch({id:live.key,revision:live.revision+1,updates:[],requests:live.requests.map((request,index) => ({...request,status:index === 0 ? 'interrupted' : 'completed'}))}); })()`)
  await until(`document.querySelector('[data-turn-stopped]') !== null`)
  assert.equal(await evaluate(`document.querySelector('[data-request-recovery]')`), null)
  assert.equal(await evaluate(`document.body.textContent.includes('Message interrupted')`), false)
  await capture('stopped-turn.png')
  await evaluate(`(async () => { const {getMako} = await import('/src/lib/bridge.ts'); window.fixtureSendCount = 0; getMako().livePrompt = async () => { window.fixtureSendCount++; }; window.fixtureAttachment = {id:'pending-file', index:2, name:'proof.txt', reference:'[proof.txt]', kind:'text', mimeType:'text/plain', size:5, stagedPath:'/retained/proof.txt', pending:true}; window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'One send [proof.txt]', attachments:[window.fixtureAttachment]}})); })()`)
  await until(`document.querySelector('.composer-input').value.includes('One send')`)
  await click('button[aria-label="Send"]')
  await click('button[aria-label="Send"]')
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'One send [proof.txt]', attachments:[{...window.fixtureAttachment, pending:false}]}}))`)
  await until(`window.fixtureSendCount === 1`)
  // A second send would come from what the presses queued: once the page has run all of it, there's none.
  await pageIdle(page)
  assert.equal(await evaluate("window.fixtureSendCount"), 1)
  await evaluate(`(async () => { const {acp} = await import('/src/state/acp.ts'); const {claimOpen, personNow} = await import('/src/state/screen-origin.ts'); const {actions} = await import('/src/state/session.ts'); acp.deactivate(personNow()); await actions.openWorkspace('/fixture/project-a'); await actions.newConversationIn(claimOpen(), '/fixture/project-a'); })()`)
  await click(".composer-input")
  await type("Draft A survives New and navigation")
  await evaluate(`(async () => { const {actions} = await import('/src/state/session.ts'); const {claimOpen} = await import('/src/state/screen-origin.ts'); await actions.openWorkspace('/fixture/project-b'); await actions.newConversationIn(claimOpen(), '/fixture/project-b'); })()`)
  await until(`document.querySelector('.composer-input').value === ''`)
  await click(".composer-input")
  await type("Draft B stays separate")
  await evaluate(`(async () => { const {actions} = await import('/src/state/session.ts'); const {claimOpen} = await import('/src/state/screen-origin.ts'); await actions.openWorkspace('/fixture/project-a'); await actions.newConversationIn(claimOpen(), '/fixture/project-a'); })()`)
  await until(`document.querySelector('.composer-input').value === 'Draft A survives New and navigation'`)
  await evaluate(`Promise.all([import('/src/state/acp.ts'), import('/src/state/screen-origin.ts')]).then(([{ acp }, { personNow }]) => acp.activate(personNow(), '11111111-1111-4111-8111-111111111111'))`)
  await until(`document.querySelector('.composer-input').value === ''`)
  await evaluate(`window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'Keep this paragraph through reload'}}))`)
  await until(`document.querySelector('.composer-input').value === 'Keep this paragraph through reload'`)
  const reloaded = new Promise((resolve) => page.once("did-finish-load", resolve))
  await evaluate(`import('/src/state/development.ts').then(module => module.reloadInterface())`)
  await reloaded
  await until(`document.querySelector('.composer-input')?.value === 'Keep this paragraph through reload'`)
  const preview = new BrowserWindow({ width: 1000, height: 800, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  await navigate(preview, `${base}scripts/live-workflow.html?preview=verification`)
  assert.equal(await preview.webContents.executeJavaScript(`document.querySelector('.composer-input').value`), "")
  await preview.webContents.executeJavaScript(`document.querySelector('.composer-input').focus()`)
  preview.webContents.debugger.attach("1.3")
  await preview.webContents.debugger.sendCommand("Input.insertText", { text: "Independent preview draft" })
  assert.equal(await evaluate(`document.querySelector('.composer-input').value`), "Keep this paragraph through reload")
  await preview.webContents.executeJavaScript(`import('/src/state/prefs.ts').then(({setPref}) => setPref('quitWithAgents', 'keep'))`)
  await until(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.get().quitWithAgents === 'keep')`)
  await evaluate(`import('/src/state/prefs.ts').then(({setPref}) => setPref('soundVolume', 0.4))`)
  assert.equal(await preview.webContents.executeJavaScript(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.get().quitWithAgents)`), "keep")
  preview.destroy()
  await navigate(window, `${base}?mock`)
  // Wait for the project rows. The navigation can appear before the first account snapshot.
  await until(`Boolean(document.querySelector('[data-thread-row]'))`)
  assert.notEqual(await evaluate(`import('/src/state/session.ts').then(({store}) => store.get().meta?.cwd)`), "/Users/you/api")
  // A folder's actions are its header's, in the rail organised by project.
  await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => getMako().setPreference('rail.grouping', 'project'))`)
  await until(`document.querySelector('button[aria-label="New thread in api"]')`)
  await click('[data-project-name="api"] [data-open-project]')
  await until('document.querySelector("[data-project-details]")')
  await click("[data-project-details]")
  await until('document.querySelector("[data-project-view] h2")')
  assert.equal(await evaluate(`(() => {
    const page = document.querySelector("[data-project-view]")
    const left = node => node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft)
    const title = left(page.querySelector("[data-list-header] h1"))
    const work = page.querySelector("[data-project-work]")
    const context = page.querySelector("aside")
    return title - page.getBoundingClientRect().left <= 32 && work.querySelector("h2") &&
      [...work.querySelectorAll("h2")].every(node => Math.abs(left(node) - title) < 1) &&
      (!context || context.getBoundingClientRect().left >= work.getBoundingClientRect().right ||
        context.getBoundingClientRect().top >= work.getBoundingClientRect().bottom)
  })()`), true, "Project work shares the title gutter and context sits alongside or below it")
  await click('[data-project-view] [aria-label="Back"]')
  await until('document.activeElement?.hasAttribute("data-open-project")')
  await click('button[aria-label="New thread in api"]')
  await until(`import('/src/state/session.ts').then(({store}) => store.get().meta?.cwd === '/Users/you/api')`)
  await until(`document.activeElement?.classList.contains('composer-input')`)
  assert.equal(await evaluate(`import('/src/state/tabs.ts').then(({tabsStore}) => { const s = tabsStore.get(); return s.tabs.length === 2 && s.activeId === s.tabs[1].id })`), true)
  console.log("Project row New opens the thread in the clicked workspace")
  await evaluate(`(() => {
    window.mako.openTab = async () => { throw new Error("fixture: host refused the tab") };
  })()`)
  const beforeFailedOpen = await evaluate(`import('/src/state/session.ts').then(({store}) => store.get().meta?.cwd)`)
  await click('button[aria-label="New thread in site"]')
  await until(`document.body.textContent.includes('fixture: host refused the tab')`)
  assert.equal(await evaluate(`import('/src/state/session.ts').then(({store}) => store.get().meta?.cwd)`), beforeFailedOpen)
  assert.equal(await evaluate(`import('/src/state/tabs.ts').then(({tabsStore}) => tabsStore.get().tabs.length)`), 2)
  console.log("Failed project New leaves the current thread in place")
  await navigate(window, `${base}?mock`)
  // The desk is up when its rail's top rows are (#337 replaced the "Thread view" group with them).
  await until(`document.querySelector('nav[data-rail-top]') !== null`)
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-composer] [aria-label="Show terminal"], [data-composer] [aria-label="Hide terminal"]'))`), false)
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyDown',key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:4})
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:4})
  await until(`document.querySelector('[aria-label="Resize terminal dock"]') !== null`)
  await until(`document.querySelector('[data-output-panel] > header') !== null`)
  if (await evaluate(`Boolean(document.querySelector('[data-sonner-toast] [data-close-button]'))`)) {
    await click('[data-sonner-toast] [data-close-button]')
    await until(`document.querySelector('[data-sonner-toast]') === null`)
  }
  // The Output dock (#2722, in the built-in terminal's place) fills the stage on a double-click of its header's empty
  // part, and a second gives it its size back.
  const outputHeader = '[data-output-panel] > header'
  await press(page, outputHeader, { clickCount: 2 })
  await until(`document.querySelector('[aria-label="Resize terminal dock"]') === null`)
  await press(page, outputHeader, { clickCount: 2 })
  await until(`document.querySelector('[aria-label="Resize terminal dock"]') !== null`)

  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyDown',key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:4})
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'j',code:'KeyJ',windowsVirtualKeyCode:74,modifiers:4})
  await until(`document.querySelector('[aria-label="Resize terminal dock"]') === null`)
  await evaluate(`(async () => { const {prefsStore} = await import('/src/state/prefs.ts'); const {applyLiveSnapshot} = await import('/src/state/live-recovery.ts'); const {acp} = await import('/src/state/acp.ts'); const {personNow} = await import('/src/state/screen-origin.ts'); prefsStore.set({railGrouping:'project'}); const id = '99999999-9999-4999-8999-999999999999'; applyLiveSnapshot({session:{id,harness:'devin',cwd:'/fixture/only-live-project',title:'Regression live thread',status:'running',connection:'connected',modes:[],currentMode:null,configOptions:[]},revision:1,createdAt:Date.now(),blocks:[],requests:[],permissions:[],base:null}); acp.activate(personNow(), id); })()`)
  await until(`document.querySelector('.thread-jump-scope [data-folder-toggle][data-tip^="/fixture/only-live-project"]')?.closest('section')?.textContent.includes('Regression live thread')`)
  // A reply streams its first token alone, then the rest and a tool call.
  // The prose is rate-limited while the turn runs, so what is on screen must
  // catch up with the full text before the turn ends; StrictMode once left the
  // first token on screen until the answer finished ("I", then the tools).
  const streamed = "I'll look at what favicon the web UI currently serves and what icon the desktop app uses."
  const batch = (revision, updates, session) => `import('/src/state/live-recovery.ts').then(({applyLiveBatch}) => applyLiveBatch({id:'99999999-9999-4999-8999-999999999999', revision:${revision}, updates:${JSON.stringify(updates)}${session ? `, session:${JSON.stringify(session)}` : ""}}))`
  await evaluate(batch(2, [{ kind: "user", text: "Fix the favicon", requestId: "request-favicon" }, { kind: "text", id: "turn:text:0", text: streamed.slice(0, 1) }]))
  await until(`[...document.querySelectorAll('[data-exchange="acp-request-request-favicon"] .mako-prose')].at(-1)?.dataset.renderedChars === '1'`)
  await evaluate(batch(3, [{ kind: "text", id: "turn:text:0", text: streamed.slice(1) }, { kind: "tool", id: "read-favicon", title: "Read favicon.svg", toolKind: "read", status: "running", input: '{"path":"/fixture/favicon.svg"}' }]))
  {
    const deadline = Date.now() + 3000
    const shown = () => evaluate(`[...document.querySelectorAll('[data-exchange="acp-request-request-favicon"] .mako-prose')].at(-1)?.dataset.renderedChars`)
    while ((await shown()) !== String(streamed.length)) {
      if (Date.now() > deadline) {
        await capture("streamed-prose-stalled.png")
        assert.fail(`Streamed prose stayed at ${await shown()} of ${streamed.length} characters while the turn ran`)
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-exchange="acp-request-request-favicon"] .mako-prose')].at(-1).textContent`), streamed)
  assert.equal(await evaluate(`document.querySelector('[data-exchange="acp-request-request-favicon"]').textContent.includes('Read')`), true)
  console.log("PASS: streamed prose catches up with the full text while a turn is still running")
  assert.equal(await evaluate(`document.body.textContent.includes('Running now')`), false)
  // The project says nothing of its rows at rest (the calm rail): the working row's own fin does.
  await until(`[...document.querySelectorAll('.thread-jump-scope [data-folder-toggle][data-tip^="/fixture/only-live-project"]')].some((head) => head.closest('section').querySelector('[data-thread-row] [data-live-mark="working"]'))`)
  assert.equal(await evaluate(`document.querySelectorAll('.thread-jump-scope [data-folder-activity]').length`), 0, "no project chips")
  // ⌘ held alone 200 ms: each of the first nine rows shows its ⌘N where its time was, its fin left where it is.
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'rawKeyDown',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:4})
  await until(`document.querySelector('.thread-jump-scope[data-jump-hints]') !== null`)
  assert.equal(await evaluate(`(() => { const row = document.querySelector('.thread-jump-scope [data-thread-row][data-jump-index="1"]'); const cap = row.querySelector('[data-jump-cap]'); const mark = row.querySelector('[data-live-mark]').getBoundingClientRect(); const box = cap.getBoundingClientRect(); return cap.textContent === '⌘1' && getComputedStyle(cap).display === 'flex' && box.left > mark.right })()`), true)
  await capture('project-shortcut-hints.png')
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'Meta',code:'MetaLeft',windowsVirtualKeyCode:91,modifiers:0})
  await until(`document.querySelector('.thread-jump-scope[data-jump-hints]') === null`)
  await capture("project-view.png")
  const rowSelector = '.thread-jump-scope [data-thread-row][data-jump-index="1"]'
  const move = async (x, y) => { await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }) }
  const rowPoint = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(rowSelector)}).getBoundingClientRect(); return {x: Math.round(r.x + 40), y: Math.round(r.y + r.height / 2)} })()`)
  await move(rowPoint.x, rowPoint.y)
  await until(`document.querySelector(${JSON.stringify(rowSelector)} + ' .rail-row-actions')?.checkVisibility({ opacityProperty: true, visibilityProperty: true })`)
  await click(`${rowSelector} button[aria-label^="Actions for "]`)
  await until(`document.querySelector('[role="menu"] [data-thread-action="archive"]') !== null`)
  await move(rowPoint.x + 700, rowPoint.y + 400)
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  const anchored = await evaluate(`(() => { const trigger = document.querySelector(${JSON.stringify(rowSelector)} + ' button[aria-label^="Actions for "]'); const menu = document.querySelector('[role="menu"]'); const t = trigger.getBoundingClientRect(), m = menu.getBoundingClientRect(); return {hover: document.querySelector(${JSON.stringify(rowSelector)}).matches(':hover'), pill: getComputedStyle(trigger.parentElement.parentElement).display, triggerWidth: t.width, gap: m.top - t.bottom, right: Math.abs(m.right - t.right)} })()`)
  assert.equal(anchored.hover, false, "The pointer must have left the row")
  assert.equal(anchored.pill, "flex", "The control pill stays visible while its menu is open")
  assert.ok(anchored.triggerWidth > 0, "An open menu keeps a measurable trigger")
  assert.ok(anchored.gap >= 0 && anchored.gap <= 12 && anchored.right <= 2, `The menu stays anchored to its button, received ${JSON.stringify(anchored)}`)
  await capture("thread-actions-anchored.png")
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
  await page.debugger.sendCommand('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
  await until(`document.querySelector('[role="menu"]') === null`)
  console.log("PASS: a row's actions menu stays anchored after the pointer leaves the row")
  // The flat recent view is the rail's "Show" choice now (#337 removed the "Thread view" toggle): the same pref.
  await evaluate(`import('/src/state/prefs.ts').then(({setPref}) => setPref('railGrouping', 'recent'))`)
  await until(`document.querySelector('.thread-jump-scope [data-folder-toggle][data-tip^="/fixture/only-live-project"]') === null`)
  assert.ok(await evaluate(`document.querySelectorAll('[data-thread-row]').length`) <= 80)
  await capture("recent-view.png")
  console.log("PASS: project-owned running sessions, no global running bucket, and a bounded recent view")
  await navigate(window, `${base}scripts/live-workflow.html?format`)
  await until(`document.querySelector('.prompt-prose li strong')?.textContent === '85'`)
  await evaluate("document.fonts.ready.then(() => true)")
  const gap = await evaluate(`document.querySelector('.prompt-prose > p').getBoundingClientRect().top - document.querySelector('.prompt-prose > ul').getBoundingClientRect().bottom`)
  assert.ok(gap >= 0 && gap <= 24, `The paragraph gap must be compact, received ${gap}px`)
  await evaluate(`import('/src/lib/bridge.ts').then(({getMako}) => { getMako().copy = async text => { window.copiedText = text } })`)
  await click('[aria-label="Copy question"]')
  await until(`window.copiedText === document.querySelector('#prompt-format').dataset.source`)
  await capture("prompt-format.png")
  console.log("PASS: exact reported Markdown renders a bold bullet with a compact paragraph gap; copying preserves the original text")
  await navigate(window, `${base}scripts/live-workflow.html?motion`)
  await until(`document.querySelectorAll('canvas.activity-orb').length === 6 && [...document.querySelectorAll('canvas.activity-orb')].every(canvas => canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some(value => value > 0))`)
  assert.equal(await evaluate(`new Set([...document.querySelectorAll('canvas.activity-orb')].map(canvas => canvas.toDataURL())).size`), 6)
  const benchmark = await evaluate(`window.makoActivityBenchmark()`)
  await writeFile(join(root, 'activity-benchmark.json'), JSON.stringify(benchmark, null, 2))
  console.log('Activity draw measurements:', JSON.stringify(benchmark))
  await capture('activity-states.png')
  if (process.env.MAKO_RECORD_MOTION === '1') {
    const frames = []
    for (let frame = 0; frame < 36; frame++) {
      const file = `activity-${String(frame).padStart(3,'0')}.png`
      await capture(file)
      frames.push({file, at:performance.now()})
      await new Promise((resolve) => setTimeout(resolve, 83))
    }
    await writeFile(join(root, 'activity.frames'), frames.map((frame,index) => `file ${frame.file}\nduration ${((frames[index+1]?.at ?? frame.at + 83) - frame.at) / 1000}\n`).join(''))
  }
  if (process.env.MAKO_REAL_UI_URL) {
    await navigate(window, process.env.MAKO_REAL_UI_URL)
    await until(`import('/src/state/session.ts').then(({store}) => store.get().phase === 'ready' && Boolean(store.get().meta?.cwd))`)
    await evaluate(`Promise.all([import('/src/state/session.ts'), import('/src/state/screen-origin.ts')]).then(([{actions,store}, {claimOpen}]) => actions.newConversationIn(claimOpen(), store.get().sourceRoot))`)
    await until(`Boolean(document.querySelector('.composer-input')) && document.querySelectorAll('[data-thread-row]').length > 0`)
    await capture("real-host.png")
    console.log("PASS: real host boot, native session catalog, and composer render without starting an agent")
  }
  console.log("PASS: composer geometry, native backspace, one send during staging, previews, narrow prompt navigation, reduced motion, idle cleanup, deferred updates, project drafts, reload, and side-by-side draft isolation")
  clearTimeout(watchdog)
  window.destroy()
  app.exit(0)
}
