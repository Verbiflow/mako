import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

/** A Chromium to open the desk in: `CHROMIUM_EXECUTABLE`, else Chrome where it's installed. */
function chromium() {
  const path = process.env.CHROMIUM_EXECUTABLE ?? {
    darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    win32: join(process.env.PROGRAMFILES ?? "C:\\Program Files", "Google", "Chrome", "Application", "chrome.exe"),
  }[process.platform] ?? "/usr/bin/chromium"
  if (!existsSync(path)) throw new Error(`No Chromium at ${path}; set CHROMIUM_EXECUTABLE`)
  return path
}

/** Chromium refuses to run as root, as a Linux container's shell does, without its sandbox turned off. */
function rootSandbox() {
  return process.getuid?.() === 0 ? ["--no-sandbox"] : []
}

/**
 * Milliseconds from asking headless Chromium for the desk at `url` to its rail being on the page (`[data-rail-top]`):
 * the desk usable, not only its HTML served. Chromium runs on a profile of its own, removed after.
 */
export async function deskDrawn(url, { timeoutMs = 120_000 } = {}) {
  // Imported here, not above: a fresh checkout has no build of it until the desk it waits for has built the host.
  const { ownProfileChromiumFlags } = await import("@mako/control-runtime/chromium-flags")
  const profile = mkdtempSync(join(tmpdir(), "mako-desk-drawn-"))
  const browser = spawn(chromium(), ["--headless", "--disable-gpu", `--user-data-dir=${profile}`, ...ownProfileChromiumFlags(), ...rootSandbox(), "--remote-debugging-port=0", "about:blank"], { stdio: "ignore" })
  const gone = new Promise((resolve) => browser.once("exit", resolve))
  try {
    let port
    for (const deadline = Date.now() + 60_000; !port && Date.now() < deadline; await delay(50)) {
      try {
        port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]
      } catch {
        // Not written yet.
      }
    }
    if (!port) throw new Error("Chromium didn't open its debugging port within 60 s")
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
    const socket = new WebSocket(pages.find((page) => page.type === "page").webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    let id = 0
    const answers = new Map()
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data)
      answers.get(message.id)?.(message)
      answers.delete(message.id)
    }
    const send = (method, params = {}) => new Promise((resolve) => {
      answers.set(++id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })
    const asked = performance.now()
    await send("Page.navigate", { url })
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await delay(50)) {
      const answer = await send("Runtime.evaluate", { expression: "Boolean(document.querySelector('[data-rail-top]'))", returnByValue: true })
      if (answer.result?.result?.value === true) {
        socket.close()
        return Math.round(performance.now() - asked)
      }
    }
    socket.close()
    throw new Error(`The desk at ${url} drew no rail within ${timeoutMs / 1000} s`)
  } finally {
    browser.kill()
    await gone
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}
