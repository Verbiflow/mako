import { spawn } from "node:child_process"
import { createRequire } from "node:module"
import { rendererDeath, watchConsole } from "./test-window.mjs"

/**
 * Every way an Electron UI check can end says why. A check that ran past
 * its time, a rejection or exception nothing caught, a renderer that went
 * away or a page that didn't load each print the cause and the step it was
 * on before the process exits 1; the launching process prints how its
 * Electron child ended when that wasn't 0. A watchdog that called
 * `app.exit(1)` alone once ended `test:rail-ui` with no word of why.
 */
export function guardElectronCheck({ app, page, name, ms }) {
  let step = "starting"
  let since = Date.now()
  let failed = false
  const fail = (cause) => {
    if (failed) return
    failed = true
    // How long it had been on the step: a step that hung reads apart from a slow run that reached it late.
    console.error(`${name} failed at "${step}", ${Math.round((Date.now() - since) / 1000)} s into it: ${cause}`)
    app.exit(1)
  }
  const timer = setTimeout(() => fail(`it ran past ${Math.round(ms / 1000)} s`), ms)
  process.on("unhandledRejection", (reason) => fail(`an unhandled rejection: ${described(reason)}`))
  process.on("uncaughtException", (error) => fail(`an uncaught exception: ${described(error)}`))
  // Said with what the renderer left: its last console lines and the machine's memory (`rendererDeath`).
  const contents = page.webContents ?? page
  watchConsole(contents)
  page.on("render-process-gone", (_event, details) => {
    rendererDeath(contents, details).then(fail, () => fail(`the page's renderer died (${details.reason}, exit code ${details.exitCode})`))
  })
  // -3 is a navigation the check itself replaced with the next one.
  page.on("did-fail-load", (_event, code, description, url, mainFrame) => {
    if (mainFrame && code !== -3) fail(`the page didn't load: ${description} (${code}) ${url}`)
  })
  return {
    /** The step under way, named in any failure. */
    at(next) {
      if (next !== step) since = Date.now()
      step = next
    },
    fail,
    done() {
      clearTimeout(timer)
    },
  }
}

/** The launching side: how the Electron child ended, said when it wasn't 0, as the exit code to keep. */
export function electronExit(name, code, signal) {
  if (code === 0) return 0
  console.error(`${name}: its Electron process ${signal ? `was stopped by ${signal}` : `exited with code ${code}`}`)
  return code || 1
}

function described(value) {
  return value instanceof Error ? value.stack ?? value.message : String(value)
}

/**
 * Launch an Electron check under a deadline the launching side keeps. The
 * watchdog in `guardElectronCheck` lives inside Electron, so an Electron that
 * stalls before it runs our code never fires it; a SIGTERM to the
 * `node_modules/.bin/electron` shim alone left such a stall running, and an
 * update's machine check waited out its whole 20 minutes. The Electron binary
 * runs in its own process group: past `ms` the group gets SIGTERM, then
 * SIGKILL, and the check exits 1 saying so.
 */
export async function runElectronCheck(name, args, { env, ms }) {
  // Inside Electron, "electron" is its API; here, beside it, the binary's path.
  const binary = createRequire(import.meta.url)("electron")
  const child = spawn(binary, args, { env, stdio: "inherit", detached: true })
  const signal = (kind) => {
    try { process.kill(-child.pid, kind) } catch {}
  }
  let late = false
  const timer = setTimeout(() => {
    late = true
    console.error(`${name}: Electron didn't finish within ${Math.round(ms / 1000)} s; stopping it`)
    signal("SIGTERM")
    setTimeout(() => signal("SIGKILL"), 5_000).unref()
  }, ms)
  const parted = () => signal("SIGKILL")
  process.once("exit", parted)
  try {
    const [code, ended] = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code, ended) => resolve([code, ended]))
    })
    return late ? 1 : electronExit(name, code, ended)
  } finally {
    clearTimeout(timer)
    process.off("exit", parted)
  }
}
