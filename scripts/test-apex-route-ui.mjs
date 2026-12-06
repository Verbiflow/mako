import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { capturedPage, navigate } from "./lib/test-window.mjs"

// The New Apex form and an Apex's description in its Overview, on the mock bridge's Apex scene (`?mock&app=apex`):
// the fields it has (Name, What it handles, Folder, Starts on) and the ones it no longer has (Its Fins run, First
// message), the description's first line drawn as the title over the quieter lines below it, its count quiet until
// the last forty characters, the form made with the description whole and the Apex opened on its composer, and the
// Overview editing the whole description in place. Light and dark, at desk, iPad and phone widths, into <out>.
//
//   node scripts/test-apex-dialog-ui.mjs <out> [--port 20034]
if (process.versions.electron) {
  void shoot().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const args = process.argv.slice(2)
  const out = resolve(args.find((arg) => !arg.startsWith("--") && args[args.indexOf(arg) - 1] !== "--port") ?? "apex-route-ui")
  const port = Number(args[args.indexOf("--port") + 1]) || 20034
  const { createServer } = await import("vite")
  const { default: electronPath } = await import("electron")
  await mkdir(join(out, "electron"), { recursive: true })
  const server = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, watch: null } })
  await server.listen()
  await writeFile(join(out, "electron", "package.json"), JSON.stringify({ name: "mako-apex-route-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_ROUTE_SHOTS: out, MAKO_ROUTE_URL: `http://127.0.0.1:${port}/` }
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
  console.log(`Routing screenshots: ${out}`)
}

async function shoot() {
  const { app, BrowserWindow } = await import("electron")
  const out = process.env.MAKO_ROUTE_SHOTS
  const base = process.env.MAKO_ROUTE_URL
  app.setPath("userData", join(out, "electron", "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { contextIsolation: true, backgroundThrottling: false } })
  const page = window.webContents
  const evaluate = (code) => page.executeJavaScript(code)
  const pause = (ms) => new Promise((done) => setTimeout(done, ms))
  const until = async (code, what, ms = 20_000) => {
    const end = Date.now() + ms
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
  const composer = "[data-composer] textarea"
  const type = async (text) => {
    await evaluate(`document.querySelector(${JSON.stringify(composer)}).focus(); true`)
    for (const char of text) page.sendInputEvent({ type: "char", keyCode: char })
    await pause(100)
  }
  const clear = async () => {
    await evaluate(`document.querySelector(${JSON.stringify(composer)}).focus(); document.execCommand('selectAll'); document.execCommand('delete'); true`)
    await pause(200)
  }
  for (const theme of ["dark", "light"]) {
    await navigate(window, `${base}?mock&app=apex&idle=1`)
    await until("document.querySelectorAll('[data-thread-row]').length > 0", "the desk")
    await setTheme(theme)
    await evaluate("[...document.querySelectorAll('span, div')].find((node) => node.childElementCount === 0 && node.textContent.trim() === 'New thread').closest('button, a, [role]').click(); true")
    await until(`Boolean(document.querySelector(${JSON.stringify(composer)}))`, "a new Thread's composer")
    // A few words say too little: nothing is asked or shown.
    await clear()
    await type("fix the crash")
    await pause(900)
    assert.equal(await evaluate("document.querySelector('[data-apex-addressee], [data-apex-route]')"), null, "a few words show nothing")
    // Clear: the draft is addressed to the Apex, with why beside its chip.
    await type(" on the TestFlight build from last night please")
    await until("Boolean(document.querySelector('[data-apex-addressee][data-apex-routed]'))", "the To chip, set by the router")
    assert.match(await evaluate("document.querySelector('[data-apex-addressee]').innerText"), /To Mobile polish[\s\S]*TestFlight crash fixes are its area/)
    await capture(`route-clear-${theme}.png`)
    // Its × keeps it a new Thread, and the router doesn't put it back for this draft.
    await evaluate("document.querySelector('[data-apex-addressee] button').click(); true")
    await until("!document.querySelector('[data-apex-addressee]')", "the chip taken off")
    await type(" and the logs")
    await pause(1200)
    assert.equal(await evaluate("document.querySelector('[data-apex-addressee]')"), null, "taken off, it stays off for this draft")
    // Likely: one line offers it, nothing is addressed until the person taps.
    await clear()
    await type("the share sheet on iPad opens off the edge of the screen")
    await until("Boolean(document.querySelector('[data-apex-route=likely]'))", "the likely offer")
    assert.equal(await evaluate("document.querySelector('[data-apex-addressee]')"), null, "likely addresses nothing by itself")
    assert.match(await evaluate("document.querySelector('[data-apex-route]').innerText"), /Mobile polish handles this[\s\S]*Send to Mobile polish/)
    await capture(`route-likely-${theme}.png`)
    await evaluate("document.querySelector('[data-apex-route-to]').click(); true")
    await until("Boolean(document.querySelector('[data-apex-addressee]:not([data-apex-routed])'))", "sent there by the person's tap")
    // Nothing fits: nothing shows.
    await evaluate("document.querySelector('[data-apex-addressee] button').click(); true")
    await clear()
    await type("write the quarterly finance summary for the board meeting")
    await pause(1200)
    assert.equal(await evaluate("document.querySelector('[data-apex-addressee], [data-apex-route]')"), null, "none: nothing shows")
    await capture(`route-none-${theme}.png`)
  }
  console.log("apex route ui: clear addresses the draft with why, × keeps it here for that draft, likely offers one tap, none and a few words show nothing, light and dark")
  app.exit(0)
}
