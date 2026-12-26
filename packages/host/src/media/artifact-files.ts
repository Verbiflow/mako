import { createHash } from "node:crypto"
import { homedir, tmpdir } from "node:os"
import { basename, join, relative, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { crc32 } from "node:zlib"
import type { Entry } from "@mako/sessions/entries"
import { ARTIFACT_FOLDER_MAX_FILES, ARTIFACT_PART_BYTES } from "@mako/protocol/run-artifacts"
import { DEVICE_CHECKPOINT_FILE_MAX_BYTES } from "@mako/protocol/device-checkpoints"
import type { Git } from "@mako/git"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"
import { hostCommand } from "../base/host-command.js"
import { hostLog } from "../base/host-log.js"
import { errorMessage } from "../base/error-message.js"
import { z } from "zod"
import { onMac } from "../base/platform.js"
import { statedWrites } from "@mako/sessions/tool-effects"
import { disk, diskFiles } from "../base/physical-files.js"

// The disk as it is (`base/physical-files.ts`): under Electron's Node, `node:fs` opens an `.asar` it meets (every
// `node_modules/electron` holds one) as a folder, and keeps it open.
const { createReadStream } = disk
const { lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } = diskFiles

/** One file's bytes as they're sent and checked: its SHA-256, CRC-32, and, past one part, each part's SHA-256. */
export type Measured = { bytes: number; sha256: string; crc32: number; parts?: string[] }

/**
 * A file read once, as a stream, for everything its copy needs: its SHA-256 (its name in the account), its CRC-32 (a
 * folder's zip names it), and each `ARTIFACT_PART_BYTES` part's SHA-256 when it goes up in parts. Nothing is held but
 * the chunk in hand, however large the file.
 */
export async function measure(path: string): Promise<Measured> {
  const whole = createHash("sha256")
  const parts: string[] = []
  let part = createHash("sha256")
  let inPart = 0
  let bytes = 0
  let crc = 0
  for await (const read of createReadStream(path, { highWaterMark: 1024 * 1024 })) {
    // SAFETY: a file stream with no encoding yields Buffers.
    let chunk = read as Buffer
    whole.update(chunk)
    crc = crc32(chunk, crc)
    bytes += chunk.length
    while (chunk.length) {
      const take = Math.min(chunk.length, ARTIFACT_PART_BYTES - inPart)
      part.update(chunk.subarray(0, take))
      inPart += take
      chunk = chunk.subarray(take)
      if (inPart === ARTIFACT_PART_BYTES) {
        parts.push(part.digest("hex"))
        part = createHash("sha256")
        inPart = 0
      }
    }
  }
  if (inPart) parts.push(part.digest("hex"))
  return { bytes, sha256: whole.digest("hex"), crc32: crc >>> 0, ...(bytes > ARTIFACT_PART_BYTES && { parts }) }
}

/** Folders a folder's files are never taken from: what tools rebuild, and Git's own. */
const UNKEPT_FOLDERS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".cache", ".mypy_cache", ".pytest_cache"])

/**
 * A folder's files, by their paths in it, the first `ARTIFACT_FOLDER_MAX_FILES` by name, never through a link or into a
 * folder tools rebuild (`UNKEPT_FOLDERS`); `more`, how many past them weren't listed.
 */
export async function folderFiles(folder: string): Promise<{ files: Array<{ path: string; file: string }>; more: number }> {
  const files: Array<{ path: string; file: string }> = []
  let more = 0
  const walk = async (at: string): Promise<void> => {
    const children = (await readdir(at, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))
    for (const child of children) {
      const full = join(at, child.name)
      if (child.isDirectory()) {
        if (!UNKEPT_FOLDERS.has(child.name)) await walk(full)
      } else if (child.isFile()) {
        if (files.length < ARTIFACT_FOLDER_MAX_FILES) files.push({ path: relative(folder, full).split(sep).join("/"), file: full })
        else more++
      }
    }
  }
  await walk(folder)
  return { files, more }
}

/**
 * The paths a turn's calls stated they wrote (created, changed, written, renamed to), and the paths its commands named
 * (`mkdir out`, `> /tmp/log`, `cp a b`): evidence, kept only if the path was changed after the turn began. In the
 * order the turn wrote them, each once; a path inside a folder already named goes with the folder.
 */
export async function turnWrites(entries: readonly Entry[], startedAt: number): Promise<string[]> {
  const named: string[] = []
  for (const entry of entries) {
    if (entry.type !== "tool" || !entry.effects) continue
    named.push(...statedWrites(entry.effects))
    for (const effect of entry.effects) if (effect.kind === "command" && effect.named) named.push(...effect.named)
  }
  const fresh: string[] = []
  // The clock a turn's start was read on and the disk's can differ by a moment.
  const since = startedAt - 2_000
  for (const path of new Set(named)) {
    // Git's own files are the repository's, never an output (`>> .git/info/exclude`).
    if (path.split("/").includes(".git")) continue
    const info = await lstat(path).catch(() => undefined)
    if (!info || info.isSymbolicLink() || !(info.isFile() || info.isDirectory())) continue
    if (info.isDirectory() && !keepableFolder(path)) continue
    if (info.mtimeMs >= since || info.ctimeMs >= since) fresh.push(path)
  }
  return fresh.filter((path) => !fresh.some((other) => other !== path && path.startsWith(`${other}/`)))
}

/** The most of a turn's changed files one look takes: past it, the rest aren't the turn's outputs but a tool's churn. */
const CHANGES_MAX = 2_000
/** How deep a scratch folder (`/tmp`) is looked into for what the turn left there. */
const SCRATCH_DEPTH = 4
/** What tools and harnesses keep in a scratch folder for themselves, never a turn's output. */
const SCRATCH_NOISE = /^(node-compile-cache|v8-compile-cache|jiti|tsx-|bun-|npm-|pip-|uv-|yarn-|pnpm-|corepack|opencode|claude|codex|cursor|grok|devin|antigravity|mako|chromium|chrome|puppeteer|playwright|systemd-|snap-|hsperfdata|tmux-|ssh-|gopath|go-build|rustc|cargo|core\.|\d+$)/i

/**
 * The files a turn left that no tool's effect named: in its repository, those Git doesn't track (untracked, or
 * ignored, an ignored folder whole) that changed after the turn began; in each of `scratch` (a cloud machine's
 * `/tmp`, which only its own Threads write), files this user changed since. A shell command's writes name no file
 * (`> out/chart.png` inside a script, a program's own output), so this reads the disk, the same for every harness.
 * Never a hidden file or folder (settings, caches, `.env`), a folder tools rebuild (`UNKEPT_FOLDERS`), or a link.
 */
export async function turnChanges(git: Git, cwd: string | undefined, startedAt: number, scratch: readonly string[]): Promise<string[]> {
  const since = startedAt - 2_000
  const changed: string[] = []
  const fresh = (info: { mtimeMs: number; ctimeMs: number }) => info.mtimeMs >= since || info.ctimeMs >= since
  const hidden = (path: string) => path.split("/").some((part) => part.startsWith(".") && part !== "." && part !== "..")
  const unkept = (path: string) => path.split("/").some((part) => UNKEPT_FOLDERS.has(part))
  const root = cwd ? await git.run({ cwd, args: ["rev-parse", "--show-toplevel"], read: true, idle: true, codes: [0, 128] }).then((ran) => (ran.code === 0 ? ran.stdout.toString("utf8").trim() : undefined), () => undefined) : undefined
  if (root) {
    const listed = async (args: string[]) => {
      const ran = await git.run({ cwd: root, args: ["ls-files", "-z", "--others", "--exclude-standard", ...args], read: true, idle: true, codes: [0] }).catch(() => undefined)
      return (ran?.stdout.toString("utf8") ?? "").split("\0").filter(Boolean).slice(0, CHANGES_MAX)
    }
    for (const name of [...(await listed([])), ...(await listed(["--ignored", "--directory"]))]) {
      const folder = name.endsWith("/")
      const path = join(root, name.replace(/\/$/, ""))
      if (hidden(name) || unkept(name)) continue
      const info = await lstat(path).catch(() => undefined)
      if (!info || info.isSymbolicLink()) continue
      if (folder && info.isDirectory()) {
        if (keepableFolder(path) && (await changedWithin(path, since))) changed.push(path)
      } else if (info.isFile() && fresh(info)) changed.push(path)
      if (changed.length >= CHANGES_MAX) break
    }
  }
  const uid = process.getuid?.()
  for (const top of scratch) {
    const walk = async (at: string, depth: number): Promise<void> => {
      for (const child of await readdir(at, { withFileTypes: true }).catch(() => [])) {
        if (changed.length >= CHANGES_MAX) return
        if (child.name.startsWith(".") || UNKEPT_FOLDERS.has(child.name) || (depth === 0 && SCRATCH_NOISE.test(child.name))) continue
        const path = join(at, child.name)
        if (child.isDirectory() && depth < SCRATCH_DEPTH) await walk(path, depth + 1)
        else if (child.isFile()) {
          const info = await lstat(path).catch(() => undefined)
          if (info?.isFile() && fresh(info) && (uid === undefined || info.uid === uid)) changed.push(path)
        }
      }
    }
    await walk(top, 0)
  }
  return changed
}

/** Whether any file in `folder` (not in a hidden folder or one tools rebuild) changed since `since`. */
async function changedWithin(folder: string, since: number): Promise<boolean> {
  const { files } = await folderFiles(folder)
  for (const { file } of files) {
    const info = await lstat(file).catch(() => undefined)
    if (info && (info.mtimeMs >= since || info.ctimeMs >= since)) return true
  }
  return false
}

/** A folder that's an output, not a place: never `/`, a home, the temporary folder itself, or a folder tools rebuild. */
function keepableFolder(path: string): boolean {
  const places = new Set(["/", homedir(), tmpdir(), "/tmp", "/private/tmp", "/var/tmp", "/Users", "/home", "/root", "/workspace"])
  return !places.has(path) && !UNKEPT_FOLDERS.has(basename(path)) && !path.split("/").includes(".git")
}

/**
 * Which of `paths` a Thread's save won't carry, as its repository at `cwd` sees them: outside it, ignored by it, or
 * untracked and larger than a save takes (`DEVICE_CHECKPOINT_FILE_MAX_BYTES`). A folder is unsaved when it's outside
 * or ignored. With no repository, every path is.
 */
export async function unsavedPaths(git: Git, cwd: string | undefined, paths: readonly string[]): Promise<Set<string>> {
  if (!paths.length) return new Set()
  const read = async (args: string[], input?: string) => {
    const ran = await git.run({ cwd: cwd!, args, read: true, idle: true, codes: [0, 1, 128], ...(input !== undefined && { input }) })
    return ran.code === 0 ? ran.stdout.toString("utf8") : undefined
  }
  const root = cwd ? (await read(["rev-parse", "--show-toplevel"]))?.trim() : undefined
  if (!root) return new Set(paths)
  // Git names its root with links resolved (macOS's /var is /private/var): each path is compared the same way.
  const real = new Map(await Promise.all(paths.map(async (path) => [path, await realpath(path).catch(() => path)] as const)))
  const unsaved = new Set<string>()
  const inside = paths.filter((path) => {
    const within = real.get(path)!.startsWith(`${root}/`)
    if (!within && real.get(path) !== root) unsaved.add(path)
    return within
  })
  if (!inside.length) return unsaved
  const relatives = new Map(inside.map((path) => [relative(root, real.get(path)!).split(sep).join("/"), path]))
  const listed = (text: string | undefined) => new Set((text ?? "").split("\0").filter(Boolean).map((each) => each.replace(/\/$/, "")))
  const ignored = listed(await read(["-C", root, "check-ignore", "-z", "--stdin"], `${[...relatives.keys()].join("\0")}\0`))
  const tracked = listed(await read(["-C", root, "ls-files", "-z", "--", ...relatives.keys()]))
  for (const [name, path] of relatives) {
    if (ignored.has(name)) unsaved.add(path)
    else if (!tracked.has(name)) {
      const info = await stat(path).catch(() => undefined)
      if (info?.isFile() && info.size > DEVICE_CHECKPOINT_FILE_MAX_BYTES) unsaved.add(path)
    }
  }
  return unsaved
}

/**
 * A page that draws a video's frame a second in (or halfway, if shorter) at most 640 wide, as a JPEG data URL, which
 * `window.poster` resolves to (or `error`). Chromium is asked for it once it's drawn, over its DevTools socket: a dump
 * of the page's DOM comes as its clock says, and a busy machine decodes the frame after.
 */
const POSTER_PAGE = `<!doctype html><video id=v muted preload=auto></video><canvas id=c></canvas><script>
const v = document.getElementById("v")
window.poster = new Promise((done) => {
  v.onloadeddata = () => { v.currentTime = Math.min(1, v.duration / 2) }
  v.onseeked = () => {
    const c = document.getElementById("c"), scale = Math.min(1, 640 / v.videoWidth)
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
    c.getContext("2d").drawImage(v, 0, 0, c.width, c.height)
    try { done(c.toDataURL("image/jpeg", 0.85)) } catch { done("error") }
  }
  v.onerror = () => done("error")
})
v.src = decodeURIComponent(location.hash.slice(1))
</script>`

const PosterValue = z.lazy(() => z.object({ result: z.object({ value: z.string() }).loose() }).loose())
const TargetCreated = z.lazy(() => z.object({ targetId: z.string() }).loose())
const TargetAttached = z.lazy(() => z.object({ sessionId: z.string() }).loose())
/** What the poster's DevTools calls answer: one of the shapes it reads, or any other object (`Browser.close`'s). */
const DevToolsResult = z.lazy(() => z.union([TargetCreated, TargetAttached, PosterValue, z.object({}).loose()]))
type DevToolsResult = z.infer<typeof DevToolsResult>
const DevToolsAnswer = z.lazy(() => z.object({ id: z.number().optional(), result: DevToolsResult.optional(), error: z.object({ message: z.string() }).loose().optional() }).loose())
/** The calls the poster makes, each with its parameters. */
type DevToolsCall =
  | { method: "Target.createTarget"; params: { url: string } }
  | { method: "Target.attachToTarget"; params: { targetId: string; flatten: true } }
  | { method: "Runtime.evaluate"; params: { expression: string; awaitPromise: true; returnByValue: true }; sessionId: string }
  | { method: "Browser.close"; params: Record<string, never> }

/**
 * A video's poster frame, drawn by headless Chromium from `POSTER_PAGE` in a folder of its own, removed after: started
 * with its DevTools on a port it picks, asked over that socket for the page's `window.poster` once it's drawn, then
 * closed. Within `timeout`, which ends Chromium whatever it's doing.
 */
async function chromiumPoster(path: string, folder: string, timeout: number): Promise<Buffer | undefined> {
  await mkdir(folder, { recursive: true })
  const began = Date.now()
  const profile = join(folder, "profile")
  let socket: WebSocket | undefined
  try {
    const page = join(folder, "poster.html")
    await writeFile(page, POSTER_PAGE)
    // Its own profile, and no sandbox of its own: it reads only this page and the video, as the machine's user that made it.
    const args = ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run", "--mute-audio", "--allow-file-access-from-files", ...ownProfileChromiumFlags(), `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"]
    let ended: string | undefined
    const ran = hostCommand("chromium", args, { timeout, maxBuffer: 1024 * 1024 }).then(() => void (ended = "it ended"), (error: Error) => void (ended = error.message.slice(0, 300)))
    // Chromium names its socket in the profile once it listens.
    let address: string | undefined
    while (!address && !ended && Date.now() - began < timeout) {
      const [port, route] = (await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")
      if (port && route) address = `ws://127.0.0.1:${port}${route}`
      else await new Promise((done) => setTimeout(done, 100))
    }
    if (!address) throw new Error(ended ?? "its DevTools never listened")
    const open = new WebSocket(address)
    socket = open
    const waiting = new Map<number, { done: (result: DevToolsResult) => void; fail: (error: Error) => void }>()
    let next = 0
    open.addEventListener("message", (event) => {
      const answer = DevToolsAnswer.safeParse(JSON.parse(String(event.data)))
      const call = answer.success && answer.data.id !== undefined ? waiting.get(answer.data.id) : undefined
      if (!call || !answer.success) return
      if (answer.data.error) call.fail(new Error(answer.data.error.message))
      else call.done(answer.data.result ?? {})
    })
    const gone = new Promise<never>((_, fail) => {
      open.addEventListener("close", () => fail(new Error("its DevTools socket closed")))
      open.addEventListener("error", () => fail(new Error("its DevTools socket failed")))
      void ran.then(() => fail(new Error(ended ?? "it ended")))
    })
    await Promise.race([new Promise((done) => open.addEventListener("open", done, { once: true })), gone])
    const send = (call: DevToolsCall) =>
      Promise.race([new Promise<DevToolsResult>((done, fail) => {
        const id = ++next
        waiting.set(id, { done, fail })
        open.send(JSON.stringify({ id, ...call }))
      }), gone])
    const { targetId } = TargetCreated.parse(await send({ method: "Target.createTarget", params: { url: `${pathToFileURL(page).href}#${encodeURIComponent(pathToFileURL(path).href)}` } }))
    const { sessionId } = TargetAttached.parse(await send({ method: "Target.attachToTarget", params: { targetId, flatten: true } }))
    const expression = "(async () => { while (!window.poster) await new Promise((done) => setTimeout(done, 50)); return await window.poster })()"
    const value = PosterValue.parse(await send({ method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true }, sessionId })).result.value
    await send({ method: "Browser.close", params: {} }).catch(() => undefined)
    await ran
    const data = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(value)?.[1]
    if (!data) hostLog("artifacts", "Chromium drew no poster", { path, ms: Date.now() - began, said: value.slice(0, 100) })
    return data ? Buffer.from(data, "base64") : undefined
  } catch (error) {
    hostLog("artifacts", "Chromium drew no poster", { path, ms: Date.now() - began, error: errorMessage({ error }).slice(0, 300) })
    return undefined
  } finally {
    socket?.close()
    await rm(folder, { recursive: true, force: true })
  }
}

/** How long making one preview may take before it's let go. */
const PREVIEW_MS = 20_000
/** And a browser's, which starts itself first, on a machine that may be busy with the turn's other copies. */
const POSTER_MS = 60_000

/** The video helper's poster code, loaded at the first video a turn writes, not with every host's start. */
const posterCode = () => import("@mako/control-runtime/video-poster")

/** Writes a video's frame to `output` as a JPEG at most `side` on its longer side; false when it couldn't. */
export type PosterTaker = (video: string, output: string, side: number, timeoutMs: number) => Promise<boolean>

/**
 * Mako's video helper (`mako-video poster`), where it is installed: on a Mac AVFoundation decodes the frame on the
 * media engine, about a tenth of FFmpeg's CPU and a twentieth of its memory for a 4K recording; on Linux OpenH264
 * decodes one key frame, where a cloud machine would otherwise start Chromium.
 */
const helperPoster: PosterTaker = async (video, output, side, timeoutMs) => {
  const code = await posterCode()
  const helper = code.videoPosterHelper()
  return helper ? code.videoPoster(helper, video, output, side, timeoutMs) : false
}

/** A preview's longer side, in pixels. */
const PREVIEW_SIDE = 640

/**
 * A small picture of a video (a frame from its first second) or a PDF (its first page), when a tool that makes one is
 * here: Mako's video helper, else `ffmpeg`, else Chromium (a cloud machine's) for a video; `pdftoppm` for a PDF, or on
 * a Mac its own `sips`. Into `folder`; undefined when none could.
 */
export async function previewOf(path: string, mime: string, folder: string, takePoster: PosterTaker = helperPoster): Promise<string | undefined> {
  const video = mime.startsWith("video/")
  if (!video && mime !== "application/pdf") return undefined
  await mkdir(folder, { recursive: true })
  const out = join(folder, `preview-${createHash("sha256").update(path).digest("hex").slice(0, 12)}`)
  const made = async (file: string) => ((await stat(file).catch(() => undefined))?.size ? file : undefined)
  const run = (command: string, args: string[]) => hostCommand(command, args, { timeout: PREVIEW_MS, maxBuffer: 64 * 1024 }).then(() => true, () => false)
  if (video && (await takePoster(path, `${out}.jpg`, PREVIEW_SIDE, PREVIEW_MS).catch(() => false))) {
    const file = await made(`${out}.jpg`)
    if (file) return file
  }
  if (video && (await run("ffmpeg", ["-v", "error", "-y", "-ss", "1", "-i", path, "-frames:v", "1", "-vf", `scale='min(${PREVIEW_SIDE},iw)':-2`, `${out}.jpg`]))) return made(`${out}.jpg`)
  // A cloud machine has no FFmpeg, but has Chromium, which decodes what a browser plays (H.264, VP9, AV1).
  if (video && !onMac()) {
    const poster = await chromiumPoster(path, `${out}-page`, POSTER_MS)
    if (poster) {
      await writeFile(`${out}.jpg`, poster)
      return made(`${out}.jpg`)
    }
  }
  if (!video && (await run("pdftoppm", ["-png", "-r", "48", "-f", "1", "-l", "1", "-singlefile", path, out]))) return made(`${out}.png`)
  // Quick Look's `qlmanage` waits forever on a PDF it can't read; `sips` says so at once.
  if (!video && onMac() && (await run("sips", ["-s", "format", "png", "-Z", String(PREVIEW_SIDE), path, "--out", `${out}.png`]))) return made(`${out}.png`)
  return undefined
}
