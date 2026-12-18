import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { BrowserService } from "@mako/control-runtime/browser"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"
import { MACHINE_BROWSER_ID, MachineBrowser, writeMachineCaptureExtension } from "@mako/control-runtime/desktop"

/**
 * A machine's own Chromium: nothing runs until an agent connects, concurrent connects start one process, a stale
 * DevTools port file is ignored, it starts again after it exits, a start that fails says why and the next connect
 * tries again, it is preferred until someone chooses, and closing stops it.
 */
const root = await mkdtemp(join(tmpdir(), "mako-machine-browser-"))
const log = join(root, "launches.jsonl")
const executable = resolve("scripts/fixtures/fake-chromium.mjs")
await chmod(executable, 0o755)
process.env.FAKE_CHROMIUM_LOG = log
const launches = async (): Promise<{ pid: number; args: string[] }[]> =>
  existsSync(log) ? (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line)) : []
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const until = async (condition: () => boolean | Promise<boolean>, what: string) => {
  for (const deadline = Date.now() + 5000; Date.now() < deadline; await delay(10)) if (await condition()) return
  assert.fail(`timed out waiting until ${what}`)
}

const profile = join(root, "profile")
await mkdir(profile)
await writeFile(join(profile, "DevToolsActivePort"), "1\n/devtools/browser/stale\n")
const machine = new MachineBrowser({ executable, profile })
const browser = new BrowserService(() => [machine.definition], {
  preferencePath: join(root, "preference.json"),
  defaultBrowser: MACHINE_BROWSER_ID,
})
const statuses = await browser.refresh()
assert.deepEqual(statuses.map(({ id, preferred, connection }) => ({ id, preferred, status: connection.status })), [
  { id: MACHINE_BROWSER_ID, preferred: true, status: "disconnected" },
])
assert.equal((await launches()).length, 0, "nothing runs until an agent connects")

await Promise.all([browser.connect(MACHINE_BROWSER_ID), browser.connect(MACHINE_BROWSER_ID)])
const [first] = await launches()
assert.equal((await launches()).length, 1, "concurrent connects start one Chromium")
assert.ok(first!.args.includes("--headless"))
assert.ok(first!.args.includes(`--user-data-dir=${profile}`))
assert.ok(first!.args.includes("--remote-debugging-port=0"))
assert.ok(!first!.args.includes("--no-sandbox"), "the sandbox stays on unless the machine can't give it")
// Its own profile never reaches the operating system's keychain: a dialog for "Chromium Safe Storage" stalls its
// navigations until the person answers it.
assert.deepEqual(ownProfileChromiumFlags("darwin"), ["--use-mock-keychain"])
assert.deepEqual(ownProfileChromiumFlags("linux"), ["--password-store=basic"])
assert.deepEqual(ownProfileChromiumFlags("win32"), [])
for (const flag of ownProfileChromiumFlags()) assert.ok(first!.args.includes(flag), `a headless launch passes ${flag}`)
assert.ok(!existsSync(join(profile, "DevToolsActivePort")), "a killed Chromium's port file is never read")
assert.equal(browser.status()[0]!.connection.status, "connected")

process.kill(first!.pid, "SIGKILL")
await until(() => browser.status()[0]!.connection.status === "disconnected", "the connection notices Chromium exited")
await browser.connect(MACHINE_BROWSER_ID)
const relaunched = await launches()
assert.equal(relaunched.length, 2, "the next connect starts it again")
assert.notEqual(relaunched[1]!.pid, first!.pid)

// Its DevTools gone while its process lingers, as a killed Chromium's socket closes before its exit is heard: the next
// connect isn't handed the port nobody listens on (ECONNREFUSED), it starts Chromium again and ends the old one.
process.kill(relaunched[1]!.pid, "SIGUSR1")
await until(() => browser.status()[0]!.connection.status === "disconnected", "the connection notices DevTools went")
await browser.connect(MACHINE_BROWSER_ID)
const replaced = await launches()
assert.equal(replaced.length, 3, "a connect to an endpoint nobody takes starts Chromium again")
assert.equal(browser.status()[0]!.connection.status, "connected")
await until(() => !alive(relaunched[1]!.pid), "the Chromium whose DevTools went is ended")

machine.close()
await until(() => !alive(replaced[2]!.pid), "closing stops Chromium")
await assert.rejects(machine.definition.endpoint(), /shutting down/)
browser.close()

process.env.FAKE_CHROMIUM_MODE = "fail"
const failing = new MachineBrowser({ executable, profile: join(root, "failing") })
await assert.rejects(failing.definition.endpoint(), /can't start its sandbox: this machine refuses to create user namespaces/)
await assert.rejects(failing.definition.endpoint(), /refuses to create user namespaces/)
assert.equal((await launches()).length, 5, "a failed start isn't remembered: the next connect tries again")
failing.close()
delete process.env.FAKE_CHROMIUM_MODE

const unsandboxed = new MachineBrowser({ executable, profile: join(root, "root"), sandbox: false })
await unsandboxed.definition.endpoint()
assert.ok((await launches()).at(-1)!.args.includes("--no-sandbox"), "a host running as root runs Chromium without its sandbox, which refuses root")
unsandboxed.close()

// On a desktop made for the machine's agents: headed, maximized from the top-left corner, its pages never throttled
// behind another window, and WebGL drawn by SwiftShader as headless draws it. Headless keeps none of those flags.
const headed = new MachineBrowser({ executable, profile: join(root, "headed"), headed: () => true })
await headed.definition.endpoint()
const headedFlags = (await launches()).at(-1)!.args
assert.equal(headed.definition.foreground, true, "its tabs open in front on the agents' display")
assert.equal(machine.definition.foreground, undefined, "a headless one's open behind, as asked")
assert.ok(!headedFlags.includes("--headless"), `a headed launch isn't headless: ${headedFlags.join(" ")}`)
for (const flag of ["--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-background-timer-throttling", "--enable-unsafe-swiftshader", "--start-maximized", "--window-position=0,0", ...ownProfileChromiumFlags()])
  assert.ok(headedFlags.includes(flag), `the headed launch has ${flag}: ${headedFlags.join(" ")}`)
assert.ok(!first!.args.includes("--start-maximized") && !first!.args.includes("--disable-renderer-backgrounding"), "a headless launch has no window flags")
headed.close()

// A desktop that starts after the browser did (a cloud machine's, at its agents' first computer use): read at each
// launch, so the running one stays headless and the next is headed, its tabs in front from then on.
let desktopUp = false
const later = new MachineBrowser({ executable, profile: join(root, "later"), headed: () => desktopUp })
await later.definition.endpoint()
assert.ok((await launches()).at(-1)!.args.includes("--headless"), "headless before the desktop")
assert.equal(later.definition.foreground, undefined)
desktopUp = true
assert.equal(later.definition.foreground, true, "in front once the desktop runs")
later.close()
const laterHeaded = new MachineBrowser({ executable, profile: join(root, "later"), headed: () => desktopUp })
await laterHeaded.definition.endpoint()
assert.ok(!(await launches()).at(-1)!.args.includes("--headless"), "headed at its next launch")
laterHeaded.close()

// The capture extension, written before the launch and named by its flags: allowlisted, so its tab capture needs no
// gesture, and the only extension loaded. Its id is the one Chromium derives from the key in its manifest.
const capture = join(root, "capture")
const capturing = new MachineBrowser({
  executable,
  profile: join(root, "capturing"),
  captureExtension: () => writeMachineCaptureExtension(capture, "/* page */"),
})
await capturing.definition.endpoint()
const flags = (await launches()).at(-1)!.args
const manifest = JSON.parse(await readFile(join(capture, "manifest.json"), "utf8"))
const { createHash } = await import("node:crypto")
const id = Array.from(createHash("sha256").update(Buffer.from(manifest.key, "base64")).digest("hex").slice(0, 32), (digit) => String.fromCharCode(97 + parseInt(digit, 16))).join("")
for (const flag of [`--load-extension=${capture}`, `--disable-extensions-except=${capture}`, `--allowlisted-extension-id=${id}`])
  assert.ok(flags.includes(flag), `the launch has ${flag}: ${flags.join(" ")}`)
assert.equal(await readFile(join(capture, "capture.js"), "utf8"), "/* page */")
assert.deepEqual(manifest.permissions.sort(), ["debugger", "offscreen", "tabCapture"])
capturing.close()

// Over the DevTools pipe, as on Windows, where Google Chrome ignores --load-extension: the extension is loaded with
// Extensions.loadUnpacked before the endpoint is handed out, and allowlisted by its flag.
process.env.FAKE_CHROMIUM_PIPE_LOG = join(root, "pipe.jsonl")
const piped = new MachineBrowser({
  executable,
  profile: join(root, "piped"),
  extensionLoading: "pipe",
  captureExtension: () => writeMachineCaptureExtension(capture, "/* page */"),
})
await piped.definition.endpoint()
const pipedFlags = (await launches()).at(-1)!.args
for (const flag of ["--remote-debugging-pipe", "--enable-unsafe-extension-debugging", `--allowlisted-extension-id=${id}`])
  assert.ok(pipedFlags.includes(flag), `the piped launch has ${flag}: ${pipedFlags.join(" ")}`)
assert.ok(!pipedFlags.some((flag) => flag.startsWith("--load-extension")), "the piped launch doesn't name the extension by flag")
assert.deepEqual(JSON.parse(await readFile(join(root, "pipe.jsonl"), "utf8")), { id: 1, method: "Extensions.loadUnpacked", params: { path: capture } })
piped.close()
delete process.env.FAKE_CHROMIUM_PIPE_LOG

await rm(root, { recursive: true, force: true })
console.log(
  "Machine browser: nothing runs until a connect, one launch for concurrent connects, stale port file ignored, relaunch after exit, a refused endpoint started again, a refused sandbox explained and retried, headed and unthrottled on the agents' desktop, preferred by default, closing stops it, the capture extension loaded and allowlisted by flag and over the DevTools pipe passed"
)
