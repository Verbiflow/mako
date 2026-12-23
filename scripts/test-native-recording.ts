import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NativeRecordings, nativeRecordingRate, type NativeDriverCall } from "../packages/control-runtime/src/native-recording.js"
import { Mp4Writer, mp4KeyFrameGap } from "../packages/control-runtime/src/mp4.js"
import type { ComputerDriverClient } from "../packages/control-runtime/src/computer-driver-client.js"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"
import { recordingTrimGuidance } from "../packages/control/src/control/recording.js"
const target = { kind: "window" as const, pid: 42, window_id: 7 }
const tools: Tool[] = [
  {
    name: "start_recording",
    inputSchema: {
      type: "object",
      properties: { window_target: {}, recording_id: {} },
    },
  },
  {
    name: "stop_recording",
    inputSchema: { type: "object", properties: { recording_id: {} } },
  },
]
// The control session names its driver session on every call it makes.
const inSession = (driver: ComputerDriverClient, session: string): NativeDriverCall =>
  (name, args, timeout) => driver.callTool(name, { ...args, session }, { timeout })
const directory = await mkdtemp(join(tmpdir(), "native-recording-lifecycle-"))
for (const fault of ["none", "lost-receipt", "wrong-id", "wrong-pid", "wrong-window"]) {
  const manager = new NativeRecordings(undefined)
  const calls: Array<{
    name: string
    args: Record<string, import("@mako/host/contracts/json").JsonValue>
  }> = []
  let recordingId = "",
    output = ""
  const driver: ComputerDriverClient = {
    async listTools() {
      return tools
    },
    onClose() {
      throw new Error("Do not replace the host lifecycle listener")
    },
    async close() {},
    async callTool(name, args) {
      calls.push({ name, args })
      assert.equal(
        args.session,
        "task-session",
        "media and actions share the same native session"
      )
      if (name === "start_recording") {
        recordingId = String(args.recording_id)
        output = String(args.output_dir)
        assert.deepEqual(args.window_target, { pid: 42, window_id: 7 })
        assert.equal(args.capture_actions, false)
        if (fault === "lost-receipt")
          throw new Error("start receipt was lost after dispatch")
      } else
        assert.equal(
          args.recording_id,
          recordingId,
          "stop retains the pre-dispatch identity even without a start receipt"
        )
      return {
        content: [],
        structuredContent: {
          recording_id: name === "start_recording" && fault === "wrong-id" ? "another-recording" : recordingId,
          target: {
            pid: name === "start_recording" && fault === "wrong-pid" ? 43 : 42,
            window_id: name === "start_recording" && fault === "wrong-window" ? 8 : 7,
          },
          generation: 1,
          video_active: name === "start_recording",
          output_dir: output,
          last_video_path: null,
          last_error: null,
        },
      }
    },
  }
  if (fault !== "none")
    await assert.rejects(
      manager.start(
        target,
        { directory },
        inSession(driver, "task-session"),
        tools,
        new AbortController().signal
      ),
      fault === "lost-receipt" ? /receipt was lost/ : /identity changed during startup/
    )
  else {
    const started = await manager.start(
      target,
      { directory },
      inSession(driver, "task-session"),
      tools,
      new AbortController().signal
    )
    assert.throws(
      () => manager.get({ ...target, window_id: 8 }, started.id),
      /does not belong/
    )
    assert.equal(
      manager.get({ window_id: 7, pid: 42, kind: "window" }, started.id).id,
      started.id,
      "Property ordering does not change target identity"
    )
    await assert.rejects(
      manager.start(
        target,
        { directory },
        inSession(driver, "task-session"),
        tools,
        new AbortController().signal
      ),
      /Finish/
    )
    await manager.get(target, started.id).stop()
  }
  await manager.close()
  assert.deepEqual(
    calls.map((call) => call.name),
    ["start_recording", "stop_recording"]
  )
}
const old = new NativeRecordings(undefined)
await assert.rejects(
  old.start(
    target,
    { directory },
    async () => {
      throw new Error("old driver must not receive capture")
    },
    [],
    new AbortController().signal
  ),
  /installed native driver/
)
console.log(
  "Native recording: exact target/session, old-driver refusal, owner handles, duplicate start and lost-receipt cleanup passed"
)

// Requested source rate reaches only drivers that declare it. Unsupported rates
// refuse before creating media or dispatching start, including old fixed-rate drivers.
assert.deepEqual(nativeRecordingRate(tools[0]), {maxFps:30, configurable:false})
for (const maxFps of [5, 60]) {
  const catalog: Tool[] = [{ ...tools[0], inputSchema: {
    type: "object", properties: { ...tools[0].inputSchema.properties,
      fps: {type:"integer", minimum:1, maximum:maxFps},
    },
  }}, tools[1]]
  assert.deepEqual(nativeRecordingRate(catalog[0]), {maxFps, configurable:true})
  const manager = new NativeRecordings(undefined)
  let starts = 0
  let id = ""
  let output = ""
  let requested = 0
  const driver: ComputerDriverClient = {
    listTools: async () => catalog, onClose() {}, async close() {},
    async callTool(name, args) {
      if (name === "start_recording") {
        starts++
        id = String(args.recording_id)
        output = String(args.output_dir)
        requested = Number(args.fps)
      }
      return { content: [], structuredContent: {
        generation:1, recording_id:id, target, video_active:name === "start_recording",
        output_dir:output, last_video_path:null, last_error:null, fps:requested,
      }}
    },
  }
  await assert.rejects(manager.start(target, {directory, fps:maxFps+1}, inSession(driver, "rates"), catalog, new AbortController().signal), {code:"unsupported", outcome:"not-dispatched"})
  assert.equal(starts, 0)
  const receipt = await manager.start(target, {directory}, inSession(driver, "rates"), catalog, new AbortController().signal)
  assert.equal(requested, maxFps)
  await manager.get(target, receipt.id).stop()
  await manager.close()
}
console.log("Native recording source rate: 5/60 fps backend ceilings, negotiated defaults and refusal before dispatch passed")

{
  // On X11 the helper captures the window into the recording's MP4; the driver is asked for its action journal only
  // (no video of its own, so no FFmpeg), and stopping ends both.
  process.env.MAKO_VIDEO_HELPER = fileURLToPath(new URL("fixtures/fake-video-helper.mjs", import.meta.url))
  process.env.FAKE_VIDEO_LOG = join(directory, "helper.jsonl")
  const manager = new NativeRecordings({ session: "x11", compositor: "other", xwayland: false })
  const calls: Array<{ name: string; args: Record<string, import("@mako/host/contracts/json").JsonValue> }> = []
  const driver: ComputerDriverClient = {
    listTools: async () => tools,
    onClose() {
      throw new Error("Do not replace the host lifecycle listener")
    },
    async close() {},
    async callTool(name, args) {
      calls.push({ name, args })
      return { content: [], structuredContent: {} }
    },
  }
  await assert.rejects(manager.start(target, { directory, fps: 31 }, inSession(driver, "helper"), tools, new AbortController().signal), { code: "unsupported", outcome: "not-dispatched" })
  const receipt = await manager.start(target, { directory, fps: 30, idle: "keep" }, inSession(driver, "helper"), tools, new AbortController().signal)
  assert.equal(receipt.status, "recording")
  const started = calls.find((call) => call.name === "start_recording")
  assert.equal(started?.args.record_video, false, "the driver records no video")
  assert.deepEqual(started?.args.window_target, { pid: 42, window_id: 7 })
  assert.deepEqual(JSON.parse(readFileSync(process.env.FAKE_VIDEO_LOG, "utf8").split("\n")[0]!).args.slice(0, 2), ["window", "7"], "the helper captures the window by its id")
  await manager.get(target, receipt.id).stop()
  const done = await manager.get(target, receipt.id).settled()
  assert.equal(done.status, "finished", JSON.stringify(done))
  assert.ok(calls.some((call) => call.name === "stop_recording" && call.args.recording_id === receipt.id), "the journal is closed")
  assert.ok(done.video?.endsWith("recording.mp4"))
  // A plain ffmpeg cut re-encodes with libx264: 27 times the CPU of the hardware encoder, 500 times a stream copy.
  assert.match(done.trim ?? "", /-c copy .*key frame before A, up to \d+\.\d s earlier here\..*h264_videotoolbox.*h264_nvenc.*h264_vaapi.*libx264 -preset ultrafast/, "the receipt says how to cut a clip from its video cheaply")
  assert.ok(done.trim!.length < 400, "and says it briefly")
  await manager.close()
}
if (process.platform === "linux") {
  // On Wayland the shared monitor is recorded with the screen's own pointer in the picture, and the driver is asked
  // for nothing. (On a Mac the helper captures windows by id whatever desktop is named.)
  process.env.XDG_STATE_HOME = join(directory, "state")
  const manager = new NativeRecordings({ session: "wayland", compositor: "wlroots", xwayland: false })
  const names: string[] = []
  const driver: ComputerDriverClient = {
    listTools: async () => tools,
    onClose() {
      throw new Error("Do not replace the host lifecycle listener")
    },
    async close() {},
    async callTool(name) {
      names.push(name)
      return { content: [], structuredContent: {} }
    },
  }
  const receipt = await manager.start(target, { directory, fps: 30, idle: "keep" }, inSession(driver, "portal"), tools, new AbortController().signal)
  const started = readFileSync(process.env.FAKE_VIDEO_LOG!, "utf8").trim().split("\n").map((line): { args?: string[] } => JSON.parse(line)).findLast((entry) => entry.args)
  assert.deepEqual(started?.args?.slice(0, 9), ["portal", "--types", "monitor", "--restore", join(directory, "state", "mako", "portal-monitor.token"), "--still", "screenshot", "--cursor", "embedded"])
  await manager.get(target, receipt.id).stop()
  assert.equal((await manager.get(target, receipt.id).settled()).status, "finished")
  assert.deepEqual(names, [], "no journal, no driver video")
  // A portal that answers late (a loaded desktop restoring the person's answer, or the person themself): the
  // recording has not started until it did, so one stopped straight after its start still has its picture.
  process.env.FAKE_PORTAL_ANSWER_MS = "3600"
  const asked = performance.now()
  const late = await manager.start(target, { directory, fps: 30, idle: "keep" }, inSession(driver, "portal"), tools, new AbortController().signal)
  assert.ok(performance.now() - asked >= 3500, "the start waits for the portal's answer")
  await manager.get(target, late.id).stop()
  const settled = await manager.get(target, late.id).settled()
  assert.equal(settled.status, "finished", JSON.stringify(settled))
  delete process.env.FAKE_PORTAL_ANSWER_MS
  await manager.close()
}
{
  // A stream-copy cut starts at the key frame before where it was asked, so the receipt says how far that can be: the
  // longest stretch from a key frame to the next, or to the end. One with a key frame only at its start says its length.
  const description = Uint8Array.of(1, 0x42, 0, 0x1e, 0xff, 0xe1, 0, 7, 0x67, 0x42, 0x00, 0x0a, 0xf8, 0x41, 0xa2, 1, 0, 4, 0x68, 0xce, 0x38, 0x80)
  const written = async (name: string, keysAt: number[], endMs: number) => {
    const path = join(directory, name)
    const writer = new Mp4Writer(path, 100)
    for (let at = 0, sequence = 0; at < endMs; at += 100, sequence++) {
      const common = { width: 64, height: 32, sequence, capturedAt: at, data: Uint8Array.of(0, 0, 0, 1, keysAt.includes(at) ? 0x65 : 0x41) }
      await writer.add(keysAt.includes(at) ? { ...common, kind: "key", description } : { ...common, kind: "delta" }, at)
    }
    await writer.finish(endMs)
    return path
  }
  assert.equal((await mp4KeyFrameGap(await written("keys.mp4", [0, 1000, 2500], 3000)))?.toFixed(1), "1.5")
  assert.equal((await mp4KeyFrameGap(await written("one-key.mp4", [0], 4000)))?.toFixed(1), "4.0")
  assert.equal(await mp4KeyFrameGap(join(directory, "missing.mp4")), undefined, "a file it can't read says nothing of its key frames")
  assert.match(recordingTrimGuidance(1.5), /key frame before A, up to 1\.5 s earlier here\./)
  assert.doesNotMatch(recordingTrimGuidance(), /earlier here/, "where they aren't known, nothing is said of them")
}
console.log("Helper recording: a Linux desktop's and a job display's windows through mako-video, the driver journaling only on X11, the shared monitor with its pointer on Wayland")
