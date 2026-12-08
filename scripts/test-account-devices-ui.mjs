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
 * Settings › Account › Devices and Settings › Account against the production components
 * and the fixture desk. Devices: every device of the account, this Mac first,
 * each with its kind, system, Mako, health (online, quiet since, never
 * connected, needs Mako's update) and how it joined; Remove says what stops
 * before it removes. Add a machine shows the lines to run and turns into the
 * machine that joined as the account says so, with no toast beside it. A rail
 * row on a machine of the person's own wears a server, apart from a Mac's
 * laptop and the cloud. Account: a Mac signed out because its sign-in was used
 * from somewhere else says so; the browsers signed in to the account are named
 * and placed, and signed out one at a time or all, each asked first.
 * Screenshots of each, dark and light, stay in the printed directory, or in
 * the directory given as the first argument.
 */

if (process.versions.electron) {
  void checkWindow().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const args = process.argv.slice(2)
  const portAt = args.indexOf("--port")
  const port = portAt === -1 ? 0 : Number(args.splice(portAt, 2)[1])
  const root = testScratch("mako-account-devices-ui-")
  const evidence = args[0] ? resolve(args[0]) : process.env.MAKO_TEST_EVIDENCE ? join(process.env.MAKO_TEST_EVIDENCE, "account-devices") : root
  await mkdir(evidence, { recursive: true })
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    define: { "import.meta.env.MAKO_MANUAL_RELOAD": "true" },
    plugins: [manualDevUpdates()],
    server: { host: "127.0.0.1", port, strictPort: port !== 0 },
  })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-account-devices-check", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_EVIDENCE: evidence, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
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
  console.log(`UI evidence: ${evidence}`)
}

async function checkWindow() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const evidence = process.env.MAKO_UI_TEST_EVIDENCE
  const base = process.env.MAKO_UI_TEST_URL
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({ width: 1280, height: 1240, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  atSize(window, 1280, 1240)
  const page = window.webContents
  page.debugger.attach("1.3")
  const watchdog = setTimeout(() => {
    console.error("Account devices UI verification exceeded its 240-second limit")
    app.exit(1)
  }, 240_000)
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  const evaluate = (code) => page.executeJavaScript(code)
  const frames = () => evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
  let showToasts = false
  const settle = async () => {
    // The fixture desk's own toasts, such as its deliberately broken plugin, aren't what's shown here, but for the one a step looks at.
    if (!showToasts) await evaluate(`(() => { if (!document.getElementById('hide-toasts')) document.head.insertAdjacentHTML('beforeend', '<style id="hide-toasts">[data-sonner-toaster]{display:none!important}</style>'); return true })()`)
    await evaluate("document.fonts.ready.then(() => true)")
    await evaluate(`Promise.all(document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {}))).then(() => true)`)
    await frames()
  }
  /** The whole window, and a crop around `around` when given. */
  const capture = async (name, around) => {
    // Devices sit under the account's own parts on its page: bring what's captured into the window first.
    if (around) await evaluate(`(() => { const node = ${literal(around)}.map(selector => document.querySelector(selector)).find(Boolean); node?.scrollIntoView({ block: 'nearest' }); return true })()`)
    await settle()
    await writeFile(join(evidence, `${name}.png`), (await capturedPage(page)).toPNG())
    if (!around) return
    const rect = await evaluate(`(() => {
      const nodes = ${literal(around)}.flatMap(selector => [...document.querySelectorAll(selector)])
      if (!nodes.length) return null
      const rects = nodes.map(node => node.getBoundingClientRect())
      const pad = 24
      const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left)) - pad))
      const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top)) - pad))
      return { x, y, width: Math.min(innerWidth - x, Math.ceil(Math.max(...rects.map(r => r.right)) + pad - x)), height: Math.min(innerHeight - y, Math.ceil(Math.max(...rects.map(r => r.bottom)) + pad - y)) }
    })()`)
    if (rect) await writeFile(join(evidence, `${name}-crop.png`), (await capturedPage(page, rect)).toPNG())
  }
  const theme = async (next) => {
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: ${literal(next)}}))`)
    await evaluate(`new Promise(resolve => { const check = () => document.documentElement.classList.contains('light') === ${next === "light"} ? resolve(true) : requestAnimationFrame(check); check() })`)
  }
  const both = async (name, around) => {
    await capture(name, around)
    await theme("light")
    await capture(`${name}-light`, around)
    await theme("dark")
  }
  const until = async (code, label = code) => {
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code))) {
      if (Date.now() > deadline) {
        await capture("failure")
        throw new Error(`UI condition timed out: ${label}`)
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 30))
    }
  }
  const openSettings = async (query, section) => {
    await navigate(window, `${base}?mock${query}`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('.composer-input'))`, "the desk")
    await evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: ${literal(section)} })), true`)
  }
  const openAccount = (query) => openSettings(query, "account")
  const press = (selector) => evaluate(`(() => { const node = document.querySelector(${literal(selector)}); if (!node) throw new Error('Missing ' + ${literal(selector)}); node.click(); return true })()`)
  const DEVICES = '[data-testid="account-devices"]'
  /** A device's row as it reads, by its name. */
  const deviceRow = (name) => evaluate(`(() => { const label = [...document.querySelectorAll('${DEVICES} [data-device-name]')].find((each) => each.textContent === ${literal(name)}); return label ? label.closest('[data-device-row]').innerText.replace(/\\n+/g, '\\n') : null })()`)
  const pressIn = (name, label) => evaluate(`(() => { const row = [...document.querySelectorAll('${DEVICES} [data-device-name]')].find((each) => each.textContent === ${literal(name)}).closest('[data-device-row]'); [...row.querySelectorAll('button')].find((each) => each.innerText.trim() === ${literal(label)}).click(); return true })()`)

  // 1. Settings › Account › Devices: every device of the account, this Mac first, each with its kind, system, Mako, health and how it joined.
  await openSettings("&cloud=signed-in&invited&hold-approval&device-call", "devices")
  await until(`document.querySelectorAll('${DEVICES} [data-device-joined]').length >= 6`, "the devices")
  const lines = await evaluate(`[...document.querySelectorAll('[data-device-joined]')].map((line) => line.textContent)`)
  assert.ok(lines.some((line) => /^Joined .+ from San Francisco, United States, through the browser$/.test(line)), JSON.stringify(lines))
  assert.ok(lines.some((line) => /^Joined .+ from Frankfurt, Germany, with a code you approved$/.test(line)), JSON.stringify(lines))
  const names = await evaluate(`[...document.querySelectorAll('${DEVICES} [data-device-name]')].map((each) => each.textContent)`)
  assert.equal(names[0], "Ada's MacBook Pro", "this Mac first")
  assert.match(await deviceRow("Ada's MacBook Pro"), /^Ada's MacBook Pro\nThis Mac\nMac · macOS 26\.0 · Mako 0\.4\.0\nOnline now/)
  assert.match(await deviceRow("build-box"), /^build-box\nLinux machine · x64 · Ubuntu 24\.04 · Mako 0\.4\.0\nOnline now\nAccept API runs\nJoined .+ from Frankfurt, Germany, with a code you approved/)
  assert.match(await deviceRow("gpu-rig"), /\nLinux machine · x64 · Debian 13 · Mako 0\.4\.0\nQuiet since (?:[A-Z][a-z]{2} \d{1,2}, )?\d{1,2}[:.]\d{2}/)
  assert.match(await deviceRow("nas"), /^nas\nNeeds Mako's update\nLinux machine · arm64 · Alpine 3\.22 · Mako 0\.1\.37\nOnline now/)
  assert.match(await deviceRow("Studio"), /\nMac · macOS 15\.5 · Mako 0\.3\.9\nQuiet since /)
  // What it holds of the account's sign-ins, each one taken back from there with one click.
  assert.match(await deviceRow("Studio"), /\nSigned in to\s+Claude Code ×/)
  assert.match(await deviceRow("ada-terminal"), /\nTerminal · Linux\nNever connected/)
  assert.deepEqual(
    await evaluate(`Object.fromEntries([...document.querySelectorAll('${DEVICES} [data-device-row]')].map((each) => [each.querySelector('[data-device-name]').textContent, each.dataset.deviceFamily]))`),
    { "Ada's MacBook Pro": "mac", "build-box": "machine", "gpu-rig": "machine", nas: "machine", Studio: "mac", "ada-terminal": "terminal" },
    "each kind its own mark"
  )
  // The section's own title says Devices, so the list doesn't say it again: Add a machine stands alone above it.
  assert.match(await evaluate(`document.querySelector('${DEVICES}').innerText`), /^Add a machine\n/)
  assert.equal(await evaluate(`document.querySelector('${DEVICES} [data-devices-note]').textContent`), "Remove signs a device out of your account within seconds, wherever it is. To take its key off your trusted devices while it stays signed in, revoke it under Trusted devices.")
  await both("devices", [DEVICES])
  // "Accept API runs": off by default on each device that runs Mako's host, none on a terminal; one click turns it on.
  const apiRuns = () => evaluate(`Object.fromEntries([...document.querySelectorAll('${DEVICES} [data-device-row]')].map((each) => [each.querySelector('[data-device-name]').textContent, each.querySelector('[data-device-api-runs]')?.dataset.deviceApiRuns ?? null]))`)
  assert.deepEqual(await apiRuns(), { "Ada's MacBook Pro": "off", "build-box": "off", "gpu-rig": "off", nas: "off", Studio: "off", "ada-terminal": null })
  await evaluate(`(() => { const row = [...document.querySelectorAll('${DEVICES} [data-device-name]')].find((each) => each.textContent === 'build-box').closest('[data-device-row]'); row.querySelector('[data-device-api-runs] button').click(); return true })()`)
  await until(`document.querySelector('${DEVICES} [data-device-api-runs="on"]') !== null`, "build-box accepts API runs")
  assert.equal((await apiRuns())["build-box"], "on")

  // Use from elsewhere: this Mac's switch for Threads on other devices and in the cloud, and what they did here, newest
  // first, each from where, which Thread and what, secrets masked, a refusal said.
  const ACCESS = "[data-device-access]"
  await until(`document.querySelectorAll('${ACCESS} [data-device-audit]').length === 4`, "what Threads elsewhere did here")
  assert.match(await evaluate(`document.querySelector('${ACCESS}').innerText.replace(/\\n+/g, '\\n')`), /^Use from elsewhere\nThreads on your other devices and in the cloud can use this Mac\nCommands, files, its network and its browser, under a grant this Mac gives\. Below full access, each call that acts asks you first\. Each use is listed below\./)
  const audit = await evaluate(`[...document.querySelectorAll('${ACCESS} [data-device-audit]')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim())`)
  const when = String.raw`(?:just now|\d+[mhd] ago)`
  assert.match(audit[0], new RegExp(`^${when} Cloud · Checkout flow · 127\\.0\\.0\\.1:5173$`), JSON.stringify(audit))
  assert.match(audit[1], new RegExp(`^${when} Cloud · Checkout flow · read ~/work/shop/fixtures$`), JSON.stringify(audit))
  assert.match(audit[2], new RegExp(`^${when} Cloud · Checkout flow · npm run seed -- --token=\\*\\*\\*$`), JSON.stringify(audit))
  assert.match(audit[3], new RegExp(`^${when} Cloud · Docs · ls ~/Downloads allowed once$`), JSON.stringify(audit))
  assert.equal(await evaluate(`document.querySelector('${ACCESS} [role="switch"]').getAttribute('aria-checked')`), "true")
  await both("device-access", [ACCESS])
  await press(`${ACCESS} [role="switch"]`)
  await until(`document.querySelector('${ACCESS} [role="switch"]').getAttribute('aria-checked') === 'false'`, "the switch off")
  await press(`${ACCESS} [role="switch"]`)
  await until(`document.querySelector('${ACCESS} [role="switch"]').getAttribute('aria-checked') === 'true'`, "the switch on again")

  // Trusted devices: protection, an ask waiting with its three answers, a refused Thread to allow again, another device
  // asking to join (its name unverified; Approve held until six digits and the tick that it's the person's own), and
  // each trusted device's grants with time left and Revoke.
  const GRANTS = "[data-device-grants]"
  await until(`Boolean(document.querySelector('${GRANTS} [data-grant-ask]'))`, "device grants")
  const grantsText = await evaluate(`document.querySelector('${GRANTS}').innerText.replace(/\\s+/g, ' ')`)
  assert.match(grantsText, /Let Docs refresh use this Mac\? A Thread in the cloud wants to run commands here\. Its name was given by Mako's cloud and isn't verified\. Don't allow Allow for this Apex for 30 days Allow for this Thread/)
  assert.match(grantsText, /gpu-rig asks to join your trusted devices Its name is what it says about itself, and isn't verified/)
  assert.match(grantsText, /Never approve a code someone sent you\./)
  assert.match(grantsText, /Scrape the dashboard You revoked its grant\. It isn't asked about again until you allow it\. Allow again/)
  assert.match(grantsText, /Checkout flow · this Thread commands, files, ports, screen and browser · \d+ days left/)
  assert.match(grantsText, /Release captain · Apex and its Fins/)
  // A key whose halves are held apart says where each is, never all of it in the enclave.
  assert.match(await evaluate(`document.querySelector('${GRANTS} [data-device-key]').innerText`), /Held in the Secure Enclave, its post-quantum half in the system keychain\. It signs its own grants/)
  const approve = `[...document.querySelectorAll('${GRANTS} [data-pairing="approving"] button')].find((each) => each.innerText.trim() === 'Approve')`
  assert.equal(await evaluate(`${approve}.disabled`), true, "Approve waits for the code and the tick")
  await both("device-grants", [GRANTS])
  await press(`${GRANTS} [data-grant-ask] button`)
  await until(`!document.querySelector('${GRANTS} [data-grant-ask]')`, "the ask answered")

  // A cloud Thread below full access, one call: the card shows it as it is (secrets masked), its folder and the
  // agent's reason, then its four answers; Always is a setting the person turns off again here.
  const CALL = `${GRANTS} [data-call-ask]`
  const callText = await evaluate(`document.querySelector('${CALL}').innerText.replace(/\\s+/g, ' ')`)
  assert.equal(callText, "Checkout flow wants to run npm run seed -- --token=*** in ~/work/shop “Seed the local database so the checkout test has products.” A Thread in the cloud below full access asks before each call that acts here. Don't allow Always allow Allow for this Thread Allow once")
  await both("device-call-ask", [GRANTS])
  await evaluate(`[...document.querySelectorAll('${CALL} button')].find((each) => each.innerText.trim() === 'Always allow').click()`)
  await until(`!document.querySelector('${CALL}') && Boolean(document.querySelector('${GRANTS} [data-act-always]'))`, "always on, said in Settings")
  await press(`${GRANTS} [data-act-always] button`)
  await until(`!document.querySelector('${GRANTS} [data-act-always]')`, "asking each time again")

  // Remove asks first, and says what stops: the device's sign-in, wherever it is.
  await pressIn("gpu-rig", "Remove")
  await until(`Boolean(document.querySelector('${DEVICES} [data-device-stops]'))`, "the confirmation")
  assert.match(await evaluate(`document.querySelector('${DEVICES} [data-device-stops]').textContent`), /^gpu-rig is signed out within seconds and can't be reached until it joins again\. If this Mac set it up, Mako comes off it too, and Mako's sign-ins, keys and settings there are deleted\. Its Threads' history stays\.$/)
  await both("device-remove-confirm", [DEVICES])
  await pressIn("gpu-rig", "Remove")
  await until(`![...document.querySelectorAll('${DEVICES} [data-device-name]')].some((each) => each.textContent === 'gpu-rig')`, "the device removed")

  // Add a machine on a Mac: Over SSH first, one field. A key the machine refuses stops at reaching it, with the line
  // that adds the key; a machine that takes it is set up up to its approval, which shows the code, and joins once the
  // person approves it on the page.
  await press(`${DEVICES} [data-add-machine]`)
  await until(`Boolean(document.querySelector('[data-add-machine-sheet] [data-machine-ssh]'))`, "Add a machine, over SSH")
  const pressWay = (label) => evaluate(`([...document.querySelectorAll('[data-add-machine-sheet] button')].find((each) => each.innerText.trim() === ${literal(label)}).click(), true)`)
  const typeTarget = (value) =>
    evaluate(`(() => { const input = document.querySelector('[data-machine-ssh-target]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${literal(value)}); input.dispatchEvent(new Event('input', { bubbles: true })); return true })()`)
  const setUp = () => evaluate(`(document.querySelector('[data-machine-ssh] form').requestSubmit(), true)`)
  await both("add-machine-ssh", ["[data-machine-sheet]"])
  await typeTarget("denied@build-2")
  await setUp()
  await until(`document.querySelector('[data-machine-ssh-failed]')?.dataset.machineSshFailed === 'ssh-key'`, "the refused key")
  assert.match(await evaluate(`document.querySelector('[data-machine-ssh-failed]').innerText`), /^denied@build-2 didn't accept this Mac's SSH key\.\n+Adds this Mac's key there\. It asks for the machine's password once\. Run it in Terminal, then Try again\.\n+ssh-copy-id denied@build-2\n+Copy$/)
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-machine-ssh] button')].some((each) => each.innerText.trim() === 'Try again')`), true, "the one way on: run the line, then try again")
  await both("add-machine-ssh-key", ["[data-machine-sheet]"])
  await typeTarget("ada@build-2")
  await setUp()
  await until(`Boolean(document.querySelector('[data-machine-ssh-approve]'))`, "the approval")
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-machine-ssh-step]')].map((each) => each.dataset.machineSshStep + ':' + each.dataset.state)`), ["reach:done", "send:done", "install:done", "approve:working", "start:later"])
  assert.equal(await evaluate(`document.querySelector('[data-machine-ssh-approve] code').textContent`), "BCDF-GHJK")
  await both("add-machine-ssh-approve", ["[data-machine-sheet]"])
  await evaluate(`(globalThis.makoMockAccount.approve(), true)`)
  await until(`Boolean(document.querySelector('[data-machine-joined]'))`, "the machine set up over SSH, joined")
  assert.match(await evaluate(`document.querySelector('[data-machine-sheet]').innerText`), /^build-2 joined/)
  await evaluate(`([...document.querySelectorAll('[data-machine-sheet] button')].find((each) => each.innerText.trim() === 'Done').click(), true)`)
  await until(`!document.querySelector('[data-machine-sheet]')`, "the sheet closed")

  // Add a machine by hand: the lines the guide gives, for the host and for a container, and what happens next.
  await press(`${DEVICES} [data-add-machine]`)
  await until(`Boolean(document.querySelector('[data-add-machine-sheet]'))`, "Add a machine")
  await pressWay("Mako's host")
  await until(`Boolean(document.querySelector('[data-machine-command]'))`, "the host's lines")
  const commands = () => evaluate(`[...document.querySelectorAll('[data-machine-command] pre')].map((each) => each.textContent)`)
  assert.deepEqual(await commands(), ["mako-host join --cloud http://127.0.0.1:8787", "mako-host"])
  assert.match(await evaluate(`document.querySelector('[data-add-machine-sheet]').innerText`), /watch and steer its Threads, and start new ones there[\s\S]*It prints a page and a code[\s\S]*approve it only once the code matches the machine in front of you[\s\S]*Never approve a code someone sent you[\s\S]*Waiting for a machine to join\s+Close$/)
  assert.equal(await evaluate(`document.querySelector('[data-machine-waiting]').dataset.machineWaiting`), "waiting")
  await both("add-machine", ["[data-machine-sheet]"])
  await evaluate(`([...document.querySelectorAll('[data-add-machine-sheet] button')].find((each) => each.innerText.trim() === 'Docker').click(), true)`)
  await until(`document.querySelector('[data-machine-command] pre').textContent.startsWith('docker run')`, "the container's lines")
  assert.deepEqual(await commands(), ["docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device.apparmor | \\\n  sudo sh -c 'tee /etc/apparmor.d/mako-device | apparmor_parser -r'", "docker run --rm --entrypoint cat mako-device /usr/local/share/mako/device-seccomp.json | \\\n  docker run -d --init --name mako-device -v mako-device:/data \\\n  --security-opt seccomp=/dev/stdin --security-opt apparmor=mako-device \\\n  -e MAKO_CLOUD_URL=http://127.0.0.1:8787 mako-device", "docker logs -f mako-device"])
  // The container's long line wraps inside its box: nothing of it lies under Copy or past the edge.
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-machine-command] pre')].every((line) => line.scrollWidth <= line.clientWidth)`), true, "no line is cut")
  await both("add-machine-docker", ["[data-machine-sheet]"])

  // A machine joins while the sheet waits: the sheet says so as the account does, and no toast says it again.
  await evaluate(`(globalThis.makoMockAccount.join("render-box"), true)`)
  await until(`Boolean(document.querySelector('[data-machine-joined]'))`, "the joined machine")
  assert.match(await evaluate(`document.querySelector('[data-machine-sheet]').innerText`), /^render-box joined[\s\S]*render-box is a device of your account[\s\S]*A machine on Linux x64 · Ubuntu 24\.04, from Frankfurt, Germany, with a code you approved\. It's in your devices now\./)
  assert.equal(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].some((toast) => toast.innerText.includes('joined your account'))`), false, "the sheet says it, not a toast as well")
  await both("add-machine-joined", ["[data-machine-sheet]"])
  await evaluate(`([...document.querySelectorAll('[data-machine-sheet] button')].find((each) => each.innerText.trim() === 'Done').click(), true)`)
  await until(`!document.querySelector('[data-machine-sheet]') && [...document.querySelectorAll('${DEVICES} [data-device-name]')].some((each) => each.textContent === 'render-box')`, "the machine in the list")
  assert.match(await deviceRow("render-box"), /^render-box\nLinux machine · x64 · Ubuntu 24\.04 · Mako 0\.4\.0\nOnline now/)
  await both("devices-after-join", [DEVICES])

  // No machine comes: past a code's life the sheet stops saying it waits, and says how to try again.
  await openSettings("&cloud=signed-in&invited", "devices")
  await until(`document.querySelectorAll('${DEVICES} [data-device-joined]').length >= 6`, "the devices again")
  await press(`${DEVICES} [data-add-machine]`)
  await until(`Boolean(document.querySelector('[data-add-machine-sheet]'))`, "Add a machine")
  await pressWay("Mako's host")
  await until(`document.querySelector('[data-machine-waiting]')?.dataset.machineWaiting === 'waiting'`, "the wait")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-machine-waiting] .shimmer-text'))`), true, "it shimmers while a code can still be confirmed")
  await evaluate(`(globalThis.makoMockAccount.lapse(), true)`)
  await until(`document.querySelector('[data-machine-waiting]')?.dataset.machineWaiting === 'lapsed'`, "the wait given up")
  assert.equal(await evaluate(`document.querySelector('[data-machine-waiting]').textContent`), "No machine yet. A code lasts 10 minutes, so run the join line again for a new one.")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-machine-sheet] .shimmer-text'))`), false, "nothing shimmers once nothing is on its way")
  await both("add-machine-no-machine", ["[data-machine-sheet]"])
  await evaluate(`([...document.querySelectorAll('[data-add-machine-sheet] button')].find((each) => each.innerText.trim() === 'Docker').click(), true)`)
  // In a container the code's end stopped it, and its name is taken: the words name the line that starts it again,
  // never the run line above, which can't run twice. The host's words stay.
  await until(`document.querySelector('[data-machine-command] pre').textContent.includes('mako-device')`, "the container's lines, the wait given up")
  assert.equal(await evaluate(`document.querySelector('[data-machine-waiting]').textContent`), "No machine yet. A code lasts 10 minutes, so run docker start mako-device for a new one.")
  assert.equal(await evaluate(`document.querySelector('[data-machine-waiting] code').textContent`), "docker start mako-device", "set as a line to run")
  assert.match((await commands())[1], /--name mako-device /, "the container it starts is the one the run line named")
  await both("add-machine-no-machine-docker", ["[data-machine-sheet]"])

  // A machine that joins late still turns the sheet into what joined. Removing it fails: said in the sheet, where
  // Remove was pressed, with the machine still there, and not behind it.
  await evaluate(`(globalThis.makoMockAccount.join("render-box"), true)`)
  await until(`Boolean(document.querySelector('[data-machine-joined]'))`, "the late machine")
  await evaluate(`(globalThis.makoMockAccount.failRemovals(true), true)`)
  const pressInSheet = (label) => evaluate(`([...document.querySelectorAll('[data-machine-sheet] button')].find((each) => each.innerText.trim() === ${literal(label)}).click(), true)`)
  await pressInSheet("Not yours? Remove")
  await until(`Boolean(document.querySelector('[data-machine-sheet] [data-machine-remove-failed]'))`, "the failed removal, in the sheet")
  assert.equal(await evaluate(`document.querySelector('[data-machine-remove-failed]').textContent`), "render-box is still on your account: Mako Cloud couldn't be reached. Try again in a moment.")
  assert.equal(await evaluate(`Boolean(document.querySelector('[data-machine-joined]'))`), true, "the sheet still shows what joined")
  assert.equal(await evaluate(`Boolean(document.querySelector('${DEVICES} [data-device-remove-failed]'))`), false, "and the failure isn't said behind it as well")
  await both("add-machine-remove-failed", ["[data-machine-sheet]"])
  await evaluate(`(globalThis.makoMockAccount.failRemovals(false), true)`)
  await pressInSheet("Not yours? Remove")
  await until(`!document.querySelector('[data-machine-sheet]') && ![...document.querySelectorAll('${DEVICES} [data-device-name]')].some((each) => each.textContent === 'render-box')`, "the machine removed")

  // This Mac alone: nothing to remove, so the line under the list says what a machine is for.
  await openSettings("&cloud=signed-in&invited&devices=one", "devices")
  await until(`document.querySelectorAll('${DEVICES} [data-device-name]').length === 1`, "this Mac alone")
  assert.equal(await evaluate(`document.querySelector('${DEVICES} [data-devices-note]').textContent`), "Add a machine of your own, and Threads can run there while you watch and steer them from here.")
  await both("devices-one", [DEVICES])

  // A rail row on a machine of the person's own wears a server: a Mac's a laptop, the cloud's a cloud.
  {
    await navigate(window, `${base}?mock&cloud=signed-in&invited&events&app=rail`)
    await evaluate(`import('/src/state/prefs.ts').then(({prefsStore}) => prefsStore.set({railGrouping: 'project', railWidth: 300, theme: 'dark'}))`)
    await until(`Boolean(document.querySelector('[data-thread-row]')) && Boolean(globalThis.makoMockHost)`, "the rail and the fixture's host")
    const now = Date.now()
    const listed = (id, title, elsewhere, extra) => ({
      session: { id, harness: "codex", cwd: "/Users/you/api", title, status: "ready", connection: "hibernated", modes: [], currentMode: null, configOptions: [] },
      revision: 0,
      createdAt: now - 20 * 60_000,
      movedAt: now - 4 * 60_000,
      elsewhere,
      ...extra,
    })
    await evaluate(`(globalThis.makoMockHost.emit(${literal({
      type: "live-listed",
      summaries: [
        listed("7a1c3e5f-2b4d-4f6a-8c0e-1a3b5c7d9e01", "Rebuild the search index", "build-box", { elsewhereKind: "runtime" }),
        listed("7a1c3e5f-2b4d-4f6a-8c0e-1a3b5c7d9e02", "Bisect the upload timeout", "Studio", { elsewhereKind: "desktop" }),
        listed("7a1c3e5f-2b4d-4f6a-8c0e-1a3b5c7d9e03", "Reproduce the flaky upload", "a cloud machine", {}),
      ],
    })}), true)`)
    const mark = (title) => evaluate(`(() => { const row = [...document.querySelectorAll('[data-thread-row]')].find((each) => each.innerText.includes(${literal(title)})); return row ? { place: row.querySelector('[data-elsewhere]')?.dataset.elsewhere ?? null, tip: row.dataset.tip ?? null } : null })()`)
    await until(`[...document.querySelectorAll('[data-thread-row]')].some((each) => each.innerText.includes('Rebuild the search index'))`, "the machine's row")
    assert.deepEqual(await mark("Rebuild the search index"), { place: "machine", tip: "Rebuild the search index\non build-box" })
    assert.equal((await mark("Bisect the upload timeout")).place, "device")
    assert.equal((await mark("Reproduce the flaky upload")).place, "cloud")
    await evaluate(`([...document.querySelectorAll('[data-thread-row]')].filter((each) => /Rebuild the search index|Bisect the upload timeout|Reproduce the flaky upload/.test(each.innerText)).forEach((each) => each.setAttribute('data-place-row', '')), true)`)
    await both("rail-machine", ["[data-place-row]"])

    // Opened, its composer says where it runs: the machine's name under the same server, which opens where it can move.
    await evaluate(`([...document.querySelectorAll('[data-thread-row]')].find((each) => each.innerText.includes('Rebuild the search index')).click(), true)`)
    await until(`Boolean(document.querySelector('[data-run-place="device"]'))`, "the open Thread's place")
    // Its name folds away in a narrow composer, so it's read as written, and from the chip's tip.
    assert.equal(await evaluate(`document.querySelector('[data-run-place="device"]').textContent.trim()`), "build-box")
    assert.equal(await evaluate(`document.querySelector('[data-run-place="device"]').title`), "Runs on build-box")
    assert.equal(await evaluate(`document.querySelector('[data-run-place="device"] [data-place]').dataset.place`), "machine")
    assert.equal(await evaluate(`document.querySelector('[data-run-place="device"]').tagName`), "BUTTON", "it says where, and offers its moves (test-thread-move-ui.mjs)")
    await both("thread-machine", ['[data-run-place="device"]', "[data-place-row]"])
  }

  // Account no longer lists the devices: they're Settings › Account › Devices.
  await openAccount("&cloud=signed-in&invited")

  // 2. The browsers signed in to the account: named, where each signed in and was last used, signed out when asked twice.
  await until(`document.querySelectorAll('[data-browser-name]').length === 3`, "the browsers")
  const browsers = () => evaluate(`[...document.querySelectorAll('[data-browser-name]')].map((name) => name.closest('.flex.items-center.gap-3').innerText.replace(/\\n+/g, '\\n'))`)
  const rows = await browsers()
  assert.match(rows[0], /^Chrome on macOS\nUsed now from San Francisco, United States\nSigned in .+ from San Francisco, United States, with GitHub/, rows[0])
  assert.match(rows[2], /^Firefox on Windows\nLast used 3 ?h(?:r|ours?)? ago from Osaka, Japan\nSigned in .+ from Tokyo, Japan, with GitHub/, rows[2])
  await evaluate(`document.querySelector('[data-testid="account-browsers"]').scrollIntoView({ block: 'center' }), true`)
  await both("browsers", ['[data-testid="account-browsers"]'])
  const click = (scope, label) => evaluate(`(() => { const button = [...document.querySelectorAll('${scope} button')].find((each) => each.innerText.trim() === ${literal(label)}); button.click(); return true })()`)
  await evaluate(`(() => { const row = [...document.querySelectorAll('[data-testid="account-browsers"] .flex.items-center.gap-3')].find((each) => each.innerText.startsWith('Firefox')); row.setAttribute('data-firefox', ''); return true })()`)
  await click("[data-firefox]", "Sign out")
  await until(`document.querySelector('[data-firefox]').innerText.includes('It will be signed out at once')`, "the confirmation")
  await both("browser-confirm", ['[data-testid="account-browsers"]'])
  await click("[data-firefox]", "Sign out")
  await until(`!document.querySelector('[data-firefox]') && document.querySelectorAll('[data-browser-name]').length === 2`, "one signed out")
  await click('[data-testid="account-browsers"]', "Sign out all")
  await until(`document.querySelectorAll('[data-testid="account-browsers"] .text-caution').length === 2`, "every row says it goes")
  await both("browsers-confirm-all", ['[data-testid="account-browsers"]'])
  await click('[data-testid="account-browsers"]', "Sign out 2 browsers")
  await until(`document.querySelector('[data-testid="account-browsers"]').innerText.includes('No browser is signed in to your account.')`, "none left")
  await both("browsers-none", ['[data-testid="account-browsers"]'])

  // 3. Signed out because the sign-in was used from somewhere else: said, with Sign in.
  await openAccount("&cloud=reused")
  await until(`document.body.innerText.includes('used from somewhere else')`, "the reused notice")
  assert.match(await evaluate(`document.querySelector('[role="dialog"] main').innerText`), /This Mac was signed out[\s\S]*used from somewhere else[\s\S]*Sign in/)
  await both("signed-out-reused", ['[role="dialog"] main'])
  // 4. A device joins while this Mac is open: said at once, with Remove.
  await navigate(window, `${base}?mock&cloud=signed-in&invited&plugins=none`)
  await until(`Boolean(document.querySelector('.composer-input'))`, "the joined device's desk")
  await until("import('/src/state/session.ts').then(({store}) => store.get().phase === 'ready')", "the subscribed desk")
  await evaluate("window.makoMockAccount.join(), true")
  // Other fixture toasts can precede this one; wait for and read the same device's alert.
  const joinedToast = `[...document.querySelectorAll('[data-sonner-toast]')].find((node) => node.querySelector('[data-title]')?.textContent === 'render-box joined your account')`
  await until(`(${joinedToast})?.getAttribute('data-front') === 'true'`, "the joined alert at the front")
  const alert = await evaluate(`(() => { const node = ${joinedToast}; node.setAttribute('data-device-joined-toast', ''); return node.innerText })()`)
  await writeFile(join(evidence, "joined-toasts.json"), JSON.stringify(await evaluate(`[...document.querySelectorAll('[data-sonner-toast]')].map(node => ({ joined: node.hasAttribute('data-device-joined-toast'), words: node.innerText }))`), null, 2))
  assert.match(alert, /A machine on Linux x64 · Ubuntu 24\.04, from Frankfurt, Germany, with a code you approved\. If it isn't yours, remove it\./)
  assert.match(alert, /Remove/)
  showToasts = true
  await both("device-joined", ['[data-device-joined-toast]'])

  // The product's account handler can hear an event before React's Toaster
  // subscribes. Sonner must retain it; this isn't the fixture's pre-desk timer.
  await navigate(window, `${new URL("scripts/account-toast-browser.html", base).href}?cloud=signed-in&invited`)
  await until("typeof window.mountAccountToast === 'function'", "the pre-mount toast fixture")
  await evaluate("window.makoMockAccount.join('before-mount'), true")
  assert.equal(await evaluate("Boolean(document.querySelector('[data-sonner-toaster]'))"), false, "the event precedes the Toaster")
  await evaluate("window.mountAccountToast(), true")
  await until("[...document.querySelectorAll('[data-sonner-toast]')].some(node => node.querySelector('[data-title]')?.textContent === 'before-mount joined your account')", "the retained pre-mount alert")
  assert.match(await evaluate("document.querySelector('[data-sonner-toast]').innerText"), /before-mount joined your account[\s\S]*Remove/)
  console.log("Account event before Toaster mount: retained with Remove")
  console.log("Account devices UI: every device with its kind, health and joining, removal asked with what stops, a machine added and said as it joins, a machine's rail row marked, the browsers named, placed and signed out one or all, a reused sign-in's sign-out said, a device that joins said at once")
  clearTimeout(watchdog)
  app.exit(0)
}
