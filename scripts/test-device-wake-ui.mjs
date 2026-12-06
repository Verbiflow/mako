import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { literal } from "./lib/page-code.mjs"
import { manualDevUpdates } from "../electron/dev-updates.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * Wake, wherever a quiet device shows (`@/lib/wake-device`, `WakeAction`), on fixtures with no host:
 *
 * - The phone's quiet line (`phone-apex.html?wake`): Studio asleep, the Mac mini awake on its wired network. The line
 *   offers Wake in its fix's place; pressed, it says "Waking Studio…", and once Studio answers the line goes by itself.
 *   One that never answers says why and the fix, with Wake again. With no device that can wake it, the fix stands.
 * - The web app's Settings › Account › Devices at a phone's width (`web-devices.html?wake`): gpu-rig's row offers Wake;
 *   pressed, it's back online.
 * - The desk's Settings › Account › Devices (`?mock&cloud=signed-in&wake`): Studio offers Wake, gpu-rig says why
 *   nothing can wake it, and this Mac's own row, set not to wake (`wake=off`), offers turning it on.
 *
 * In `test:account-devices-ui`. Screenshots, dark and light, go to the printed directory, or to the directory given as the first argument. Run it
 * with a scratch HOME for screenshots meant to be shared.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().then(() => app.exit(0)).catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const root = testScratch("mako-device-wake-ui-")
  const evidence = process.argv[2] ? resolve(process.argv[2]) : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port: 0, hmr: false },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-device-wake-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_WAKE_ROOT: root, MAKO_WAKE_EVIDENCE: evidence, MAKO_WAKE_URL: server.resolvedUrls.local[0] }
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
  console.log(`Device wake UI evidence: ${evidence}`)
}

/** The mock Apex's Thread (`mock-apex-thread.ts`), on Studio. */
const APEX_THREAD = "1ead1ead-0000-4000-8000-000000001ead"

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_WAKE_ROOT
  const evidence = process.env.MAKO_WAKE_EVIDENCE
  const base = process.env.MAKO_WAKE_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const watchdog = setTimeout(() => {
    console.error("Device wake UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  const window = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 390, 844)
  const page = window.webContents
  await window.loadURL("about:blank")
  page.debugger.attach("1.3")
  const pointer = (touch) => page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: touch ? 5 : 1 })
  page.on("console-message", (details) => {
    if (details.level === "error" && !/flushSync was called from inside a lifecycle method/.test(details.message)) console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const settle = async () => {
    await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  }
  const capture = async (name) => {
    await settle()
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 20_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await wait(30)
    }
  }
  const press = (selector) => evaluate(`(() => { const node = document.querySelector(${literal(selector)}); if (!node) throw new Error('Missing ' + ${literal(selector)}); node.click(); return true })()`)
  const text = (selector) => evaluate(`document.querySelector(${literal(selector)})?.innerText ?? null`)

  // The web fixtures draw their theme from `?theme=`; each state is loaded once for each.
  const webBoth = async (name, url, ready) => {
    for (const theme of ["dark", "light"]) {
      await navigate(window, `${url}&theme=${theme}`)
      await until(ready, `${name} (${theme})`)
      await capture(`${name}-${theme}`)
    }
  }

  // 1. The phone's quiet line.
  await pointer(true)
  const phone = (wake) => `${new URL("scripts/phone-apex.html", base).href}?app=apex&listed=off&open=${APEX_THREAD}&why=sleep${wake ? `&wake=${wake}` : ""}`
  const LINE = "[data-quiet-device]"
  await navigate(window, `${phone("ready")}&theme=dark`)
  await until(`Boolean(document.querySelector('${LINE} [data-wake="ready"]'))`, "the phone's Wake")
  assert.equal(await text(`${LINE} [data-quiet-title]`), "Studio is asleep")
  assert.equal(await text(`${LINE} [data-wake-press]`), "Wake Studio", "Wake in the fix's place")
  await webBoth("phone-wake", phone("ready"), `Boolean(document.querySelector('${LINE} [data-wake="ready"]'))`)
  await navigate(window, `${phone("ready")}&theme=dark`)
  await until(`Boolean(document.querySelector('${LINE} [data-wake-press]'))`)
  await press(`${LINE} [data-wake-press]`)
  await until(`document.querySelector('${LINE} [data-wake="waking"]')?.innerText === 'Waking Studio…'`, "Waking Studio…")
  await until(`!document.querySelector('${LINE}')`, "the line gone once Studio answers")
  console.log("Phone: Wake in the quiet line's fix, Waking Studio… while it's sent, the line gone once it answers")
  for (const theme of ["dark", "light"]) {
    await navigate(window, `${phone("slow")}&theme=${theme}`)
    await until(`Boolean(document.querySelector('${LINE} [data-wake-press]'))`)
    await press(`${LINE} [data-wake-press]`)
    await until(`Boolean(document.querySelector('${LINE} [data-wake="waking"]'))`)
    await capture(`phone-waking-${theme}`)
    await navigate(window, `${phone("fail")}&theme=${theme}`)
    await until(`Boolean(document.querySelector('${LINE} [data-wake-press]'))`)
    await press(`${LINE} [data-wake-press]`)
    await until(`Boolean(document.querySelector('${LINE} [data-wake="failed"]'))`, "why it didn't wake")
    await capture(`phone-failed-${theme}`)
  }
  const failed = await text(`${LINE} [data-wake="failed"]`)
  assert.match(failed, /Studio didn't wake\. It may be shut down, or a laptop asleep on battery with its lid closed\./)
  assert.match(failed, /Press a key on Studio or open its lid; Mako reconnects by itself\./)
  assert.match(failed, /Wake again/)
  // No device that can wake it: the fix on the device itself, as before.
  await navigate(window, `${phone("")}&theme=dark`)
  await until(`Boolean(document.querySelector('${LINE}'))`)
  assert.equal(await evaluate(`Boolean(document.querySelector('${LINE} [data-wake]'))`), false)
  assert.equal(await text(`${LINE} [data-quiet-fix]`), "Wake Studio: press a key or open its lid. Mako reconnects by itself.")
  console.log("Phone: one that doesn't answer says why and the fix, with Wake again; with nothing to wake it, the fix stands")

  // 2. The web app's devices at a phone's width.
  const webDevices = (wake) => `${new URL("scripts/web-devices.html", base).href}?why=sleep&wake=${wake}`
  const gpuRow = `[...document.querySelectorAll('[data-device-name]')].find((each) => each.textContent === 'gpu-rig')?.closest('[data-device-row]')`
  await webBoth("devices-phone-wake", webDevices("ready"), `Boolean(${gpuRow}?.querySelector('[data-wake="ready"]'))`)
  await navigate(window, `${webDevices("ready")}&theme=dark`)
  await until(`Boolean(${gpuRow}?.querySelector('[data-wake-press]'))`)
  await evaluate(`${gpuRow}.querySelector('[data-wake-press]').click(), true`)
  await until(`Boolean(${gpuRow}?.querySelector('[data-wake="waking"]'))`, "gpu-rig waking")
  await until(`!${gpuRow}?.querySelector('[data-wake]') && !/Asleep/.test(${gpuRow}?.innerText ?? '')`, "gpu-rig back")
  console.log("Web devices: Wake on the asleep device's row; pressed, it's back")

  // 3. The desk's devices.
  await pointer(false)
  window.setContentSize(1280, 1000)
  const deskBoth = async (name, query, ready) => {
    for (const theme of ["dark", "light"]) {
      await navigate(window, `${base}?mock&cloud=signed-in&${query}`)
      await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${literal(theme)}}))`)
      await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
      await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: "devices" })), true`)
      await until(ready, `${name} (${theme})`)
      await evaluate(`document.querySelector('[data-testid="account-devices"]').scrollIntoView({ block: 'start' }), true`)
      await capture(`${name}-${theme}`)
    }
  }
  const deskRow = (name) => `[...document.querySelectorAll('[data-testid="account-devices"] [data-device-name]')].find((each) => each.textContent === ${literal(name)})?.closest('[data-device-row]')`
  await deskBoth("desk-devices-wake", "wake=off", `Boolean(${deskRow("Studio")}?.querySelector('[data-wake="ready"]')) && Boolean(document.querySelector('[data-own-wake="off"]'))`)
  assert.match(await evaluate(`${deskRow("gpu-rig")}?.innerText ?? ''`), /To wake gpu-rig from here, keep another of your Macs or machines awake on its network\./)
  assert.match(await evaluate(`document.querySelector('[data-own-wake="off"]').innerText`), /Let them wake it/)
  await evaluate(`${deskRow("Studio")}.querySelector('[data-wake-press]').click(), true`)
  await until(`Boolean(${deskRow("Studio")}?.querySelector('[data-wake="waking"]'))`, "Studio waking")
  await capture("desk-devices-waking-dark")
  await until(`!${deskRow("Studio")}?.querySelector('[data-wake]')`, "Studio back")
  await press('[data-own-wake-on]')
  await until(`document.querySelector('[data-own-wake]')?.getAttribute('data-own-wake') === 'on'`, "this Mac set to wake")
  console.log("Desk devices: Wake on Studio's row, why gpu-rig can't be woken, and this Mac's own setup")
  clearTimeout(watchdog)
}
