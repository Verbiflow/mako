import electron from "electron"
import { build } from "esbuild"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { copyFile, mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { startWebHost } from "@mako/host/transport/server"
import { runtimeLocation } from "@mako/host/transport/service"
import { z } from "zod"
import { testScratch } from "./lib/test-scratch.mjs"

const root = testScratch("mako-desktop-crashes-")
await symlink(resolve("node_modules"), join(root, "node_modules"))
await copyFile(resolve("dist-electron/preload.cjs"), join(root, "preload.cjs"))
await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-crash-fixture", version: "0.0.1", type: "module", main: "check.mjs" }))
await build({ entryPoints: ["scripts/desktop-crash-check.ts"], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(root, "check.mjs") })
const dataRoot = join(root, "profile")
const location = runtimeLocation(dataRoot)
await mkdir(location.directory, { recursive: true, mode: 0o700 })
const forwarded = []
const startHost = () => startWebHost(location.socket, async (channel) => {
  forwarded.push(channel)
  return "{}"
}, async () => new Response(null, { status: 404 }), undefined, {
  protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: ["mako:boot"],
})
let host = await startHost()
/** Once the check asks, a page loads as the desk does: it listens only once it has loaded, then boots. */
let servesBootingDesk = false
/** The check's verdict, "passed" or "failed", posted before its app.exit. */
let report
const reported = new Promise((resolve) => { report = resolve })
const page = createServer((request, response) => {
  void (async () => {
    if (request.method === "POST" && request.url === "/verdict") {
      let verdict = ""
      for await (const chunk of request) verdict += chunk
      report(verdict)
      response.end("heard")
    } else if (request.method === "POST" && request.url === "/offline") {
      host.close()
      response.end("offline")
    } else if (request.method === "POST" && request.url === "/online") {
      host = await startHost()
      response.end("online")
    } else if (request.method === "POST" && request.url === "/complete") {
      for (let run = 0; run < 20; run++) {
        for (const status of ["running", "ready"])
          host.event({ type: "live-session", session: { id: "fixture", harness: "fixture", cwd: root, status, modes: [], currentMode: null, configOptions: [] } })
      }
      response.end("completed")
    } else if (request.method === "POST" && request.url === "/booting-desk") {
      servesBootingDesk = true
      response.end("booting-desk")
    } else if (request.url === "/status") {
      response.end(JSON.stringify({ clients: host.clients(), windows: host.windows(), forwarded }))
    } else if (servesBootingDesk) response.end(`<!doctype html><title>Loading</title><script>
      window.kept = [];
      setTimeout(() => {
        window.mako.onEvent(event => {
          if (event.type === 'app-shutdown') void window.mako.acknowledgeShutdown(event.requestId).then(() => window.kept.push(event.requestId));
        });
        void window.mako.boot().then(() => { document.title = 'Desk' });
      }, 600);
    </script>`)
    else response.end(`<!doctype html><title>Crash fixture</title><script>
      window.finished = 0;
      window.mako.onEvent(event => {
        if (event.type === 'live-session' && event.session.status === 'ready') window.finished++;
      });
      document.title = 'Ready';
    </script>`)
  })().catch((error) => { response.writeHead(500).end(String(error)) })
})
page.listen(0, "127.0.0.1")
await once(page, "listening")
const address = z.object({ port: z.number() }).parse(page.address())
const env = { ...process.env, MAKO_DATA_ROOT: dataRoot, MAKO_CLIENT_ID: "crash-test", VITE_DEV_SERVER_URL: `http://127.0.0.1:${address.port}` }
for (const key of ["ELECTRON_RUN_AS_NODE", "MAKO_PROD", "MAKO_PROFILE", "MAKO_WEB_SOCKET"]) delete env[key]
/**
 * The check posts its verdict before its app.exit, and the verdict is the test's. The exit after it is Chromium's own
 * shutdown, which under load on a Mac has taken 25 s in an Electron with nothing of Mako's loaded, and more than 40 s on
 * a CI runner (2026-11-28). One 60 s limit on the whole process counted that shutdown against the checks: three runs
 * printed their pass and then failed, the limit having killed only npm's `.bin/electron` wrapper, which said nothing and
 * left the Electron under it running. The Electron is spawned directly here, so a stop reaches it.
 */
const CHECKS_MS = 90_000
const EXIT_MS = 30_000
/** What `promise` settles to within `ms`, or undefined; its timer goes either way, so it holds nothing open. */
function within(ms, promise) {
  let timer
  return Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, ms) })]).finally(() => clearTimeout(timer))
}
const child = spawn(electron, [root, "--background"], { env, stdio: "inherit" })
const exited = new Promise((resolve, reject) => {
  child.once("error", reject)
  child.once("exit", (code, signal) => resolve({ code, signal }))
})
const how = ({ code, signal }) => signal ?? `code ${code}`
try {
  const first = await within(CHECKS_MS, Promise.race([reported.then((verdict) => ({ verdict })), exited.then((exit) => ({ exit }))]))
  if (!first) {
    console.error(`The desktop crash check reported no verdict in ${CHECKS_MS / 1000} s`)
    process.exitCode = 1
  } else if ("exit" in first) {
    console.error(`Electron exited (${how(first.exit)}) before the desktop crash check reported a verdict`)
    process.exitCode = 1
  } else {
    process.exitCode = first.verdict === "passed" ? 0 : 1
    const exit = await within(EXIT_MS, exited)
    if (!exit) console.log(`Electron was still exiting ${EXIT_MS / 1000} s after its verdict; stopped it`)
    else if (first.verdict === "passed" && exit.code !== 0) {
      console.error(`Electron's exit after a passing check: ${how(exit)}`)
      process.exitCode = 1
    }
  }
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL")
    // A process the kernel is still taking down can outlast its SIGKILL: the test doesn't wait on it for good.
    if (!(await within(5_000, exited))) child.unref()
  }
  host.close()
  page.close()
  await rm(location.directory, { recursive: true, force: true })
}
