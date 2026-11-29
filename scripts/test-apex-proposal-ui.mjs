import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

// An Apex's proposed description on the mock bridge (design §6, §33.6): the card under its description in the
// Overview, "Proposed by Mobile polish", the words it adds and takes away, why, then Use this, Edit and ×; Edit puts
// its words in the field, Use this makes it the description and the card goes; the same proposal in the Inbox's
// Proposed with Use this. And a Fin Mako placed on another device: its row says where, its tip why. Light and dark,
// into <out>.
//
//   node scripts/test-apex-proposal-ui.mjs <out> [--port 20037]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "apex-proposal-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20037
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-apex-proposal-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_PROPOSAL_SHOTS: out, MAKO_PROPOSAL_URL: `http://127.0.0.1:${port}/` }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [join(out, "electron")], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  console.log(`Proposal screenshots: ${out}`)
}

const APEX = "1ead1ead-2000-4000-8000-000000001ead"

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_PROPOSAL_SHOTS
  const base = process.env.MAKO_PROPOSAL_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await page.capturePage()).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); if (!r) return undefined; const x = Math.max(0, Math.floor(r.x) - 12), y = Math.max(0, Math.floor(r.y) - 12); return { x, y, width: Math.min(Math.ceil(r.width) + 24, innerWidth - x), height: Math.min(Math.ceil(r.height) + 24, innerHeight - y) } })()`)
  const capture = async (name, selector) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    if (selector) await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }); true`)
    await pause(150)
    const rect = selector ? await box(selector) : undefined
    if (rect && (rect.width <= 0 || rect.height <= 0)) throw new Error(`${selector} isn't on screen: ${JSON.stringify(rect)}`)
    await writeFile(join(out, name), (await page.capturePage(rect)).toPNG())
  }
  // Scrolled to first: a transcript's turn off screen skips its layout, and reads as no text.
  const text = async (selector) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }); true`)
    await pause(100)
    return evaluate(`document.querySelector(${JSON.stringify(selector)})?.innerText.replace(/\\s+/g, ' ').trim() ?? ''`)
  }
  const bordered = (selector) => evaluate(`[...document.querySelectorAll(${JSON.stringify(`${selector}, ${selector} *`)})].filter((n) => !n.matches('[data-event-line] *, [data-event-line]') && ['Top','Bottom','Left','Right'].some((side) => parseFloat(getComputedStyle(n)['border' + side + 'Width']) > 0)).length`)
  const routed = (record) => evaluate(`window.apexScene.routed(${JSON.stringify(record)})`)
  const prompt = (conversation, words, request) => evaluate(`window.apexScene.prompt(${JSON.stringify(conversation)}, ${JSON.stringify(words)}, ${JSON.stringify(request)})`)

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    window.setSize(1440, 900)
    await page.loadURL(`${base}?mock&app=apex&fins=overview&proposed&placed=studio&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await evaluate(`import('/src/state/acp.ts').then(({ acp }) => { acp.open(${JSON.stringify(APEX)}); return true })`)
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(theme)} }))`)
    await until("Boolean(document.querySelector('.companion-panel [data-apex-proposed]'))", "the proposal in the Overview")

    // 1. The card: who proposes it, what changes, why, and the three ways to answer.
    const card = await text("[data-apex-proposed]")
    assert.match(card, /^Proposed by Mobile polish \+\d+ words/, card)
    assert.match(card, /You've sent me the widget work twice and I did it\./)
    assert.match(card, /Use this Edit$/)
    assert.equal(await evaluate("[...document.querySelectorAll('[data-apex-proposed-diff] ins')].map((n) => n.textContent.trim()).join(' ').includes('widgets')"), true, "the words it adds are marked")
    await capture(`proposal-card-${theme}.png`, "[data-apex-header]")

    // 2. Edit: its words in the field, to change before saving.
    await evaluate("document.querySelector('[data-apex-proposed-edit]').click(); true")
    await until("document.querySelector('[data-apex-purpose] textarea')?.value.includes('home-screen widgets')", "the proposal in the field")
    await evaluate("document.querySelector('[data-apex-purpose] textarea').blur(); true")

    // 3. The Inbox: the same proposal, with Use this.
    await evaluate(`import('/src/components/inbox/open-inbox.ts').then(({ openInbox }) => openInbox())`)
    await until("Boolean(document.querySelector('[data-inbox-described]'))", "the proposal in the Inbox")
    assert.match(await text("[data-inbox-described]"), /^Mobile polish proposes what it handles You've sent me the widget work twice/)
    await capture(`proposal-inbox-${theme}.png`, "[data-inbox-section=proposed]")
    await evaluate("import('/src/state/inbox.ts').then(({ inboxView }) => inboxView.close())")

    // 4. Use this: it's the description, and the card goes.
    await until("Boolean(document.querySelector('[data-apex-proposed-use]'))", "the card again")
    await evaluate("document.querySelector('[data-apex-proposed-use]').click(); true")
    await until("!document.querySelector('[data-apex-proposed]')", "the card gone")
    assert.match(await evaluate("document.querySelector('[data-apex-purpose] textarea').value"), /home-screen widgets/)

    // 5. A Fin Mako placed on Loft: where on its row, why in its tip.
    await until("Boolean(document.querySelector('.companion-panel [data-fin-place]'))", "a placed Fin's row")
    assert.equal(await text(".companion-panel [data-fin-place]"), "Loft")
    const tip = await evaluate("document.querySelector('.companion-panel [data-fin-place]').closest('[title]').title")
    assert.match(tip, /ran on Loft: here is full \(9 of 9\), and Loft had room for 3 more/, tip)
    await evaluate("document.querySelector('.companion-panel [data-fin-place]').closest('[data-child-row]').setAttribute('data-shot', ''); true")
    await capture(`placed-fin-${theme}.png`, "[data-shot]")
  }
  console.log("PASS: the proposed description in the Overview and the Inbox, Edit and Use this, and where and why a Fin was placed")
  const { app: done } = await import("electron")
  done.exit(0)
}
