#!/usr/bin/env node
// The control media baseline: capture, encode, recording and live video, one command per platform, so the same matrix
// runs again as an after-measurement and on a cloud machine. It only orchestrates the benchmarks that measure each
// piece; each case's own JSON is kept whole beside the exact command that made it.
//
//   macOS, on this Mac:            node scripts/bench-control-media.mjs
//   Linux, in a 2-CPU 4 GB Docker
//   container (an example):    node scripts/bench-control-media.mjs --platform=linux
//   Linux, natively (a machine
//   with Chromium, Xvfb, FFmpeg
//   and the helper's build deps):  node scripts/bench-control-media.mjs --inside
//
// Options: --out=<file.json> (default: $MAKO_THREAD_DATA_DIR or the temp folder), --only=<group,...> (cdp, video,
// recording, encode, window, xvfb, tab, preview), --quick (fewer cases, shorter), --image-only (Linux: build the
// container's image and stop), --lock (each case under
// `lockf /tmp/mako-heavy.lock` on macOS; the Linux container run takes the lock as a whole).
//
// Prerequisites: `npm run build:control-runtime`, `node scripts/build-video-helper.mjs` (macOS; the container builds
// its own) and, for the `preview` group on macOS, `tsgo -b tsconfig.electron.json && node scripts/build-preload.mjs`.
// Chromium is a scratch Chrome for Testing (Playwright's cache, or MAKO_BENCH_CHROME) with its own profile; no person's
// browser, screen or window is captured. The Mac's ScreenCaptureKit case captures only a window it opens itself.
import { execFileSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync } from "node:fs"
import { availableParallelism, cpus, homedir, loadavg, tmpdir, totalmem } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { caseErrors } from "./lib/bench-media-frames.mjs"
import { ownProfileChromiumFlags } from "@mako/control-runtime/chromium-flags"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const flag = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=").slice(1).join("=")
const has = (name) => process.argv.includes(`--${name}`)
const inside = has("inside")
const platform = flag("platform") ?? (inside || process.platform === "linux" ? "linux" : "mac")
const quick = has("quick")
const only = flag("only")?.split(",")
const want = (group) => !only || only.includes(group)
const stamp = new Date().toISOString().replace(/[:.]/g, "-")
const out = resolve(flag("out") ?? join(process.env.MAKO_THREAD_DATA_DIR ?? tmpdir(), `control-media-${platform}-${stamp}.json`))
const scratch = mkdtempSync(join(process.env.MAKO_THREAD_SCRATCH_DIR ?? tmpdir(), "mako-media-bench-"))
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places

try {
  mkdirSync(dirname(out), { recursive: true })
  if (platform === "linux" && !inside) await container()
  else await matrix()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

/** Builds the bench image and runs this script inside it, 2 CPUs and 4 GB for repeatability, under the heavy lock. */
async function container() {
  const image = "mako-media-bench:local"
  // Debian's Chromium (as the machine image), Xvfb, the helper's build dependencies, FFmpeg for decode checks only, and
  // a production install of the packages the control runtime's built code imports.
  const dockerfile = `FROM public.ecr.aws/docker/library/node:24.18.0-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation xvfb ffmpeg procps gcc libc6-dev pkg-config \\
      libx11-dev libxext-dev libxdamage-dev libxfixes-dev libxcomposite-dev libopenh264-dev libyuv-dev libturbojpeg0-dev \\
    && rm -rf /var/lib/apt/lists/*
WORKDIR /deps
RUN npm init -y >/dev/null && npm install --no-audit --no-fund --omit=dev ${dependencies().join(" ")} \\
    && ln -s /deps/node_modules /node_modules && mkdir -p /node_modules/@mako && for name in control control-runtime lazy host; do ln -s /src/packages/$name /node_modules/@mako/$name; done
`
  const lock = process.platform === "darwin" ? ["lockf", "/tmp/mako-heavy.lock"] : []
  const build = spawnSync([...lock, "docker", "build", "-t", image, "-"], { input: dockerfile })
  if (build !== 0) throw new Error("the bench image didn't build")
  if (has("image-only")) return
  mkdirSync(dirname(out), { recursive: true })
  const args = ["docker", "run", "--rm", "--cpus=2", "--memory=4g", "--shm-size=1g", "--init",
    "-v", `${repo}:/src:ro`, "--mount", "type=tmpfs,destination=/src/node_modules", "-v", `${dirname(out)}:/out`,
    "-e", "MAKO_BENCH_HOST_LOAD", image, "node", "/src/scripts/bench-control-media.mjs", "--inside", `--out=/out/${relative(dirname(out), out)}`,
    ...process.argv.slice(2).filter((arg) => !arg.startsWith("--platform") && !arg.startsWith("--out") && arg !== "--lock")]
  process.env.MAKO_BENCH_HOST_LOAD = loadavg().map((value) => round(value)).join(",")
  const code = spawnSync([...lock, ...args])
  if (code !== 0) process.exitCode = code
  console.log(`results: ${out}`)
}

/** The versions the control runtime pins, so the container runs the code the checkout does. */
function dependencies() {
  const pins = JSON.parse(readFileSync(join(repo, "packages/control-runtime/package.json"), "utf8")).dependencies
  const control = JSON.parse(readFileSync(join(repo, "packages/control/package.json"), "utf8")).dependencies ?? {}
  return Object.entries({ ...control, ...pins }).filter(([name]) => !name.startsWith("@mako/")).map(([name, version]) => `${name}@${version}`)
}

function spawnSync(command, { input } = {}) {
  try {
    execFileSync(command[0], command.slice(1), { stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"], input })
    return 0
  } catch (error) {
    return error.status ?? 1
  }
}

async function matrix() {
  const linux = platform === "linux"
  const direct = want("preview") && process.env.MAKO_BENCH_DIRECT === "1"
  const needsChrome = want("cdp") || want("recording") || want("video") || direct
  const chrome = process.env.MAKO_BENCH_CHROME ?? (linux ? "/usr/bin/chromium" : needsChrome ? chromeForTesting() : undefined)
  const helper = process.env.MAKO_BENCH_BINARY ?? (linux ? join(scratch, "helper", "mako-video") : join(repo, "build/mako-video"))
  if (linux && !process.env.MAKO_BENCH_BINARY) execFileSync("node", [join(repo, "scripts/build-video-helper.mjs"), "--require", "--output", helper], { stdio: "inherit" })
  if (!existsSync(helper)) throw new Error(`no video helper at ${helper}: run node scripts/build-video-helper.mjs`)
  // The helper as the product starts it, its stderr also kept so each case reads the helper's own summary.
  const wrapper = join(scratch, "mako-video")
  writeFileSync(wrapper, `#!/bin/bash\nexec "$MAKO_BENCH_BINARY" "$@" 2> >(tee -a "$MAKO_BENCH_HELPER_LOG" >&2)\n`)
  chmodSync(wrapper, 0o755)

  const sizes = quick ? [[1280, 800]] : [[1280, 800], [1920, 1080]]
  const rates = quick ? [60] : [30, 60]
  const cases = []
  const node = (script, config, group, extra = {}) => cases.push({ group, script, args: [JSON.stringify(config)], config, ...extra })
  const short = quick ? 6 : 10
  for (const [width, height] of sizes) {
    if (want("cdp")) for (const scene of ["moving", "still"]) node("scripts/bench-control-capture.mjs", { mode: "cdp", width, height, seconds: quick ? 5 : 8, scene }, "cdp")
    if (want("video")) for (const fps of rates) node("scripts/bench-control-capture.mjs", { mode: "video", width, height, fps, seconds: short, scene: "moving" }, "video")
    if (want("recording")) for (const fps of rates) node("scripts/bench-control-capture.mjs", { mode: "recording", width, height, fps, seconds: quick ? 20 : 25, scene: "moving" }, "recording")
    if (want("encode")) {
      for (const fps of rates) node("scripts/bench-video-helper-encode.mjs", { mode: "frames", width, height, fps, seconds: short }, "encode")
      node("scripts/bench-video-helper-encode.mjs", { mode: "frames-recording", width, height, fps: 60, seconds: short }, "encode")
    }
    if (!linux && want("window")) for (const fps of rates) node("scripts/bench-video-helper-encode.mjs", { mode: "window", width: width / 2, height: height / 2, fps, seconds: short }, "window")
    if (linux && want("xvfb")) for (const fps of rates) node("scripts/bench-video-helper.mjs", { mode: "helper", width, height, fps, seconds: short }, "xvfb")
    if (linux && want("tab")) for (const fps of rates) for (const mode of ["frames", "extension"]) node("scripts/bench-machine-tab-video.mjs", { mode, width, height, fps, seconds: short }, "tab")
  }
  // Still content: what each path costs and sends when nothing moves.
  const [w0, h0] = sizes[0]
  if (want("video")) node("scripts/bench-control-capture.mjs", { mode: "video", width: w0, height: h0, fps: 30, seconds: short, scene: "still" }, "video")
  if (want("recording")) node("scripts/bench-control-capture.mjs", { mode: "recording", width: w0, height: h0, fps: 60, seconds: 20, scene: "still" }, "recording")
  if (!linux && want("window")) node("scripts/bench-video-helper-encode.mjs", { mode: "window", width: w0 / 2, height: h0 / 2, fps: 30, seconds: short, scene: "still" }, "window")
  if (linux && want("xvfb")) node("scripts/bench-video-helper.mjs", { mode: "helper", width: w0, height: h0, fps: 30, seconds: short, scene: "still" }, "xvfb")
  if (linux && want("tab")) for (const mode of ["frames", "extension"]) node("scripts/bench-machine-tab-video.mjs", { mode, width: w0, height: h0, fps: 30, seconds: short, scene: "static" }, "tab")
  // The desk's own preview and recording through the Electron viewer (the local preview path), 1920×1080 fixed.
  if (!linux && want("preview")) {
    const seconds = quick ? 10 : 20
    cases.push({ group: "preview", script: "scripts/audit-control-preview.mjs", args: ["--shared-host", `--seconds=${seconds}`], audit: true, config: { path: "desk", seconds } })
    cases.push({ group: "preview", script: "scripts/audit-control-preview.mjs", args: ["--shared-host", "--recording", `--seconds=${seconds}`], audit: true, config: { path: "desk+recording", seconds } })
    // Opt into an extra Chrome process to measure the direct CDP path.
    if (direct)
      cases.push({ group: "preview", script: "scripts/audit-control-preview.mjs", args: ["--shared-host", `--seconds=${seconds}`], audit: true, direct: true, config: { path: "direct-cdp", seconds } })
  }

  if (only) for (const name of only) {
    if (!cases.some(item => item.group === name)) throw new Error(`No ${name} cases for ${platform}`)
  }
  const results = {
    platform,
    startedAt: new Date().toISOString(),
    machine: { os: process.platform, arch: process.arch, cpus: availableParallelism(), cpuModel: cpus()[0]?.model, memoryGb: round(totalmem() / 1e9, 1),
      cgroup: linux ? cgroupLimits() : undefined, hostLoadAverage: process.env.MAKO_BENCH_HOST_LOAD, node: process.version },
    cases: [],
  }
  const skip = new Map()
  for (const [index, item] of cases.entries()) {
    const label = `${item.group} ${JSON.stringify(item.config)}`
    if (skip.has(item.group)) {
      results.cases.push({ group: item.group, config: item.config, skipped: skip.get(item.group) })
      continue
    }
    const helperLog = join(scratch, `helper-${index}.log`)
    const env = { ...process.env, MAKO_VIDEO_HELPER: wrapper, MAKO_BENCH_BINARY: helper, MAKO_BENCH_HELPER_LOG: helperLog, MAKO_BENCH_SCRATCH: scratch }
    let directChrome
    const args = [...item.args]
    if (item.direct) {
      directChrome = await scratchChrome(chrome)
      args.push(`--direct=${directChrome.port}`)
    }
    if (item.script.endsWith("bench-control-capture.mjs")) args[0] = JSON.stringify({ ...item.config, chrome })
    if (item.script.endsWith("bench-video-helper-encode.mjs")) args[0] = JSON.stringify({ ...item.config, helper })
    const command = ["node", item.script, ...args]
    const shown = ["node", item.script, ...item.args.map((arg) => (arg.startsWith("{") ? `'${arg}'` : arg)), ...(item.direct ? ["--direct=<scratch Chrome's debugging port>"] : [])].join(" ")
    const loadBefore = loadavg().map((value) => round(value))
    console.error(`[${index + 1}/${cases.length}] ${label}`)
    const started = Date.now()
    const run = await runCase(command, env, has("lock") && !linux).finally(() => directChrome?.stop())
    const entry = { group: item.group, config: item.config, command: shown, loadAverageBefore: loadBefore, loadAverageAfter: loadavg().map((value) => round(value)), wallSeconds: round((Date.now() - started) / 1000, 1), exit: run.code }
    if (item.audit) Object.assign(entry, auditResult(run.stdout, run.stderr))
    else {
      const line = run.stdout.trim().split("\n").reverse().find((text) => text.startsWith("{"))
      if (line) {
        try {
          entry.result = JSON.parse(line)
          // The last helper can finish after the capture script prints. Closing its inherited pipes ends runCase.
          if (["video", "recording"].includes(item.group)) {
            const log = existsSync(helperLog) ? readFileSync(helperLog, "utf8") : ""
            entry.result.helperSummary = log.split("\n").filter(row => row.startsWith("{")).map(row => JSON.parse(row))
          }
        } catch (error) {
          entry.error = error.message
        }
      } else entry.error = (run.stderr || run.stdout).trim().split("\n").slice(-6).join("\n") || "No result"
    }
    if (entry.result) {
      const problems = caseErrors(entry.result)
      if (problems.length) entry.error = problems.join(", ")
    }
    if (run.code !== 0) entry.error ??= `Exit ${run.code ?? run.signal}`
    if (entry.error) {
      process.exitCode = 1
      console.error(entry.error)
    }
    // A window capture refused (no Screen Recording) is refused for every size: say so once and skip the rest.
    if (item.group === "window" && entry.result && entry.result.captured === false) skip.set("window", entry.result.reason)
    results.cases.push(entry)
    writeFileSync(out, JSON.stringify(results, null, 2))
  }
  results.endedAt = new Date().toISOString()
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify(results, null, 2))
  console.log(JSON.stringify(summary(results), null, 2))
  console.error(`results: ${out}`)
}

function runCase(command, env, lock) {
  const full = lock ? ["lockf", "/tmp/mako-heavy.lock", ...command] : command
  return new Promise((done) => {
    const child = spawn(full[0], full.slice(1), { cwd: repo, env, detached: true, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = "", stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-20_000)
    })
    // A case under the lock may first wait for other agents' heavy work, so it gets longer before it's given up on.
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch (error) {
        if (error.code !== "ESRCH") throw error
      }
    }, (lock ? 45 : 6) * 60_000)
    child.on("error", error => { stderr += error.message })
    child.on("close", (code, signal) => {
      clearTimeout(timer)
      done({ code, signal, stdout, stderr })
    })
  })
}

/** The Electron audit's own report (result.json, animation.json in the folder it names), reduced to what the baseline reads. */
function auditResult(stdout, stderr) {
  const folder = /Preview measurement artifacts: (\S+)/.exec(stdout + stderr)?.[1]
  const read = (name) => {
    try {
      return JSON.parse(readFileSync(join(folder, name), "utf8"))
    } catch {
      return undefined
    }
  }
  const report = folder && read("result.json")
  const animation = folder && read("animation.json")
  if (!report && !animation) return { error: (stderr || stdout).trim().split("\n").slice(-8).join("\n") }
  const anim = report?.animated ?? animation
  const reduced = {
    result: {
      boundary: report?.boundary,
      machine: report?.machine,
      shownFps: anim && round(anim.fps, 1),
      fixtureStepsPerSecond: anim && round(anim.fixtureStepsPerSecond, 1),
      gapsMs: anim?.gapsMs,
      stages: anim?.stages,
      reads: anim?.reads,
      transfer: anim && { reads: anim.reads?.count, framesRead: anim.framesRead, wireBytes: anim.wireBytes, decodedBytes: anim.decodedBytes, mbitPerS: anim.wireBytes ? round((anim.wireBytes * 8) / (anim.elapsedMs / 1000) / 1e6) : undefined },
      startupMs: anim?.startupMs,
      cpuCoreEquivalent: anim && round(anim.cpuCoreEquivalent),
      viewerCores: anim?.viewerCores,
      hostCpuCoreEquivalent: anim && round(anim.hostCpuCoreEquivalent),
      resources: anim?.resources,
      inputToVisibleMs: report?.inputToVisibleMs,
      recording: report?.recording && { ...report.recording, video: undefined, timeline: undefined },
      recordedMarkers: report?.recordedMarkers,
    },
  }
  // The recording's own stage totals, from its timeline file, while the audit's folder still exists.
  const timeline = report?.recording?.timeline
  if (timeline && existsSync(timeline)) {
    const data = JSON.parse(readFileSync(timeline, "utf8"))
    reduced.result.recordingTimeline = { encodingTiming: { ...data.encodingTiming, progress: undefined }, frameRate: data.frameRate, sourceFrames: Array.isArray(data.frames) ? data.frames.length : data.frames, encodedFrames: data.encodedFrames, submittedFrames: data.submittedFrames }
  }
  if (report?.recording?.video && existsSync(report.recording.video)) {
    try {
      const frames = execFileSync("ffmpeg", ["-v", "error", "-i", report.recording.video, "-fps_mode", "passthrough", "-an", "-f", "framemd5", "-"], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
        .split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1).trim())
      let changed = 0, last
      for (const hash of frames) {
        if (hash === last) continue
        changed++
        last = hash
      }
      reduced.result.recordingDecoded = { frames: frames.length, changedFrames: changed }
    } catch (error) {
      reduced.result.recordingDecoded = { error: String(error.message).slice(0, 200) }
    }
  }
  reduced.result.artifacts = folder
  return reduced
}

/** A scratch Chrome for Testing with its own profile and a debugging port, for the direct-CDP preview path. */
async function scratchChrome(executable) {
  const profile = mkdtempSync(join(scratch, "chrome-"))
  const child = spawn(executable, ["--headless=new", `--user-data-dir=${profile}`, ...ownProfileChromiumFlags(), `--remote-debugging-port=${process.env.MAKO_BENCH_PORT ?? 0}`, "--window-size=1920,1080",
    "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] })
  const port = await new Promise((done, fail) => {
    let text = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      fail(new Error("Scratch Chrome did not start"))
    }, 30_000)
    child.once("error", error => { clearTimeout(timer); fail(error) })
    child.once("exit", () => {
      clearTimeout(timer)
      fail(new Error("Scratch Chrome exited during launch"))
    })
    child.stderr.on("data", (chunk) => {
      text += chunk
      const found = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(text)
      if (!found) return
      clearTimeout(timer)
      child.stderr.removeAllListeners("data")
      child.stderr.resume()
      done(Number(found[1]))
    })
  })
  return { port, stop: () => child.kill("SIGKILL") }
}

/** Playwright's newest Chrome for Testing, which is no person's browser. */
function chromeForTesting() {
  const cache = join(homedir(), "Library/Caches/ms-playwright")
  const builds = existsSync(cache) ? readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1])) : []
  for (const build of builds) {
    const app = join(cache, build, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
    if (existsSync(app)) return app
  }
  throw new Error("no Chrome for Testing: set MAKO_BENCH_CHROME to a scratch Chromium (npx playwright install chromium)")
}

function cgroupLimits() {
  try {
    const [quota, period] = readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(" ")
    const memory = readFileSync("/sys/fs/cgroup/memory.max", "utf8").trim()
    return { cpus: quota === "max" ? null : Number(quota) / Number(period), memoryGb: memory === "max" ? null : round(Number(memory) / 2 ** 30, 1) }
  } catch {
    return undefined
  }
}

/** One line per case: the numbers the baseline's tables read. */
function summary(results) {
  return results.cases.map((entry) => {
    const r = entry.result ?? {}
    const c = entry.config
    const key = `${entry.group} ${c.mode ?? c.path ?? ""} ${c.width ?? ""}x${c.height ?? ""} ${c.fps ?? ""} ${c.scene ?? ""}`.replace(/\s+/g, " ").trim()
    if (entry.skipped) return { case: key, skipped: entry.skipped }
    if (entry.error) return { case: key, error: entry.error.split("\n").at(-1) }
    if (entry.group === "cdp") return { case: key, fps: r.screencast?.fps, distinct: r.screencast?.distinctFps, drawToHostMs: r.screencast?.drawToHostMs, jpegKb: r.screencast?.jpegKb }
    if (entry.group === "recording") return { case: key, encodedFps: r.decoded?.encodedFps, changedFps: r.decoded?.changedFps, distinctFps: r.decoded?.distinctFps, stages: r.receipt?.frameRate }
    if (entry.group === "video") return { case: key, receivedFps: r.receivedFps, distinctFps: r.decoded?.distinctFps, age: r.frameAgeMs, mbit: r.mbitPerS }
    if (entry.group === "preview") return { case: key, fps: r.shownFps, recordedDistinctFps: r.recordedMarkers?.distinctFps }
    return { case: key, ...Object.fromEntries(Object.entries(r).filter(([name]) => /fps|Ms|kbps|cpu|mbit|lag/i.test(name))) }
  })
}
