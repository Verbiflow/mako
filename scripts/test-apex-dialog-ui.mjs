import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// The New Apex form and an Apex's description in its Overview, on the mock bridge's Apex scene (`?mock&app=apex`):
// the fields it has (Name, What area does this own?, Folder, Starts on), the line that says an Apex owns an ongoing
// area and a one-off task is a Thread, and the ones it no longer has (Its Fins run, First
// message), the description's first line drawn as the title over the quieter lines below it, its count quiet until
// the last forty characters, the form made with the description whole and the Apex opened on its composer, and the
// Overview editing the whole description in place. Light and dark, at desk, iPad and phone widths, into <out>.
//
//   node scripts/test-apex-dialog-ui.mjs <out> [--port 20033]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "apex-dialog-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20033
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-apex-dialog-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_DIALOG_SHOTS: out, MAKO_DIALOG_URL: `http://127.0.0.1:${port}/` }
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
  console.log(`New Apex screenshots: ${out}`)
}

const DESCRIPTION = "The iOS and Android apps: features, TestFlight builds and crash fixes.\nCovers: apps/mobile, the release lanes, App Store review.\nNot: the API (Backend), web (Web)."
const SIZES = [
  { name: "desk", width: 1440, height: 900 },
  { name: "ipad", width: 1024, height: 768 },
  { name: "phone", width: 400, height: 860 },
]

async function shoot() {
  const { app, BrowserWindow, nativeTheme } = await import("electron")
  const out = process.env.MAKO_DIALOG_SHOTS
  const base = process.env.MAKO_DIALOG_URL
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
  // Types as the person does, so React sees each change.
  const type = async (selector, text) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus(); true`)
    for (const char of text) {
      if (char === "\n") {
        page.sendInputEvent({ type: "keyDown", keyCode: "Enter" })
        page.sendInputEvent({ type: "char", keyCode: "\r" })
        page.sendInputEvent({ type: "keyUp", keyCode: "Enter" })
      } else page.sendInputEvent({ type: "char", keyCode: char })
    }
    await pause(100)
  }
  const setTheme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({ prefsStore }) => prefsStore.set({ theme: ${JSON.stringify(next)} }))`)
    await until(`document.documentElement.classList.contains('light') === ${next === "light"}`, `the ${next} theme`)
  }
  const openForm = async () => {
    await evaluate(`import('/src/state/apexes.ts').then(({ openNewApex }) => { openNewApex(); return true })`)
    await until(`Boolean(document.querySelector('[data-apex-dialog=new] [data-apex-field=description]'))`, "the New Apex form")
  }
  const labels = () => evaluate("[...document.querySelectorAll('[data-apex-dialog] label > span:first-child, [data-apex-dialog] div > span:first-child')].map((node) => node.firstChild?.textContent?.trim()).filter(Boolean)")
  const box = (selector) => evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height } })()`)

  for (const theme of ["dark", "light"]) {
    nativeTheme.themeSource = theme
    for (const size of SIZES) {
      window.setSize(size.width, size.height)
      await navigate(window, `${base}?mock&app=apex&idle=1&theme=${theme}`)
      await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
      await setTheme(theme)
      await openForm()
      if (theme === "dark" && size.name === "desk") {
        const shown = await labels()
        for (const field of ["Name", "What area does this own?", "Folder", "Starts on"]) assert.ok(shown.includes(field), `the form has ${field}: ${shown.join(", ")}`)
        assert.match(await evaluate("document.querySelector('[data-apex-dialog] h2, [data-apex-dialog] [role=heading]')?.parentElement?.innerText ?? document.querySelector('[data-apex-dialog]').innerText"), /An Apex owns an ongoing area, like .+, .+ or .+\. A one-off task is just a Thread\./, "it says how big an Apex is, with examples")
        for (const gone of ["Its Fins run", "First message", "Runs on", "What it covers"]) assert.ok(!shown.includes(gone), `and no ${gone}`)
        assert.equal(await evaluate("document.querySelector('[data-apex-field=description]').placeholder.split('\\n').length"), 3, "its placeholder teaches the shape in three lines")
        assert.equal(await evaluate("document.querySelector('[data-description-count]')"), null, "an empty one counts nothing")
        assert.match(await evaluate("document.querySelector('[data-apex-later]').innerText"), /any of your devices[\s\S]*can change later/, "two quiet lines say why there's no device field")
        assert.equal(await evaluate("getComputedStyle(document.querySelector('[data-apex-later]')).borderTopWidth"), "0px", "a line, not a notice box")
        await capture(`new-apex-empty-${size.name}-${theme}.png`)
      }
      await type("[data-apex-field=name]", "Mobile")
      await type("[data-apex-field=description]", DESCRIPTION)
      assert.equal(await evaluate("document.querySelector('[data-apex-field=description]').value"), DESCRIPTION)
      // The mirror draws the first line as the title, in the foreground, and the rest quieter; the textarea's own text is transparent over it.
      const colours = await evaluate(`(() => {
        const field = document.querySelector('[data-description-field]')
        const [mirror, area] = [field.firstElementChild, field.querySelector('textarea')]
        return { line: getComputedStyle(mirror.firstElementChild).color, rest: getComputedStyle(mirror).color, area: getComputedStyle(area).color, mirrorHeight: mirror.getBoundingClientRect().height, areaHeight: area.getBoundingClientRect().height }
      })()`)
      assert.notEqual(colours.line, colours.rest, `the first line reads as the title (${size.name} ${theme})`)
      assert.match(colours.area, /rgba\(0, 0, 0, 0\)|transparent/, "the textarea's own words don't double the mirror's")
      assert.ok(Math.abs(colours.mirrorHeight - colours.areaHeight) < 1.5, `the field grows with its words, mirror and textarea as one (${JSON.stringify(colours)})`)
      assert.equal(await evaluate("document.querySelector('[data-description-count]')"), null, "with room left, the count stays quiet")
      const dialog = await box("[data-apex-dialog]")
      assert.ok(dialog.x >= 0 && dialog.x + dialog.width <= size.width + 0.5, `the form fits the window (${size.name})`)
      await capture(`new-apex-${size.name}-${theme}.png`)
      await evaluate("document.querySelector('[data-apex-dialog] [data-apex-submit]').click(); true")
      await until("!document.querySelector('[data-apex-dialog]')", "the form closes once it's made")
    }
  }
  nativeTheme.themeSource = "dark"
  window.setSize(1440, 900)
  const darkAgain = async () => setTheme("dark")

  // Near the end of its room the count speaks, and past it the form waits, saying by how much.
  await navigate(window, `${base}?mock&app=apex&idle=1&theme=dark`)
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
  await darkAgain()
  await openForm()
  await type("[data-apex-field=name]", "Long")
  await type("[data-apex-field=description]", `${"a".repeat(110)}`)
  assert.equal(await evaluate("document.querySelector('[data-description-count]')?.innerText"), "110/140", "the line's count, 30 from its end")
  await type("[data-apex-field=description]", "b".repeat(35))
  assert.match(await evaluate("document.querySelector('[data-description-count]').innerText"), /First line 145\/140/)
  assert.equal(await evaluate("document.querySelector('[data-apex-submit]').disabled"), true, "a line past its room isn't made")
  await capture("new-apex-count-dark.png")
  await evaluate("document.querySelector('[data-apex-dialog] [data-apex-submit]') && document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); true")

  // Made, the Apex opens on its composer for the first task.
  await navigate(window, `${base}?mock&app=apex&idle=1&theme=dark`)
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
  await openForm()
  await type("[data-apex-field=name]", "Backend")
  await type("[data-apex-field=description]", "The API and its database.\nNot: the apps (Mobile).")
  await evaluate("document.querySelector('[data-apex-dialog] [data-apex-submit]').click(); true")
  await until("!document.querySelector('[data-apex-dialog]')", "made")
  await until(`import('/src/state/apexes.ts').then(({ apexesStore }) => Object.values(apexesStore.get().byThread).some((apex) => apex.name === 'Backend' && apex.description === 'The API and its database.\\nNot: the apps (Mobile).'))`, "the Apex made with its whole description")

  // Make this an Apex: its description drafted from what the Thread did, selected so the person types over it.
  await evaluate(`import('/src/state/apexes.ts').then(({ openPromoteApex }) => { openPromoteApex('promote-me', 'Release notes'); return true })`)
  await until("document.querySelector('[data-apex-dialog=promote] [data-apex-field=description]')?.value.startsWith('Release trains')", "the drafted description")
  assert.match(await evaluate("document.querySelector('[data-apex-dialog=promote] [data-apex-field=description]').value"), /^Release trains and the changelog\.\nCovers: /, "a line, then Covers:")
  await capture("promote-drafted-dark.png")
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true")

  // The Overview edits the whole description in place; Escape puts it back.
  await navigate(window, `${base}?mock&app=apex&fins=overview&theme=dark`)
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
  await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('.companion-panel [data-apex-header] [data-description-field]'))", "the Overview's description")
  await darkAgain()
  assert.match(await evaluate("document.querySelector('.companion-panel [data-apex-field=description]').value"), /^Phone and iPad polish before 0\.9[^\n]*\nCovers: .*\nNot: /, "the whole description, every line")
  await capture("overview-description-dark.png")
  nativeTheme.themeSource = "light"
  await navigate(window, `${base}?mock&app=apex&fins=overview&theme=light`)
  await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
  await evaluate("[...document.querySelectorAll('[data-thread-row]')].find((row) => row.innerText.includes('Mobile polish')).click(); true")
  await until("Boolean(document.querySelector('.companion-panel [data-apex-header] [data-description-field]'))", "the Overview's description")
  await setTheme("light")
  await capture("overview-description-light.png")
  await setTheme("dark")
  console.log("apex dialog ui: how big an Apex is; Name, What area does this own?, Folder and Starts on; the line as the title; the count quiet until the end; made with the whole description; the Overview edits it whole, light and dark at three widths")
  app.exit(0)
}
