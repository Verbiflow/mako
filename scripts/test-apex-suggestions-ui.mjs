import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// The Inbox's suggestions about Apexes, on the mock bridge's Apex scene (`?mock&app=apex&suggest`): "Make Release prep
// an Apex?" with its drafted description, and "An Apex for web?" for an Apex whose Fins work in two projects, both in
// Proposed with one action and ×; Make it an Apex opens the form with the description filled in, and × quiets a
// suggestion. Light and dark, into <out>.
//
//   node scripts/test-apex-suggestions-ui.mjs <out> [--port 20035]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "apex-suggestions-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20035
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-apex-suggestions-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_SUGGEST_SHOTS: out, MAKO_SUGGEST_URL: `http://127.0.0.1:${port}/` }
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
  console.log(`Apex suggestion screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_SUGGEST_SHOTS
  const base = process.env.MAKO_SUGGEST_URL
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
        await writeFile(join(out, "timed-out.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out: ${what}`)
      }
      await pause(50)
    }
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => true)")
    await pause(350)
    await writeFile(join(out, name), (await capturedPage(page)).toPNG())
  }
  const setTheme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(next)} }))`)
    await until(`document.documentElement.classList.contains('light') === ${next === "light"}`, `the ${next} theme`)
  }
  const openInbox = async () => {
    await evaluate(`document.querySelector('[data-rail-top-row="inbox"]').click(); true`)
    await until(`document.querySelectorAll('[data-inbox-suggestion]').length === 2`, "the Inbox's two suggestions")
  }

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    await navigate(window, `${base}?mock&app=apex&idle=1&suggest&theme=${theme}`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await setTheme(theme)
    await openInbox()
    const lead = await evaluate(`document.querySelector('[data-inbox-suggestion=lead]').innerText`)
    assert.match(lead, /Make Release prep an Apex\?/, "the Thread, asked as a question")
    assert.match(lead, /Started Fins on 4 days in the last 2 weeks/, "why it's suggested")
    assert.match(lead, /Release trains and the changelog\./, "what it would own, drafted")
    const split = await evaluate(`document.querySelector('[data-inbox-suggestion=split]').innerText`)
    assert.match(split, /An Apex for web\?/)
    assert.match(split, /Its Fins work in mako \(7\) and web \(4\)\. Each could be its own Apex\./)
    assert.ok(await evaluate(`document.querySelector('[data-inbox-section=proposed]')?.contains(document.querySelector('[data-inbox-suggestion=lead]'))`), "in Proposed")
    await capture(`inbox-suggestions-${theme}.png`)

    if (theme === "dark") {
      await evaluate(`document.querySelector('[data-inbox-suggestion=lead] [data-inbox-answer=make]').click(); true`)
      await until(`Boolean(document.querySelector('[data-apex-dialog=promote] [data-apex-field=description]')?.value)`, "Make this an Apex with its description drafted")
      await capture(`make-apex-from-suggestion-${theme}.png`)
      await evaluate(`import('/src/state/apexes.ts').then(({ closeApexDialog }) => { closeApexDialog(); return true })`)
      await openInbox()
      await evaluate(`document.querySelector('[data-inbox-suggestion=split] [data-inbox-suggestion-quiet]').click(); true`)
      await until(`document.querySelectorAll('[data-inbox-suggestion]').length === 1`, "× quiets the split")
    }
  }
  console.log("apex suggestions ui: Make <Thread> an Apex? with its drafted line and An Apex for <project>? in Proposed, the form filled from one, × quiets one, light and dark")
  app.exit(0)
}
