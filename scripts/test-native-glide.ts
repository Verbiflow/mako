import assert from "node:assert/strict"
import sharp from "sharp"
import { z } from "zod"
import { controlFaultData } from "@mako/control/control"
import type { ComputerDriverResult, DriverSuperseded } from "../packages/control-runtime/src/computer-driver-client.js"
import type { JsonObject } from "../packages/control-runtime/src/json.js"
import { createControlSession } from "../packages/control-runtime/src/control-session.js"
import { NativeDrives } from "../packages/host/src/control/native-drives.js"
import type { ControlPointer } from "../packages/control-runtime/src/contracts.js"
import { NativePointers } from "../packages/host/src/control/native-pointers.js"
import { startControlService } from "../packages/host/src/control/service.js"

// Exercise both ends of the real loopback hold. Only the window driver and the two display sinks are fixtures.
const bounds = { x: 100, y: 80, width: 400, height: 300 }
const app = { pid: 42, window_id: 7 }
const target = { kind: "window", ...app }
const home = { ...app, title: "Fixture", bounds, is_on_screen: true, z_index: 1 }
const picture = (
  await sharp({ create: { width: 800, height: 600, channels: 3, background: "#ffffff" } })
    .png()
    .toBuffer()
).toString("base64")
const Shot = z.object({ view: z.string() })
const Observation = z.object({ nodes: z.array(z.object({ name: z.string(), ref: z.string().optional() })) })
const scenarios = [
  "superseded",
  "stop",
  "pause",
  "closed",
  "moved",
  "resized",
  "sheet",
  "cancel",
  "late-stop",
  "success",
  "in-flight",
] as const
type Scenario = (typeof scenarios)[number]

// Use a different Thread for each trial so a cancelled hold can finish independently.
const viewers = new Map<string, { trace(event: string): void; desk(sample: ControlPointer): void }>()
const drives = new NativeDrives({
  screen: async (drive) => {
    viewers.get(drive.conversationId)!.trace("leave" in drive ? "leave" : drive.acted ? "drive" : drive.state)
    return true
  },
})
class WatchedPointers extends NativePointers {
  override async point(...args: Parameters<NativePointers["point"]>) {
    const answer = await super.point(...args)
    viewers.get(args[0])!.trace("arrived")
    return answer
  }
}
const pointers = new WatchedPointers({
  watching: () => true,
  desk: (sample) => viewers.get(sample.conversationId)!.desk(sample),
})
// SAFETY: the fixture sends only native requests. Closing the service only calls close on the browser.
const service = await startControlService({ close() {} } as never, () => {}, undefined, undefined, pointers, drives)

async function exercise(scenario: Scenario, sdk: boolean) {
  const events: string[] = []
  const times: number[] = []
  const trace = (event: string) => {
    times.push(Date.now())
    events.push(event)
  }
  let arrival = 0
  let glide = 0
  let point: number[] | undefined
  const clicks: unknown[] = []
  let supersede: ((event: DriverSuperseded) => void) | undefined
  const controller = new AbortController()
  const signal = controller.signal
  let windows = [home]
  const conversationId = [sdk ? "sdk" : "raw", scenario].join("-")
  viewers.set(conversationId, {
    trace,
    desk(sample) {
      trace(sample.pressed ? "press" : "release")
      if (!sample.pressed) return
      arrival = sample.at
      glide = sample.glideMs
      point = [sample.x, sample.y]
      if (scenario === "superseded") supersede?.({ ...app, by: "appshots" })
      if (scenario === "stop") drives.heard({ kind: "drive", conversationId, event: "stop" })
      if (scenario === "pause") drives.heard({ kind: "drive", conversationId, event: "person", input: "key" })
      if (scenario === "closed") windows = [{ ...home, pid: 99 }]
      if (scenario === "moved") windows = [{ ...home, bounds: { ...bounds, x: 170 } }]
      if (scenario === "resized") windows = [{ ...home, bounds: { ...bounds, width: 350 } }]
      if (scenario === "sheet") windows.push({ ...home, window_id: 9, z_index: 2 })
      if (scenario === "cancel") controller.abort()
    },
  })
  const grant = service.mint(conversationId, "fixture")
  const session = createControlSession(
    { command: "fixture", args: [] },
    "glide",
    async () => ({
      async listTools() {
        return ["get_window_state", "list_windows", "click"].map((name) => ({
          name,
          inputSchema: { type: "object" as const, properties: { pid: { type: "integer" }, window_id: { type: "integer" } } },
        }))
      },
      async callTool(name, args): Promise<ComputerDriverResult> {
        if (name === "get_window_state")
          return {
            content: [{ type: "image", mimeType: "image/png", data: picture }],
            structuredContent: {
              ...app,
              window_bounds: bounds,
              screenshot_scale: 2,
              screenshot_width: 800,
              screenshot_height: 600,
              snapshot_id: "s00000001",
              elements: [
                { role: "AXWindow", depth: 0, label: "Fixture", frame: { x: 100, y: 80, w: 400, h: 300 } },
                {
                  role: "AXButton",
                  depth: 1,
                  label: "Save",
                  element_index: 1,
                  element_token: "s00000001:1",
                  enabled: true,
                  frame: { x: 130, y: 100, w: 20, h: 20 },
                },
              ],
            },
          }
        if (name === "list_windows") {
          trace(args.on_screen_only ? "visibility" : "place")
          if (scenario === "late-stop" && events.includes("arrived"))
            drives.heard({ kind: "drive", conversationId, event: "stop" })
          return { content: [], structuredContent: { windows } }
        }
        trace(name)
        clicks.push(args)
        if (scenario === "in-flight") controller.abort()
        return { content: [], structuredContent: { clicked: true } }
      },
      onClose() {},
      onSuperseded(listener) {
        supersede = listener
      },
      async close() {},
    }),
    { previewEnvironment: { MAKO_CONTROL_URL: grant.url, MAKO_CONTROL_TOKEN: grant.token } }
  )
  const native = (name: string, args = {}) => ({ action: "native", name, args: { ...app, ...args } })
  try {
    const capture = sdk ? { action: "capture", target, options: { maxSide: 400 } } : native("get_window_state")
    const { view } = Shot.parse(await session.call(capture, signal))
    let command: JsonObject = sdk
      ? { action: "dispatch", target, operation: { kind: "pointer", at: { x: 40, y: 30, view } } }
      : native("click", { x: 80, y: 60, view })
    if (scenario === "superseded") {
      assert.ok(supersede)
      if (sdk) {
        const observation = Observation.parse(await session.call({ action: "observe", target }, signal))
        const ref = observation.nodes.find((node) => node.name === "Save")?.ref
        assert.ok(ref)
        command = { action: "dispatch", target, operation: { kind: "activate", ref } }
      } else {
        command = native("click", { element_token: "s00000001:1" })
      }
    }
    events.length = times.length = 0
    let fault
    try {
      await session.call(command, signal)
    } catch (error) {
      fault = controlFaultData(error)
      if (!fault) throw error
    }
    console.log(JSON.stringify({ sdk, scenario, events, times, glide, arrival, point, clicks, fault, finished: Date.now() }))
    if (sdk && process.platform !== "darwin") {
      assert.deepEqual(fault, { code: "unsupported", outcome: "not-dispatched" })
      assert.deepEqual(clicks, [])
      assert.ok(!events.includes("press"))
      return
    }
    assert.deepEqual(point, [40, 30])
    assert.ok(glide > 0 && arrival > times[events.indexOf("press")]!)
    const sent = scenario === "success" || scenario === "in-flight"
    assert.deepEqual(events, [
      ...(scenario === "superseded" ? [] : sdk ? ["place", "place"] : ["place"]),
      "drive",
      "visibility",
      "press",
      ...(scenario === "stop" ? ["leave"] : scenario === "pause" ? ["paused"] : []),
      "release",
      ...(scenario === "cancel" ? [] : scenario === "superseded" ? ["arrived"] : ["arrived", "place"]),
      ...(scenario === "late-stop" ? ["leave"] : []),
      ...(sent ? ["click"] : []),
    ])
    assert.deepEqual(clicks, sent ? [{ ...app, x: 80, y: 60 }] : [])
    if (scenario === "success") assert.equal(fault, undefined)
    else {
      assert.equal(fault?.outcome, scenario === "in-flight" ? "unknown" : "not-dispatched")
      const code = {
        superseded: "stale-reference",
        stop: "person-stopped",
        "late-stop": "person-stopped",
        pause: "person-paused",
        cancel: "native-preflight-failed",
        "in-flight": "cancelled",
        moved: "window-changed",
        resized: "window-changed",
        closed: "window-changed",
        sheet: "window-changed",
      }[scenario]
      assert.equal(fault?.code, code)
      if (scenario === "in-flight") {
        // Prove the next input is fenced without replaying the uncertain action.
        await assert.rejects(session.call(native("click", { x: 11, y: 13 }), new AbortController().signal), {
          code: "observation-required",
          outcome: "not-dispatched",
        })
        assert.equal(clicks.length, 1)
      }
    }
  } finally {
    await session.close()
  }
}
try {
  for (const scenario of scenarios) await exercise(scenario, false)
  if (process.platform === "darwin") {
    for (const scenario of scenarios) await exercise(scenario, true)
  } else {
    // The unified background pointer route is Mac-only. Prove that this platform stops before the glide.
    await exercise("success", true)
  }
} finally {
  service.close()
}
