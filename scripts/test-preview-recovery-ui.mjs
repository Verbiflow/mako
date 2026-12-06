import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { copyFile, mkdir, symlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * What an agent showed from outside its Thread's folder, as a window draws it in the gallery: a Gemini Thread on
 * Antigravity showed a video it downloaded into Antigravity's own folder (`~/.gemini/…/brain/<id>/…`), through the
 * account folder Mako runs agy in, whose `brain` links Antigravity's. The page (`src/dev/preview-recovery-check.tsx`)
 * reads each file through this Electron process, which reads it with the host's `ConversationFiles` and serves the
 * URLs it signs with the host's readers (`readWindowFile`, or `readSignedFile` as the gateway does), with the
 * scheme's privileges as the desktop registers them (`privilegedSchemes`).
 *
 * - The video plays in the gallery.
 * - Opened again two hours later, from the read its tile made then, it still plays: a window's URL doesn't expire.
 *   Before, the gallery said "This video could not be previewed" with nothing to press (2026-12-06).
 * - Through the gateway, where a URL does expire, the gallery reads it again once on its own and plays.
 * - A video that can't be decoded says so, with Try again, Open original and Show in Finder, each doing what it says.
 *
 * Screenshots of the playing video and the failure, light and dark, go to `MAKO_PREVIEW_SHOTS` (default: the scratch
 * folder, which a pass removes). Pass a dev server's URL to use it; with none it serves its own.
 */
if (process.versions.electron) {
  const { app, protocol } = await import("electron")
  // As `privilegedSchemes()` registers it for the desktop, and CORS for the fixture's own read route.
  protocol.registerSchemesAsPrivileged([{ scheme: "mako-file", privileges: { secure: true, standard: true, supportFetchAPI: true, stream: true, corsEnabled: true } }])
  withMotion(app)
  void check().then(() => app.exit(0), (error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const root = testScratch("mako-preview-recovery-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-preview-recovery", main: fileURLToPath(import.meta.url) }))
  const given = process.argv.slice(2).find((arg) => /^https?:/.test(arg))
  let server
  if (!given) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
  }
  const env = { ...process.env, MAKO_RECOVERY_ROOT: root, MAKO_RECOVERY_URL: given ?? server.resolvedUrls.local[0], MAKO_RECOVERY_ASSETS: process.env.MAKO_RECOVERY_ASSETS ?? resolve("src/dev/assets/media-shelf") }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code) => done(code ?? 1))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow, protocol } = await import("electron")
  const { Git } = await import("@mako/git")
  const { ArtifactPreviews } = await import("@mako/host/workspaces/artifact-previews")
  const { ConversationFiles } = await import("@mako/host/workspaces/files")
  const { readSignedFile, readWindowFile } = await import("@mako/host/workspaces/file-readers")
  const { MediaRenditions, posterHelper } = await import("@mako/host/workspaces/media-renditions")
  const root = process.env.MAKO_RECOVERY_ROOT
  const shots = process.env.MAKO_PREVIEW_SHOTS ?? root
  await mkdir(shots, { recursive: true })
  app.setPath("userData", join(root, "profile"))

  // Antigravity's own folder, and the account folder Mako runs agy in, whose `brain` is a link to it.
  const home = join(root, "home")
  const project = join(home, "project")
  const brain = join(home, ".gemini", "antigravity-cli", "brain", "5f0c2a7e-1b9d-4c3a-8e21-7d64b0a9c3f1", "bench")
  const account = join(home, ".gemini", "mako-antigravity-key.0b7d51e2")
  await mkdir(brain, { recursive: true })
  await mkdir(account, { recursive: true })
  await mkdir(project, { recursive: true })
  await symlink(join(home, ".gemini", "antigravity-cli", "brain"), join(account, "brain"))
  const shown = join(account, "brain", "5f0c2a7e-1b9d-4c3a-8e21-7d64b0a9c3f1", "bench")
  const assets = process.env.MAKO_RECOVERY_ASSETS
  await copyFile(join(assets, "sign-in-flow.mp4"), join(brain, "side_by_side_30fps.mp4"))
  await copyFile(join(assets, "dashboard.jpg"), join(brain, "comparison.jpg"))
  // An MP4's header over bytes no decoder reads.
  await writeFile(join(brain, "chase_cam.mp4"), Buffer.concat([Buffer.from("000000206674797069736f6d0000020069736f6d69736f3261766331", "hex"), Buffer.alloc(64 * 1024, 7)]))
  const files = [
    { path: join(shown, "side_by_side_30fps.mp4"), caption: "Before and after, side by side" },
    { path: join(shown, "chase_cam.mp4"), caption: "The chase camera" },
    { path: join(shown, "comparison.jpg"), caption: "The comparison frame" },
  ]

  // The host's clock, moved on to stand for the hours a window keeps what it read.
  const realNow = Date.now
  let later = 0
  Date.now = () => realNow() + later
  let reader = "window"
  const read = new ConversationFiles(new Git(), new ArtifactPreviews(() => []))
  const renditions = new MediaRenditions({ folder: join(root, "renditions"), helper: async () => posterHelper() })
  const served = []
  await app.whenReady()
  protocol.handle("mako-file", async (request) => {
    const url = new URL(request.url)
    if (url.hostname === "read") {
      try {
        const file = await read.read(project, url.searchParams.get("path"), undefined, url.searchParams.get("purpose") || undefined)
        return new Response(JSON.stringify(file), { headers: { "content-type": "application/json", "access-control-allow-origin": "*" } })
      } catch (error) {
        return new Response(error instanceof Error ? error.message : String(error), { status: 404, headers: { "access-control-allow-origin": "*" } })
      }
    }
    // Kept in the order requests come, with the reader that judges each: one that comes before the reader changes
    // and is answered after it is still the first reader's.
    const entry = { name: decodeURIComponent(url.pathname.split("/").at(-1)), rendition: url.searchParams.get("rendition"), reader, status: 0 }
    served.push(entry)
    const answer = entry.reader === "window"
      ? await readWindowFile(request, (run) => run({ resolvePath: async (path) => path }), renditions)
      : await readSignedFile(request, renditions)
    entry.status = answer.status
    return answer
  })

  const window = atSize(new BrowserWindow({ width: 1100, height: 820, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } }), 1100, 820)
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, what = code) => {
    const deadline = realNow() + 30_000
    while (!(await evaluate(code))) {
      if (realNow() > deadline) throw new Error(`Timed out: ${what}`)
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const click = async (selector) => {
    const point = await evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) throw new Error('Missing ' + ${JSON.stringify(selector)}); node.scrollIntoView({ block: 'center' }); const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
    for (const type of ["mousePressed", "mouseReleased"]) await page.debugger.sendCommand("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...point })
  }
  const capture = async (name) => {
    await evaluate("document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))")
    await writeFile(join(shots, name), (await capturedPage(page)).toPNG())
  }
  const lightbox = "[data-expanded-file-preview]"
  /** How often the page asked for a file: all, or `name`'s. */
  const reads = (name) => evaluate(`previewRecovery.reads.filter((read) => ${JSON.stringify(name ?? "")} === "" || read.path.endsWith("/" + ${JSON.stringify(name ?? "")})).length`)
  /** The gallery's video plays: it has frames, and its time moves. */
  const plays = async (what) => {
    await until(`document.querySelector('${lightbox} video[data-media-video]') !== null`, `${what}: the gallery's video`).catch(async (error) => {
      throw new Error(`${error.message}; the gallery says: ${await evaluate(`document.querySelector('${lightbox}')?.innerText ?? ''`)}`)
    })
    // Played on each look: a URL that failed is read again, and the element drawn from the new one is another.
    await until(`(() => { const video = document.querySelector('${lightbox} video[data-media-video]'); if (!video) return false; if (video.paused && !video.error) { video.muted = true; void video.play().catch(() => undefined) } return video.readyState >= 2 && video.currentTime > 0.3 })()`, `${what}: the video plays`)
    assert.equal(await evaluate(`document.querySelector('${lightbox} [data-preview-failure]')`), null, `${what}: no failure is said`)
  }
  const openTile = async (name) => {
    await click(`[data-media-tile] button[aria-label^="Open ${name}"]`)
    await until(`document.querySelector('${lightbox}')?.dataset.expandedFilePreview === ${JSON.stringify(name)}`, `the gallery opens on ${name}`)
  }
  const closeGallery = async () => {
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await page.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
    await until(`document.querySelector('${lightbox}') === null`, "the gallery closes")
  }

  const load = async (theme) => {
    later = 0
    reader = "window"
    await navigate(window, new URL(`scripts/preview-recovery-browser.html?${new URLSearchParams({ theme, files: JSON.stringify(files) })}`, process.env.MAKO_RECOVERY_URL).href)
    await until("document.querySelectorAll('[data-media-tile]').length === 3", `${theme}: the three shown files are tiles`)
    // Answered, not just asked: the host signs a read's URLs when it answers, so one answered after the clock below
    // moves on is fresh, and the gateway serves it.
    await until("previewRecovery.reads.length >= 3 && previewRecovery.reads.every((read) => read.answered)", `${theme}: the tiles read their files`)
    // The video's tile asks for its poster (or, with no video helper here, the video's own frame) only once its read is
    // back. Until it's drawn, that request can still come after the reader or the clock below changes, and be taken
    // for the gallery's.
    await until(`(() => { const media = document.querySelector('[data-media-tile] button[aria-label^="Open side_by_side_30fps.mp4"] :is(img, video)'); return media instanceof HTMLImageElement ? media.complete && media.naturalWidth > 0 : media instanceof HTMLVideoElement && media.readyState >= 2 && !media.seeking })()`, `${theme}: the video's tile draws its frame`)
  }
  /** The video's own requests (not its poster's) since `from`. */
  const servedVideo = (from) => served.slice(from).filter((entry) => entry.name === "side_by_side_30fps.mp4" && entry.rendition === null)

  for (const theme of ["light", "dark"]) {
    // Outside the Thread's folder, under the harness's own, opened two hours after its tile read it: the URL is past
    // its hour, and the window is served it all the same. It plays, and nothing is read again.
    await load(theme)
    later = 2 * 60 * 60_000
    let from = served.length
    const before = await reads("side_by_side_30fps.mp4")
    await openTile("side_by_side_30fps.mp4")
    await plays(`${theme}, two hours after it was read`)
    assert.equal(await reads("side_by_side_30fps.mp4"), before, `${theme}: the window played the URL it held, reading nothing again`)
    assert.ok(servedVideo(from).length > 0 && servedVideo(from).every((entry) => entry.reader === "window" && (entry.status === 200 || entry.status === 206)), `${theme}: the window's reader served it`)
    // The same URL, as the gateway's reader judges it: refused, as every window's was before.
    const held = await evaluate(`document.querySelector('${lightbox} video[data-media-video]').src`)
    assert.equal((await readSignedFile(new Request(held), renditions)).status, 403, "the gateway refuses an hour-old URL")
    await capture(`${theme}-video-plays.png`)
    await closeGallery()

    // Where a URL does expire (the gateway's reader), the gallery reads it again once on its own, and plays.
    await load(theme)
    reader = "gateway"
    later = 2 * 60 * 60_000
    from = served.length
    const gateway = await reads("side_by_side_30fps.mp4")
    await openTile("side_by_side_30fps.mp4")
    await plays(`${theme}, an expired URL through the gateway`)
    assert.equal(servedVideo(from)[0]?.status, 403, `${theme}: the gateway refused the expired URL first`)
    assert.equal(await reads("side_by_side_30fps.mp4"), gateway + 1, `${theme}: it was read again once`)
    reader = "window"
    later = 0

    // A video no decoder reads: read again once, then said, with what can be done.
    const broken = files[1].path
    await click(`${lightbox} button[aria-label="Next attachment"]`)
    await until(`document.querySelector('${lightbox}')?.dataset.expandedFilePreview === "chase_cam.mp4"`, `${theme}: the gallery steps to the broken video`)
    await until(`document.querySelector('${lightbox} [data-preview-failure="video"]') !== null`, `${theme}: the broken video says it didn't load`)
    const failure = await evaluate(`(() => { const box = document.querySelector('${lightbox} [data-preview-failure]'); return { text: box.textContent, buttons: [...box.querySelectorAll('button')].map((button) => button.textContent.trim()) } })()`)
    assert.match(failure.text, /This video didn't load\./)
    assert.deepEqual(failure.buttons, ["Try again", "Open original", "Show in Finder"], "it offers what can be done, as buttons")
    await capture(`${theme}-video-failure.png`)
    const button = (label) => `${lightbox} [data-preview-failure] button:nth-of-type(${failure.buttons.indexOf(label) + 1})`
    await click(button("Show in Finder"))
    await until(`previewRecovery.revealed.length === 1`, "Show in Finder asks the host")
    await click(button("Open original"))
    await until(`previewRecovery.revealed.length === 2`, "Open original asks the host")
    assert.deepEqual(await evaluate("previewRecovery.revealed.splice(0)"), [{ path: broken, place: "folder" }, { path: broken }], "Show in Finder shows the original in Finder; Open original opens it in its app")
    const tried = await reads()
    await click(button("Try again"))
    await until(`previewRecovery.reads.length > ${tried}`, "Try again reads the file again")
    await until(`document.querySelector('${lightbox} [data-preview-failure="video"]') !== null`, `${theme}: still broken, it says so again`)
    await closeGallery()
  }
  console.log(`Preview recovery: a video shown from outside the Thread's folder plays in the gallery, still plays from a two-hour-old read, is read again once through the gateway, and one that can't play offers Try again, Open original and Show in Finder (shots in ${shots})`)
}
