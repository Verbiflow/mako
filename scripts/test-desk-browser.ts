import sharp from "sharp"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { BrowserService } from "../packages/control-runtime/src/browser-service.js"
import { DeskBrowser, type DeskPage } from "@mako/host/control/desk-browser"
import { HostJobs } from "@mako/host/base/host-jobs"
import { deskUrlPolicy } from "@mako/host/control/desk-policy"
import {
  guardDeskNavigation,
  type DeskNavigationEvent,
} from "../electron/desk-browser-navigation.js"
import {
  publishDeskBrowserRegistration,
  registeredDeskBrowsers,
} from "../packages/control-runtime/src/desk-browser-registration.js"
import {
  publishDevRendererRegistration,
  readDevRendererRegistration,
  watchDevRendererRegistration,
  type DevRendererRegistration,
} from "@mako/host/control/dev-renderer-registration"
import { deskFile } from "../electron/desk-scheme.js"
import { deskPreviewFile, resolveDeskPreviewUrl } from "@mako/host/contracts/desk-url"
import {
  BrowserCommandSchema,
  BrowserFault,
  BrowserTargetSchema,
} from "../packages/control-runtime/src/contracts/browser-control.js"
import type { JsonObject } from "@mako/host/contracts/json"

const screenshotPixels = (await sharp({ create: { width: 1600, height: 1000, channels: 3, background: "white" } }).png().toBuffer()).toString("base64")

/** An in-memory desk window: answers the protocol subset the service uses. */
function fakePage(previewId: string, log: string[]) {
  const listeners = new Set<(method: string, params: JsonObject) => void>()
  const destroyed = new Set<() => void>()
  let url = `http://127.0.0.1:5173/?preview=${previewId}`
  const page: DeskPage & { emit(method: string, params: JsonObject): void } = {
    id: `desk-${previewId.slice(0, 8)}`,
    url: () => url,
    title: () => "Mako",
    async send(method, params): Promise<JsonObject> {
      log.push(method)
      switch (method) {
        case "Accessibility.getFullAXTree":
          return {
            nodes: [
              {
                nodeId: "1",
                ignored: false,
                backendDOMNodeId: 1,
                role: { value: "button" },
                name: { value: "New session" },
              },
            ],
          }
        case "Page.getLayoutMetrics":
          return {
            cssContentSize: { x: 0, y: 0, width: 1600, height: 1000 },
            cssVisualViewport: {
              pageX: 0,
              pageY: 0,
              clientWidth: 1600,
              clientHeight: 1000,
            },
          }
        case "Runtime.evaluate":
          return { result: { value: { density: 2, width: 1600, height: 1000 } } }
        case "Page.captureScreenshot":
          return {
            data: screenshotPixels,
          }
        case "Page.navigate": {
          url = z.string().parse(params.url)
          setTimeout(() => {
            page.emit("Page.lifecycleEvent", {
              frameId: "frame",
              loaderId: "loader",
              name: "load",
            })
          }, 5)
          return { frameId: "frame", loaderId: "loader" }
        }
        default:
          return {}
      }
    },
    onMessage(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    onDestroyed(listener) {
      destroyed.add(listener)
      return () => {
        destroyed.delete(listener)
      }
    },
    destroy() {
      for (const listener of destroyed) listener()
    },
    emit(method, params) {
      for (const listener of listeners) listener(method, params)
    },
  }
  return page
}

// URL policy: the exact desk document only, never a look-alike path.
const packaged = deskUrlPolicy({ devServerUrl: null })
assert.equal(packaged("about:blank"), true)
assert.equal(packaged("about:srcdoc"), false)
assert.equal(packaged("mako-app://desk/index.html?preview=x"), true)
assert.equal(packaged("mako-app://desk/index.html"), true)
assert.equal(packaged("mako-app://desk/storage-bridge.html"), false)
assert.equal(packaged("mako-app://desk/assets/index.html"), false)
assert.equal(packaged("mako-app://other/index.html"), false)
assert.equal(packaged("mako-file://asset/index.html"), false)
assert.equal(
  packaged(
    "file:///Applications/Mako.app/Contents/Resources/app.asar/dist/index.html"
  ),
  false
)
assert.equal(packaged("http://127.0.0.1:5173/"), false)
assert.equal(packaged("not a url"), false)
const dev = deskUrlPolicy({ devServerUrl: "http://127.0.0.1:5173" })
assert.equal(dev("http://127.0.0.1:5173/?preview=a"), true)
assert.equal(dev("http://127.0.0.1:5174/"), false)
assert.equal(dev("mako-app://desk/index.html"), false)
assert.equal(dev("file:///anything/dist/index.html"), false)
const navigationListeners = new Map<
  string,
  (event: DeskNavigationEvent, url: string) => void
>()
guardDeskNavigation(
  {
    on: (event, listener) => {
      navigationListeners.set(event, listener)
    },
  },
  dev,
  () => {}
)
for (const event of ["will-navigate", "will-redirect"] as const) {
  let prevented = false
  navigationListeners.get(event)?.(
    { preventDefault: () => { prevented = true } },
    "https://example.test"
  )
  assert.equal(prevented, true, `${event} cannot leave the dev origin`)
  prevented = false
  navigationListeners.get(event)?.(
    { preventDefault: () => { prevented = true } },
    "http://127.0.0.1:5173/another-route"
  )
  assert.equal(prevented, false, `${event} may stay within the dev origin`)
}

// The scheme serves the bundle and nothing beside it.
const root = "/Applications/Mako.app/Contents/Resources/app.asar/dist"
const originalPreview = "mako-file://asset/a%20b.pdf?grant=owned"
const deskPreview = resolveDeskPreviewUrl(originalPreview, "mako-app://desk/index.html", "desk-client")
assert.equal(deskPreview, "mako-app://desk/__mako_file/asset/a%20b.pdf?grant=owned&client=desk-client")
assert.equal(deskPreviewFile(deskPreview), `${originalPreview}&client=desk-client`)
assert.equal(resolveDeskPreviewUrl(originalPreview, "http://localhost:20020/", "desk-client"), `${originalPreview}&client=desk-client`)
assert.equal(resolveDeskPreviewUrl("https://example.test/file.pdf", "mako-app://desk/index.html"), "https://example.test/file.pdf")
assert.equal(deskPreviewFile("mako-app://other/__mako_file/asset/file.pdf"), null)
assert.equal(deskPreviewFile("mako-app://desk/__mako_file//etc/passwd"), null)
assert.equal(deskPreviewFile("mako-app://desk/assets/file.pdf"), null)
assert.equal(deskFile(root, "mako-app://desk/index.html?preview=x"), `${root}/index.html`)
assert.equal(deskFile(root, "mako-app://desk/"), `${root}/index.html`)
assert.equal(deskFile(root, "mako-app://desk/assets/app-1.js"), `${root}/assets/app-1.js`)
assert.equal(deskFile(root, "mako-app://desk/assets/a%20b.js"), `${root}/assets/a b.js`)
// The URL parser folds `..` before the handler sees it; what remains is
// still inside the bundle, and the decoded path is checked again after that.
assert.equal(deskFile(root, "mako-app://desk/../package.json"), `${root}/package.json`)
assert.equal(deskFile(root, "mako-app://desk/assets/%2e%2e/%2e%2e/package.json"), `${root}/package.json`)
assert.equal(deskFile(root, "mako-app://desk/assets/..%2F..%2Fpackage.json"), null)
assert.equal(deskFile(root, "mako-app://desk/..%2Fpackage.json"), null)
assert.equal(deskFile(root, "mako-app://desk/%00"), null)
assert.equal(deskFile(root, "mako-app://desk/%zz"), null)
assert.equal(deskFile(root, "mako-app://other/index.html"), null)
assert.equal(deskFile(root, "mako-file://asset/x"), null)
assert.equal(deskFile(root, "not a url"), null)

const log: string[] = []
const created: string[] = []
const pages = new Map<string, ReturnType<typeof fakePage>>()
const desk = new DeskBrowser({
  jobs: new HostJobs(),
  maxPages: 2,
  allowsUrl: (url) => url.startsWith("http://127.0.0.1:5173"),
  createPage: async (previewId) => {
    created.push(previewId)
    const page = fakePage(previewId, log)
    pages.set(page.id, page)
    return page
  },
})
const service = new BrowserService(() => [desk.definition])
const run = (
  owner: string,
  input: Parameters<typeof BrowserCommandSchema.parse>[0]
) =>
  service.execute(
    owner,
    BrowserCommandSchema.parse(input),
    new AbortController().signal
  )
try {
  const statuses = z
    .array(z.object({ id: z.string(), name: z.string() }))
    .parse(await run("agent", { action: "status" }))
  assert.deepEqual(
    statuses.map((status) => status.id),
    ["mako"]
  )
  await run("agent", { action: "connect", browser: "mako" })
  assert.equal(service.status()[0].connection.status, "connected")
  await assert.rejects(run("agent", { action: "open", browser: "mako", url: "http://127.0.0.1:5287/fixture.html" }), /Mako|desk|interface/i)
  assert.equal(created.length, 0, "An unsupported URL must fail before creating a live Mako view")

  // The bridge only accepts the token path it minted.
  const endpoint = await desk.definition.endpoint()
  const { default: WebSocket } = await import("ws")
  const intruder = new WebSocket(endpoint.replace(/[^/]+$/, "wrong-token"))
  await new Promise<void>((resolve) => {
    intruder.once("close", () => resolve())
    intruder.once("error", () => resolve())
  })

  // Opening a tab creates a hidden desk window with its own preview id.
  const opened = BrowserTargetSchema.extend({
    navigation: z.json().optional(),
  }).parse(await run("agent", { action: "open", browser: "mako" }))
  assert.equal(created.length, 1)
  assert.equal(desk.openPages, 1)
  const target = BrowserTargetSchema.parse(opened)
  const observed = z
    .object({
      nodes: z.array(z.object({ ref: z.string(), name: z.string() })),
      info: z.object({ targetInfo: z.object({ url: z.string() }) }),
    })
    .parse(await run("agent", { action: "observe", target }))
  assert.equal(observed.nodes[0].name, "New session")
  assert.match(observed.info.targetInfo.url, /preview=/)
  const shot = z
    .object({ mimeType: z.string(), data: z.string() })
    .parse(await run("agent", { action: "screenshot", target, format: "png" }))
  assert.equal(shot.mimeType, "image/png")
  assert.ok(
    log.includes("Page.enable"),
    "the hidden window is a real page session"
  )

  // Navigation stays inside Mako's own interface.
  await run("agent", {
    action: "navigate",
    target,
    url: "http://127.0.0.1:5173/?preview=other",
  })
  await assert.rejects(
    run("agent", { action: "navigate", target, url: "https://example.test" }),
    (error: Error) =>
      error instanceof BrowserFault &&
      error.detail.code === "invalid-request" &&
      error.detail.outcome === "not-dispatched" &&
      error.message.startsWith("mako is a Mako desk: it opens only Mako's own interface, and https://example.test is another site. Nothing was opened. No browser that opens other sites is set up")
  )
  await assert.rejects(run("agent", { action: "open", browser: "mako", url: "https://example.test" }), /another site\. Nothing was opened/)
  assert.equal(desk.openPages, 1, "Refused URL creates no extra live app window")
  const beside = new BrowserService(() => [
    desk.definition,
    { id: "chrome-work", name: "Chrome · Work", requiresApproval: false, endpoint: async () => { throw new Error("not running") } },
  ])
  await beside.execute("agent", BrowserCommandSchema.parse({ action: "connect", browser: "mako" }), new AbortController().signal)
  await assert.rejects(
    beside.execute("agent", BrowserCommandSchema.parse({ action: "open", browser: "mako", url: "http://localhost:20400/" }), new AbortController().signal),
    /Nothing was opened\. Connect Chrome · Work first with await control\.connectBrowser\("chrome-work"\), then await control\.openTab\(\{browser:"chrome-work", url:"http:\/\/localhost:20400\/"\}\)\.$/,
    "the refusal names the exact calls that open the URL in a browser that can"
  )
  beside.close()

  // A second agent gets its own window; the cap refuses a third.
  const second = BrowserTargetSchema.parse(
    await run("other", { action: "open", browser: "mako" })
  )
  assert.notEqual(second.tab, target.tab)
  await assert.rejects(
    run("third", { action: "open", browser: "mako" }),
    /hidden desk windows open/
  )

  // Closing a tab destroys its window; a destroyed window ends its bindings.
  await run("agent", { action: "close", target })
  assert.equal(desk.openPages, 1)
  await assert.rejects(
    run("agent", { action: "observe", target }),
    /The exact tab closed/
  )
  pages.get(second.tab)?.destroy()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(desk.openPages, 0)

  // A window every agent has left goes to the next agent that opens one, as a fresh desk under a new target id: no
  // second window, and the first agent's id no longer reaches it.
  const leaver = new BrowserService(() => [desk.definition])
  await leaver.execute("leaver", BrowserCommandSchema.parse({ action: "connect", browser: "mako" }), new AbortController().signal)
  const left = BrowserTargetSchema.parse(
    await leaver.execute("leaver", BrowserCommandSchema.parse({ action: "open", browser: "mako" }), new AbortController().signal)
  )
  const leftUrl = pages.get(left.tab)?.url()
  const madeBefore = created.length
  leaver.close()
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(desk.openPages, 1, "a window its agent left stays open for the next")
  const idle = BrowserTargetSchema.parse(
    await run("agent", { action: "open", browser: "mako" })
  )
  assert.equal(created.length, madeBefore, "the next agent takes the left window instead of a new one")
  assert.equal(desk.openPages, 1)
  assert.notEqual(idle.tab, left.tab, "the window comes under a new target id")
  assert.equal(desk.pageId(left.tab), undefined, "the leaving agent's id no longer reaches it")
  assert.equal(desk.pageId(idle.tab), left.tab, "capture still finds the window by its maker's id")
  const reusedUrl = pages.get(left.tab)?.url() ?? ""
  assert.match(reusedUrl, /preview=/)
  assert.notEqual(reusedUrl, leftUrl, "the next agent's desk has a preview of its own")

  // An idle window is reaped; a recently driven one survives.
  desk.reapIdle(Date.now() + 4 * 60_000)
  assert.equal(desk.openPages, 1, "four idle minutes keep the window")
  desk.reapIdle(Date.now() + 5 * 60_000)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(desk.openPages, 0, "five idle minutes close it")
  await assert.rejects(
    run("agent", { action: "observe", target: idle }),
    /The exact tab closed/
  )
  await assert.rejects(
    run("other", { action: "observe", target: second }),
    /The exact tab closed/
  )
  console.log(
    "Desk browser: Mako's own interface opens as hidden protocol targets with a private endpoint, page sessions, observation and capture, navigation kept inside the desk, a window cap, a left window handed to the next agent under a new id, idle reaping, and bindings ending with their windows"
  )
} finally {
  service.close()
  desk.close()
}

const registrationRoot = await mkdtemp(
  join(tmpdir(), "mako-desk-registration-")
)
const remoteCreated: string[] = []
const remoteDesk = new DeskBrowser({
  jobs: new HostJobs(),
  allowsUrl: dev,
  createPage: async (previewId) => {
    remoteCreated.push(previewId)
    return fakePage(previewId, [])
  },
})
let removeRegistration: (() => void) | undefined
try {
  removeRegistration = publishDeskBrowserRegistration(
    {
      endpoint: await remoteDesk.start(),
      origin: "http://127.0.0.1:5173",
      profile: "dev",
      sourceRoot: registrationRoot,
    },
    registrationRoot
  )
  for (let index = 0; index < 32; index++) {
    const id = `mako-dev-${index.toString(16).padStart(16, "0")}`
    await writeFile(
      join(registrationRoot, `${id}.json`),
      JSON.stringify({
        version: 1,
        id,
        name: "Stale Mako dev",
        endpoint:
          "ws://127.0.0.1:65535/devtools/browser/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
        pid: 99_999_999,
        startedAt: 0,
        profile: "dev",
        origin: "http://127.0.0.1:5173",
        sourceRoot: registrationRoot,
      })
    )
  }
  const discovered = registeredDeskBrowsers(registrationRoot)
  assert.equal(discovered.length, 1)
  assert.equal(discovered[0]?.kind, "desk")
  assert.equal(discovered[0]?.profile, "dev")
  assert.equal(discovered[0]?.origin, "http://127.0.0.1:5173")
  assert.equal(discovered[0]?.sourceRoot, registrationRoot)
  const remoteService = new BrowserService(
    () => registeredDeskBrowsers(registrationRoot)
  )
  try {
    const [remoteStatus] = await remoteService.refresh()
    assert.equal(remoteStatus?.kind, "desk")
    assert.equal(remoteStatus?.origin, "http://127.0.0.1:5173")
    assert.match(remoteStatus?.guidance ?? "", /^A live client of the real Mako app, not a sandbox/,
      "Discovery warns that the desk changes the real app before anything mutates it")
    assert.equal(remoteStatus?.fixture, undefined)
    const fixtureRoot = join(registrationRoot, "fixture")
    const removeFixture = publishDeskBrowserRegistration(
      {
        endpoint: await remoteDesk.start(),
        origin: "http://127.0.0.1:5174",
        profile: "fixture-0000",
        sourceRoot: registrationRoot,
        fixture: true,
      },
      fixtureRoot
    )
    try {
      const [fixtureStatus] = await new BrowserService(() => registeredDeskBrowsers(fixtureRoot)).refresh()
      assert.equal(fixtureStatus?.fixture, true)
      assert.match(fixtureStatus?.guidance ?? "", /^A fixture desk on its own profile: its host refuses every write/,
        "Discovery tells agents a fixture desk only reads")
    } finally {
      removeFixture()
    }
    const remoteRun = (
      input: Parameters<typeof BrowserCommandSchema.parse>[0]
    ) =>
      remoteService.execute(
        "installed-host-task",
        BrowserCommandSchema.parse(input),
        new AbortController().signal
      )
    await remoteRun({
      action: "connect",
      browser: discovered[0]!.id,
    })
    const opened = BrowserTargetSchema.parse(
      await remoteRun({
        action: "open",
        browser: discovered[0]!.id,
      })
    )
    assert.equal(remoteCreated.length, 1)
    assert.equal(remoteDesk.openPages, 1)
    await remoteRun({ action: "close", target: opened })
  } finally {
    remoteService.close()
  }
  removeRegistration()
  removeRegistration = undefined
  assert.deepEqual(registeredDeskBrowsers(registrationRoot), [])
  const reusedId = "mako-dev-eeeeeeeeeeeeeeee"
  const reusedPath = join(registrationRoot, `${reusedId}.json`)
  await writeFile(
    reusedPath,
    JSON.stringify({
      version: 1,
      id: reusedId,
      name: "Reused pid",
      endpoint:
        "ws://127.0.0.1:65535/devtools/browser/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      pid: process.pid,
      startedAt: 0,
      profile: "dev",
      origin: "http://127.0.0.1:5173",
      sourceRoot: registrationRoot,
    })
  )
  const [reused] = registeredDeskBrowsers(registrationRoot)
  assert.ok(reused)
  await assert.rejects(
    reused.endpoint(),
    /no longer running/,
    "a reused pid cannot connect a stale desk endpoint"
  )
  await rm(reusedPath, { force: true })
  await writeFile(
    join(registrationRoot, "mako-dev-0000000000000000.json"),
    JSON.stringify({
      version: 1,
      id: "mako-dev-0000000000000000",
      name: "Stale Mako dev",
      endpoint:
        "ws://127.0.0.1:65535/devtools/browser/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      pid: 99_999_999,
      profile: "dev",
      origin: "http://127.0.0.1:5173",
      sourceRoot: registrationRoot,
    })
  )
  assert.deepEqual(
    registeredDeskBrowsers(registrationRoot),
    [],
    "a dead development host is never advertised"
  )
} finally {
  removeRegistration?.()
  remoteDesk.close()
  await rm(registrationRoot, { recursive: true, force: true })
}

const runtimeRoot = await mkdtemp(
  join(tmpdir(), "mako-dev-renderer-")
)
const runtimeDirectory = join(runtimeRoot, "runtime")
const rendererRegistry = join(runtimeRoot, "registrations")
await mkdir(runtimeDirectory)
let observedRenderer: DevRendererRegistration | null = null
const renderer = () => observedRenderer
const stopWatching = watchDevRendererRegistration(
  new HostJobs(),
  runtimeDirectory,
  { profile: "dev", sourceRoot: runtimeRoot },
  (registration) => {
    observedRenderer = registration
  },
  rendererRegistry
)
const removeRenderer = publishDevRendererRegistration(runtimeDirectory, {
  profile: "dev",
  sourceRoot: runtimeRoot,
  url: "http://127.0.0.1:5173",
}, rendererRegistry)
try {
  assert.equal(
    (
      await readDevRendererRegistration(
        runtimeDirectory,
        {
          profile: "dev",
          sourceRoot: runtimeRoot,
        },
        rendererRegistry
      )
    )?.url,
    "http://127.0.0.1:5173"
  )
  await rm(runtimeDirectory, { recursive: true, force: true })
  assert.equal(
    (
      await readDevRendererRegistration(
        runtimeDirectory,
        { profile: "dev", sourceRoot: runtimeRoot },
        rendererRegistry
      )
    )?.url,
    "http://127.0.0.1:5173",
    "host runtime-directory replacement preserves the launcher registration"
  )
  for (let attempt = 0; attempt < 500 && !renderer(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(renderer()?.url, "http://127.0.0.1:5173")
  const otherLauncher = spawn(process.execPath, [
    "-e",
    "setInterval(() => {}, 1000)",
  ])
  let removeOtherRenderer: (() => void) | undefined
  try {
    assert.ok(otherLauncher.pid)
    await new Promise((resolve) => setTimeout(resolve, 5))
    removeOtherRenderer = publishDevRendererRegistration(
      runtimeDirectory,
      {
        profile: "dev",
        sourceRoot: runtimeRoot,
        url: "http://127.0.0.1:5174",
        pid: otherLauncher.pid,
      },
      rendererRegistry
    )
    for (
      let attempt = 0;
      attempt < 500 && renderer()?.url !== "http://127.0.0.1:5174";
      attempt++
    )
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(renderer()?.url, "http://127.0.0.1:5174")
    removeOtherRenderer()
    removeOtherRenderer = undefined
    for (
      let attempt = 0;
      attempt < 500 && renderer()?.url !== "http://127.0.0.1:5173";
      attempt++
    )
      await new Promise((resolve) => setTimeout(resolve, 10))
    assert.equal(
      renderer()?.url,
      "http://127.0.0.1:5173",
      "closing the newest launcher restores the older live renderer"
    )
  } finally {
    removeOtherRenderer?.()
    otherLauncher.kill()
  }
  removeRenderer()
  for (let attempt = 0; attempt < 500 && renderer(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(renderer(), null)
} finally {
  removeRenderer()
  stopWatching()
  await rm(runtimeRoot, { recursive: true, force: true })
}
