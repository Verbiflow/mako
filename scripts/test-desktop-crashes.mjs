import electron from "electron"
import { build } from "esbuild"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { randomUUID } from "node:crypto"
import { copyFile, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join, resolve } from "node:path"
import { DesktopChannel } from "@mako/host/control/desktop-channel"
import { startWebHost } from "@mako/host/transport/server"
import { runtimeLocation } from "@mako/host/transport/service"
import { z } from "zod"
import { testScratch } from "./lib/test-scratch.mjs"

const root = testScratch("mako-desktop-crashes-")
await symlink(resolve("node_modules"), join(root, "node_modules"))
await copyFile(resolve("dist-electron/preload.cjs"), join(root, "preload.cjs"))
// Main's live video page, beside it as in a build: the host asks this desktop to encode through it.
for (const file of ["live-video.html", "live-video-page.js", "live-video-preload.cjs"]) await copyFile(resolve("dist-electron", file), join(root, file))
await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-crash-fixture", version: "0.0.1", type: "module", main: "check.mjs" }))
/** Restart's lazy module stays apart from the check, as it does in a build, and is loaded from beside it. */
const hungHostApart = { name: "hung-host apart", setup: (built) => built.onResolve({ filter: /^\.\/hung-host\.js$/ }, () => ({ path: "./hung-host.js", external: true })) }
await build({ entryPoints: ["scripts/desktop-crash-check.ts"], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(root, "check.mjs"), plugins: [hungHostApart] })
// Under another name till the check puts it in place: its first Restart meets it missing, as when the app's files change
// under a running Mako. Once placed, it loads only when the fixture lets it, so the check can lose the host while
// Restart's step is under way.
await build({ entryPoints: ["electron/hung-host.ts"], bundle: true, platform: "node", format: "esm", packages: "external", outfile: join(root, "hung-host.staged.js"),
  banner: { js: "await fetch(`${process.env.VITE_DEV_SERVER_URL}/step-held`);" } })
const dataRoot = join(root, "profile")
const location = runtimeLocation(dataRoot)
await mkdir(location.directory, { recursive: true, mode: 0o700 })
const forwarded = []
/**
 * While the check asks, a desk's boot reaches a host that never answers it, as a hung host's does. Only the boot hangs:
 * the host still answers the event stream, probes and every other call, which a hung host wouldn't.
 */
let bootHangs = false
/** The host's end of the desktop's link, one for each start of the host. */
let desktop = new DesktopChannel()
const startHost = () => startWebHost(location.socket, async (channel) => {
  forwarded.push(channel)
  if (bootHangs && channel === "mako:boot") return new Promise(() => {})
  return "{}"
}, async () => new Response(null, { status: 404 }), undefined, {
  protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods: ["mako:boot"],
}, undefined, undefined, (request, response) => desktop.attach(request, response))
/** Restart's step, held at its module's load till the check lets it go: undefined once it may go. */
let stepHeld
/** Whether the step is waiting on the fixture now. */
let stepWaiting = false
/** The live video session the check had this desktop open. */
const video = randomUUID()
let host = await startHost()
/** Once the check asks, a page loads as the desk does: it listens only once it has loaded, then boots. */
let servesBootingDesk = false
/** Hears the running check's verdict, "passed" or "failed", posted before its app.exit. */
let report = (_verdict) => {}
const page = createServer((request, response) => {
  void (async () => {
    if (request.method === "POST" && request.url === "/verdict") {
      let verdict = ""
      for await (const chunk of request) verdict += chunk
      report(verdict)
      response.end("heard")
    } else if (request.method === "POST" && request.url === "/offline") {
      host.close()
      desktop.close()
      response.end("offline")
    } else if (request.method === "POST" && request.url === "/online") {
      desktop = new DesktopChannel()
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
    } else if (request.method === "POST" && request.url === "/hang-boot") {
      bootHangs = true
      response.end("hang-boot")
    } else if (request.method === "POST" && request.url === "/place-hung-host") {
      await rename(join(root, "hung-host.staged.js"), join(root, "hung-host.js"))
      let release
      stepHeld = { promise: new Promise((resolve) => { release = resolve }), release }
      response.end("placed")
    } else if (request.url === "/step-held") {
      stepWaiting = Boolean(stepHeld)
      await stepHeld?.promise
      stepWaiting = false
      response.end("go")
    } else if (request.method === "POST" && request.url === "/release-step") {
      stepHeld?.release()
      stepHeld = undefined
      response.end("released")
    } else if (request.method === "POST" && request.url === "/answer-boot") {
      bootHangs = false
      response.end("answer-boot")
    } else if (request.method === "POST" && request.url === "/agent-view") {
      // A hidden desk window the host asks this desktop for, for an agent to drive: an agent view.
      await desktop.deskPage(randomUUID())
      response.end("agent-view")
    } else if (request.method === "POST" && request.url === "/video-open") {
      desktop.liveVideo(video, { packet() {}, dropped() {}, ended() {} })
      response.end(JSON.stringify(await desktop.ask("live-video-open", { session: video, source: { kind: "frames" }, fps: 30, box: null })))
    } else if (request.method === "POST" && request.url === "/video-frame") {
      // What the desktop says of a picture for that session now; a desktop that still holds it may never answer.
      const asked = desktop.ask("live-video-frame", { session: video, data: Buffer.from("not a picture").toString("base64"), sequence: 1, capturedAt: Date.now() })
      response.end(await within(3_000, asked.then(() => "taken", (error) => error.message)) ?? "no answer")
    } else if (request.url === "/status") {
      response.end(JSON.stringify({ clients: host.clients(), windows: host.windows(), forwarded, stepWaiting, desktop: { pages: desktop.answers("desk-page-create"), video: desktop.answers("live-video-open") } }))
    } else if (servesBootingDesk) response.end(`<!doctype html><title>Loading</title><script>
      window.heard = [];
      window.kept = [];
      window.notices = [];
      const answering = new Set();
      // The check says when: the page then listens and boots, in the desk's order, a signal rather than a timer.
      window.listen = () => {
        window.mako.onEvent(event => {
          if (event.type === 'notice') window.notices.push(event.message);
          if (event.type !== 'app-shutdown') return;
          window.heard.push(event.requestId);
          // One answer to each request however often it's heard, as the desk gives (application.shutdown).
          if (answering.has(event.requestId)) return;
          answering.add(event.requestId);
          void window.mako.acknowledgeShutdown(event.requestId).then(() => window.kept.push(event.requestId));
        });
        void window.mako.boot().then(() => { document.title = 'Desk' });
      };
    </script>`)
    else response.end(`<!doctype html><title>Crash fixture</title><script>
      window.finished = 0;
      // What a window that hears a close's ask and never answers it heard: the ask, and why the close failed.
      window.heard = [];
      window.notices = [];
      window.mako.onEvent(event => {
        if (event.type === 'live-session' && event.session.status === 'ready') window.finished++;
        if (event.type === 'app-shutdown') window.heard.push(event.requestId);
        if (event.type === 'notice') window.notices.push(event.message);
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
/** One Electron run of the check, `stage` saying which part; true once it passed and exited cleanly. */
async function run(stage) {
  const reported = new Promise((resolve) => { report = resolve })
  const child = spawn(electron, [root, "--background"], { env: { ...env, MAKO_CRASH_STAGE: stage }, stdio: "inherit" })
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject)
    child.once("exit", (code, signal) => resolve({ code, signal }))
  })
  const how = ({ code, signal }) => signal ?? `code ${code}`
  try {
    const first = await within(CHECKS_MS, Promise.race([reported.then((verdict) => ({ verdict })), exited.then((exit) => ({ exit }))]))
    if (!first) {
      console.error(`The desktop crash check (${stage}) reported no verdict in ${CHECKS_MS / 1000} s`)
      return false
    }
    if ("exit" in first) {
      console.error(`Electron exited (${how(first.exit)}) before the desktop crash check (${stage}) reported a verdict`)
      return false
    }
    const exit = await within(EXIT_MS, exited)
    if (!exit) console.log(`Electron was still exiting ${EXIT_MS / 1000} s after its verdict; stopped it`)
    else if (first.verdict === "passed" && exit.code !== 0) {
      console.error(`Electron's exit after a passing check: ${how(exit)}`)
      return false
    }
    return first.verdict === "passed"
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL")
      // A process the kernel is still taking down can outlast its SIGKILL: the test doesn't wait on it for good.
      if (!(await within(5_000, exited))) child.unref()
    }
  }
}
try {
  let passed = await run("checks")
  // A quit that goes through ends the run it's in, so a Restart that relaunches and quits has a short run of its own,
  // with boots answered again.
  bootHangs = false
  if (passed) passed = await run("restart")
  process.exitCode = passed ? 0 : 1
} finally {
  host.close()
  page.close()
  await rm(location.directory, { recursive: true, force: true })
}
