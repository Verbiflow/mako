import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { driveRefusal, NativeDriveGate } from "../packages/control-runtime/src/native-drive.js"
import { nativeDriveTarget } from "../packages/control-runtime/src/control-session.js"
import type { NativeDriveRequest } from "../packages/control-runtime/src/contracts.js"
import type { ScreenDrive } from "../packages/host/src/contracts/desktop-channel.js"
import { NativeDrives } from "../packages/host/src/control/native-drives.js"
import { startControlService } from "../packages/host/src/control/service.js"
import { barBounds, glowBounds, GLOW_REACH, readHelperLine, takenOver, type DrivenWindow } from "../packages/host/src/contracts/agent-drive.js"
import { controlSessionProbe } from "./lib/control-session-probe.ts"

// "Mako is driving this window": the host's gate a control session asks before each input to an app, the person's
// pause and Stop, the refusal an agent reads, and the desktop overlay's own arithmetic (which window the person's input
// landed in, where the glow and the bar go).

// --- Which driver calls ask: inputs to an app, never reads or the session's own calls -------------------------------
assert.deepEqual(nativeDriveTarget("click", { pid: 42, window_id: 7, x: 1, y: 2 }), { pid: 42, windowId: 7, tool: "click" })
assert.deepEqual(nativeDriveTarget("type_text", { pid: 42, text: "hi" }), { pid: 42, tool: "type_text" }, "A keyboard action to the app's focused window")
for (const read of ["get_window_state", "screenshot", "list_windows", "zoom", "get_accessibility_tree"])
  assert.equal(nativeDriveTarget(read, { pid: 42, window_id: 7 }), undefined, `${read} reads; the person's pause never stops a look`)
for (const own of ["start_recording", "stop_recording", "set_agent_cursor_enabled", "start_session"])
  assert.equal(nativeDriveTarget(own, { pid: 42, window_id: 7 }), undefined, `${own} sends the app nothing`)
assert.equal(nativeDriveTarget("click", { x: 1, y: 2 }), undefined, "No app named, nothing to ask about")
assert.deepEqual(nativeDriveTarget("some_new_action", { pid: 42 }), { pid: 42, tool: "some_new_action" }, "An action Mako doesn't know is taken as input")

// --- The refusal an agent reads: the person's decision, not a failure, and how it resumes ---------------------------
assert.equal(driveRefusal({ state: "active" }), undefined)
const paused = driveRefusal({ state: "paused", input: "escape" })
assert.equal(paused?.code, "person-paused")
assert.equal(paused?.outcome, "not-dispatched")
assert.match(paused?.message ?? "", /pressed Escape/)
assert.match(paused?.message ?? "", /not an error/)
assert.match(paused?.message ?? "", /you can go on when they reply/)
// The bar leaves with the turn the agent then ends, so its words never send the person to Resume.
assert.doesNotMatch(paused?.message ?? "", /Resume/)
assert.match(driveRefusal({ state: "paused", input: "press" })?.message ?? "", /clicked in the window you were driving/)
assert.match(driveRefusal({ state: "paused", input: "key" })?.message ?? "", /typed in the app you were driving/)
const stopped = driveRefusal({ state: "stopped" })
assert.equal(stopped?.code, "person-stopped")
assert.equal(stopped?.outcome, "not-dispatched")
assert.match(stopped?.message ?? "", /pressed Stop/)

// --- The host's gate ------------------------------------------------------------------------------------------------
let now = 1_000
const screen: ScreenDrive[] = []
let turnOver = false
const authorize = () => {
  if (turnOver) throw new Error("turn ended")
}
const drives = new NativeDrives({ screen: async (drive) => (screen.push(drive), true), now: () => now, checkMs: 5, idleMs: 1_000 })
const click: NativeDriveRequest = { pid: 42, windowId: 7, tool: "click" }
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

assert.deepEqual(drives.drive("thread", click, authorize), { state: "active" })
assert.deepEqual(screen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "active", acted: true }, "The first input shows the drive")
// A keyboard action without a window keeps the window already shown.
drives.drive("thread", { pid: 42, tool: "type_text" }, authorize)
assert.deepEqual(screen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "active", acted: true })

// The person takes over: every input after it is refused, and the bar turns to Resume.
drives.heard({ kind: "drive", conversationId: "thread", event: "person", input: "press" })
assert.deepEqual(screen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "paused", acted: false })
assert.deepEqual(drives.drive("thread", click, authorize), { state: "paused", input: "press" })
const shownWhilePaused = screen.length
drives.drive("thread", click, authorize)
assert.equal(screen.length, shownWhilePaused, "A refused input doesn't lift the glow")
// A second input from the person while paused keeps what paused it.
drives.heard({ kind: "drive", conversationId: "thread", event: "person", input: "escape" })
assert.deepEqual(drives.drive("thread", click, authorize), { state: "paused", input: "press" })
// Another Thread's drive isn't touched by this one's pause.
assert.deepEqual(drives.drive("other", { pid: 43, windowId: 9, tool: "click" }, authorize), { state: "active" })
drives.leave("other")

// Resume: inputs go again. Stop: refused for the rest of the turn, and the glow leaves.
drives.heard({ kind: "drive", conversationId: "thread", event: "resume" })
assert.deepEqual(screen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "active", acted: false })
assert.deepEqual(drives.drive("thread", click, authorize), { state: "active" })
drives.heard({ kind: "drive", conversationId: "thread", event: "stop" })
assert.deepEqual(screen.at(-1), { conversationId: "thread", leave: true })
assert.deepEqual(drives.drive("thread", click, authorize), { state: "stopped" })
drives.heard({ kind: "drive", conversationId: "thread", event: "resume" })
assert.deepEqual(drives.drive("thread", click, authorize), { state: "stopped" }, "Resume doesn't undo a Stop")

// The turn ends: the drive goes, and the Thread's next turn starts unpaused.
turnOver = true
await settle()
assert.equal(drives.state("thread"), undefined)
turnOver = false
assert.deepEqual(drives.drive("thread", click, authorize), { state: "active" })

// An agent that sends nothing for a while: its glow leaves, its drive stays, and its next input shows it again.
now += 2_000
await settle()
assert.deepEqual(screen.at(-1), { conversationId: "thread", leave: true })
assert.equal(drives.state("thread"), "active")
drives.drive("thread", click, authorize)
assert.deepEqual(screen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "active", acted: true })
// A paused drive stays on screen however long the agent waits, so the person can resume it.
drives.heard({ kind: "drive", conversationId: "thread", event: "person", input: "scroll" })
const pausedShown = screen.length
now += 5_000
await settle()
assert.equal(screen.length, pausedShown)
// Another app: the drive follows it, the pause stays the Thread's.
assert.deepEqual(drives.drive("thread", { pid: 50, windowId: 3, tool: "click" }, authorize), { state: "paused", input: "scroll" })
drives.close()
assert.equal(drives.state("thread"), undefined)

// --- The agent's side: only standalone control runs without a gate -----------------------------------------------
assert.deepEqual(await new NativeDriveGate({}).before(click), { state: "active" })
const failing = new NativeDriveGate({ MAKO_CONTROL_URL: "http://127.0.0.1:1/browser", MAKO_CONTROL_TOKEN: "t" }, async () => {
  throw new Error("refused")
})
await assert.rejects(failing.before(click), { code: "drive-unavailable", outcome: "not-dispatched" })
const remote = new NativeDriveGate({ MAKO_CONTROL_URL: "http://example.com/browser", MAKO_CONTROL_TOKEN: "t" }, async () => assert.fail("only the loopback host is asked"))
await assert.rejects(remote.before(click), { code: "drive-unavailable", outcome: "not-dispatched" })

// --- A control session against the host's service and a driver: a paused Thread sends nothing -----------------------
const driverSource = `
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({name:'driver',version:'1'},{capabilities:{tools:{}}});
const target = {session:{type:'string'},pid:{type:'integer'},window_id:{type:'integer'},x:{type:'number'},y:{type:'number'}};
server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
  {name:'click',description:'Click',inputSchema:{type:'object',properties:target,required:['session']}},
  {name:'get_window_state',description:'Capture',inputSchema:{type:'object',properties:target,required:['session','pid','window_id']}},
  {name:'get_config',description:'Config',inputSchema:{type:'object',properties:{}}},
]}));
let clicks=0;
server.setRequestHandler(CallToolRequestSchema,async request=>{
  const value=request.params.name==='click'?{clicked:++clicks}:request.params.name==='get_config'?{clicks}:{snapshot_id:'s00000001',pid:request.params.arguments.pid,window_id:request.params.arguments.window_id,elements:[]};
  return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
});
await server.connect(new StdioServerTransport());
`
const shownOnScreen: ScreenDrive[] = []
const served = new NativeDrives({ screen: async (drive) => (shownOnScreen.push(drive), true) })
// SAFETY: the drive route never reaches the browser; closing the service and revoking a grant call only these two.
const browser = { close() {}, releaseOwner: async () => ({ released: 0, closed: 0 }) } as never
// What the desk's preview card hears: a refused input must not read as a failed action there.
const previewed: string[] = []
// SAFETY: the session reaches the previews only through `/computer-observation`, which calls these three.
const previews = { observe: (activity: { status: string }) => previewed.push(activity.status), computerTarget() {}, revoked() {}, close() {} } as never
const service = await startControlService(browser, () => {}, previews, undefined, undefined, served)
const artifacts = await mkdtemp(join(tmpdir(), "mako-native-drive-"))
process.env.MAKO_CONTROL_ARTIFACTS = artifacts
const credentials = service.mint("thread", "binding")
const session = controlSessionProbe(
  { command: process.execPath, args: ["--input-type=module", "--eval", driverSource] },
  "drive-task",
  undefined,
  { surface: "driver", previewEnvironment: { MAKO_CONTROL_URL: credentials.url, MAKO_CONTROL_TOKEN: credentials.token } }
)
const FaultSchema = z.object({ code: z.string(), outcome: z.string(), message: z.string() })
const run = async (source: string) => {
  const answer = await session.request({ method: "exec", arguments: { source } })
  const fault = answer.isError ? FaultSchema.parse(answer.structuredContent) : undefined
  return { answer, fault }
}
const clicksSent = async () => {
  const { answer } = await run("return (await computer.get_config({})).clicks")
  return JSON.stringify(answer.content)
}
try {
  const first = await run("return await computer.click({pid: 42, window_id: 7, x: 10, y: 10})")
  assert.equal(first.fault, undefined, "An input goes while the person lets it")
  assert.deepEqual(shownOnScreen.at(-1), { conversationId: "thread", pid: 42, windowId: 7, state: "active", acted: true })
  const sentBefore = await clicksSent()

  served.heard({ kind: "drive", conversationId: "thread", event: "person", input: "key" })
  const refused = await run("return await computer.click({pid: 42, window_id: 7, x: 10, y: 10})")
  assert.equal(refused.fault?.code, "person-paused")
  assert.equal(refused.fault?.outcome, "not-dispatched", "A pause is no unknown outcome: nothing was sent")
  assert.match(refused.fault?.message ?? "", /typed in the app you were driving/)
  assert.equal(await clicksSent(), sentBefore, "The driver never heard the refused click")
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(!previewed.includes("error"), `The preview card marks no failure for a pause: ${previewed.join(", ")}`)
  const look = await run("return await computer.get_window_state({pid: 42, window_id: 7})")
  assert.equal(look.fault, undefined, "Reads go on while paused")

  served.heard({ kind: "drive", conversationId: "thread", event: "resume" })
  assert.equal((await run("return await computer.click({pid: 42, window_id: 7, x: 10, y: 10})")).fault, undefined, "Resumed, inputs go again")

  served.heard({ kind: "drive", conversationId: "thread", event: "stop" })
  const afterStop = await run("return await computer.click({pid: 42, window_id: 7, x: 10, y: 10})")
  assert.equal(afterStop.fault?.code, "person-stopped")
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(!previewed.includes("error"), "Nor for a Stop")
  // A real failure still marks one, so the check above can see one.
  await run("throw new Error('a real failure')")
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(previewed.includes("error"), `A failed program still marks the preview: ${previewed.join(", ")}`)
  assert.deepEqual(shownOnScreen.at(-1), { conversationId: "thread", leave: true })

  // The grant ends with the turn: the next turn's grant starts unpaused.
  await service.revoke("thread", "binding")
  assert.equal(served.state("thread"), undefined)
} finally {
  await session.close()
  service.close()
  await rm(artifacts, { recursive: true, force: true })
}

// --- The desktop overlay: what the helper says --------------------------------------------------------------------------
assert.deepEqual(readHelperLine("press 520 380 501:77,1060:88"), { kind: "press", x: 520, y: 380, windows: [{ pid: 501, windowId: 77 }, { pid: 1060, windowId: 88 }] })
assert.deepEqual(readHelperLine("scroll -40 12 -"), { kind: "scroll", x: -40, y: 12, windows: [] })
assert.deepEqual(readHelperLine("key 501"), { kind: "key", front: 501 })
assert.deepEqual(readHelperLine("escape 0"), { kind: "escape", front: 0 })
assert.deepEqual(readHelperLine("frame 77 10 31 1200 800 1"), { kind: "frame", windowId: 77, x: 10, y: 31, width: 1200, height: 800, onScreen: true })
assert.deepEqual(readHelperLine("gone 77"), { kind: "gone", windowId: 77 })
for (const line of ["ready tap tap", "press 1 2", "key x", "frame 1 2 3", ""]) assert.equal(readHelperLine(line), undefined, line)

// --- Whose drive the person's input takes over ---------------------------------------------------------------------
const driven: DrivenWindow[] = [
  { conversationId: "a", pid: 501, windowId: 77, state: "active" },
  { conversationId: "b", pid: 600, windowId: 90, state: "active" },
  { conversationId: "c", pid: 700, windowId: 95, state: "paused" },
]
const glows = new Set([3001, 3002])
const ids = (taken: DrivenWindow[]) => taken.map((drive) => drive.conversationId)
// A press in the driven window, through its own click-through glow on top.
assert.deepEqual(ids(takenOver({ kind: "press", x: 1, y: 1, windows: [{ pid: 9, windowId: 3001 }, { pid: 501, windowId: 77 }] }, driven, glows)), ["a"])
// A press on the bar (the overlay's own window that takes presses) or on a window in front takes nothing over.
assert.deepEqual(ids(takenOver({ kind: "press", x: 1, y: 1, windows: [{ pid: 9, windowId: 4001 }, { pid: 501, windowId: 77 }] }, driven, glows)), [])
assert.deepEqual(ids(takenOver({ kind: "scroll", x: 1, y: 1, windows: [{ pid: 1060, windowId: 88 }, { pid: 501, windowId: 77 }] }, driven, glows)), [])
assert.deepEqual(ids(takenOver({ kind: "scroll", x: 1, y: 1, windows: [{ pid: 600, windowId: 90 }] }, driven, glows)), ["b"])
assert.deepEqual(ids(takenOver({ kind: "press", x: 1, y: 1, windows: [] }, driven, glows)), [])
// A key while a driven app is in front; a key in another app takes nothing over.
assert.deepEqual(ids(takenOver({ kind: "key", front: 600 }, driven, glows)), ["b"])
assert.deepEqual(ids(takenOver({ kind: "key", front: 1060 }, driven, glows)), [])
// Escape, anywhere, takes over every active drive; a paused one isn't paused again.
assert.deepEqual(ids(takenOver({ kind: "escape", front: 1060 }, driven, glows)), ["a", "b"])
assert.deepEqual(ids(takenOver({ kind: "press", x: 1, y: 1, windows: [{ pid: 700, windowId: 95 }] }, driven, glows)), [])

// --- Where the glow and the bar go --------------------------------------------------------------------------------
const display = { x: 0, y: 25, width: 1440, height: 875 }
assert.deepEqual(glowBounds({ x: 200, y: 140, width: 720, height: 440 }), { x: 200 - GLOW_REACH, y: 140 - GLOW_REACH, width: 720 + GLOW_REACH * 2, height: 440 + GLOW_REACH * 2 })
assert.deepEqual(barBounds({ x: 200, y: 140, width: 720, height: 440 }, { width: 272, height: 60 }, display), { x: 424, y: 590, width: 272, height: 60 }, "Centred just under the window")
assert.deepEqual(barBounds({ x: 200, y: 100, width: 720, height: 790 }, { width: 272, height: 60 }, display), { x: 424, y: 820, width: 272, height: 60 }, "Inside its bottom edge when the window reaches the display's")
assert.deepEqual(barBounds({ x: -300, y: 140, width: 400, height: 300 }, { width: 272, height: 60 }, display), { x: 0, y: 450, width: 272, height: 60 }, "Always on the display")
assert.deepEqual(barBounds({ x: 1300, y: 140, width: 400, height: 300 }, { width: 272, height: 60 }, display), { x: 1168, y: 450, width: 272, height: 60 })

console.log("native drive: inputs ask first, the person's pause and Stop refuse before the driver hears, reads go on, the turn's end resets it, and the overlay finds whose window the person took")

// Run the watched cases after this suite's control service has released its port.
await import("./test-native-glide.ts")
