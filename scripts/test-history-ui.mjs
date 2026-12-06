import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// Settings › History on the mock bridge (`?mock`): a skill an agent removed, one a sync replaced, and a harness's
// settings file Mako wrote, newest first. It checks what each row says, restores one and sees what was there kept at
// the top, and writes light and dark screenshots into <out>. Run it under a scratch HOME: the mock reads nothing of the
// person's. Screenshots stay in the scratch folder, or in MAKO_HISTORY_SHOTS when it names one.
//
//   npm run test:history-ui
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const out = testScratch("mako-history-ui-", { given: process.env.MAKO_HISTORY_SHOTS })
  const server = await createServer({ cacheDir: join(out, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: null } })
  await server.listen()
  await writeFile(join(out, "package.json"), JSON.stringify({ name: "mako-history-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_HISTORY_SHOTS: out, MAKO_HISTORY_URL: server.resolvedUrls.local[0] }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [out], { env, stdio: "inherit" })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server.close()
  }
  if (process.exitCode === 0) console.log(`Settings › History: kept skills and settings files newest first; a restore puts one back and keeps what was there. Screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_HISTORY_SHOTS
  const base = process.env.MAKO_HISTORY_URL
  app.setPath("userData", join(out, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 960, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code).catch((error) => {
    throw new Error(`${error.message}\n  in: ${code.slice(0, 300)}`)
  })
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what) => {
    const end = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(400)
    await writeFile(join(out, name), (await capturedPage(page)).toPNG())
  }
  const rows = () => evaluate("[...document.querySelectorAll('[data-history-entry]')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim())")
  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    await navigate(window, `${base}?mock&idle=1&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:settings', { detail: 'history' })); true")
    await until("document.querySelector('[data-settings-section=history]')?.getAttribute('aria-current') === 'page'", "Settings › History")
    await until("document.querySelectorAll('[data-history-entry]').length > 0", "what Mako kept")
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => { prefsStore.set({ theme: '${theme}' }); return true })`)
    await until(`document.documentElement.classList.contains('light') === ${theme === "light"}`, `the ${theme} theme`)
    const listed = await rows()
    assert.equal(listed.length >= 3, true, JSON.stringify(listed))
    assert.match(listed.at(-3), /^release-notes Skill · ~\/code\/acme\/\.agents\/skills\/release-notes · \d+ minutes ago/, "a skill: its name, kind, where it goes back to and when")
    assert.match(listed.at(-2), /^settings\.json Settings file · ~\/\.claude\/settings\.json · 3 hours ago/, "a harness's settings file")
    assert.match(listed.at(-1), /^triage Skill · ~\/\.agents\/skills\/triage · 2 days ago/, "newest first")
    const overflow = await evaluate("[...document.querySelectorAll('[data-history-entry]')].filter((row) => [...row.querySelectorAll('.truncate')].some((each) => each.getBoundingClientRect().right > row.getBoundingClientRect().right + 0.5)).length")
    assert.equal(overflow, 0, "no row's words run past its edge")
    await capture(`history-${theme}.png`)
    if (theme === "dark") {
      const before = listed.length
      await evaluate("document.querySelector('[data-history-entry=\"skills/c3/triage-1\"] [data-history-restore]').focus(); true")
      await capture(`history-${theme}-restore.png`)
      await evaluate("document.querySelector('[data-history-entry=\"skills/c3/triage-1\"] [data-history-restore]').click(); true")
      await until("[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => toast.innerText.includes('Restored triage'))", "the restore's toast")
      await until(`document.querySelectorAll('[data-history-entry]').length === ${before + 1}`, "what was there, kept")
      assert.match((await rows())[0], /^triage Skill · ~\/\.agents\/skills\/triage · a moment ago/, "what the restore replaced is kept, at the top")
      await capture(`history-${theme}-restored.png`)
    }
  }
  app.exit(0)
}
