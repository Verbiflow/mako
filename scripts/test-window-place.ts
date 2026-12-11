import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sharp from "sharp"
import { z } from "zod"
import { ListedWindowsSchema, placeChange, windowPlace, type ListedWindow, type WindowPlace } from "../packages/control-runtime/src/window-place.js"
import { controlSessionProbe } from "./lib/control-session-probe.ts"

// A screenshot's view token holds where its window was. A coordinate action with it is refused before any input once the
// window moved, was resized, left the screen or got a sheet of its app over it; an action without one goes as before.

// --- Where a window is, from its app's `list_windows` ---------------------------------------------------------------
const win = (window_id: number, x: number, y: number, width: number, height: number, more: Partial<ListedWindow> = {}) => ({ window_id, pid: 42, title: "Notes", bounds: { x, y, width, height }, z_index: 10, is_on_screen: true, ...more })
const listed = (...windows: unknown[]) => ListedWindowsSchema.parse({ windows })
const at = windowPlace(listed(win(7, 100, 80, 800, 600)), 42, 7)!
assert.deepEqual(at, { x: 100, y: 80, width: 800, height: 600, onScreen: true, over: [] })
assert.equal(windowPlace(listed(win(8, 0, 0, 10, 10)), 42, 7), undefined, "a window it doesn't list has no place")
assert.equal(ListedWindowsSchema.safeParse({ nope: true }).success, false, "an answer that lists no windows isn't a list")

const now = (...windows: unknown[]) => windowPlace(listed(...windows), 42, 7)
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600))), undefined, "the same place is no change")
assert.equal(placeChange(at, now(win(7, 100.4, 80, 800, 600))), undefined, "less than a point is no change")
assert.equal(placeChange(at, now(win(7, 160, 80, 800, 600))), "moved from 100,80 to 160,80")
assert.equal(placeChange(at, now(win(7, 100, 80, 640, 600))), "was resized from 800×600 to 640×600")
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600, { is_on_screen: false }))), "left the screen")
assert.equal(placeChange(at, undefined), "closed")
// A sheet: another real window of the app, in front of it and over it.
assert.match(placeChange(at, now(win(7, 100, 80, 800, 600), win(9, 250, 108, 500, 300, { title: "", z_index: 11 }))) ?? "", /new window of its app over it .*window 9/)
// Not a sheet: a tooltip, a window behind it, another app's window, one beside it, one already there at the screenshot.
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600), win(9, 300, 300, 66, 20, { z_index: 11 }))), undefined, "a tooltip-sized window")
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600), win(9, 250, 108, 500, 300, { z_index: 5 }))), undefined, "a window behind it")
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600), { ...win(9, 250, 108, 500, 300, { z_index: 11 }), pid: 99 })), undefined, "another app's window")
assert.equal(placeChange(at, now(win(7, 100, 80, 800, 600), win(9, 1000, 80, 300, 300, { z_index: 11 }))), undefined, "a window beside it")
const withPanel: WindowPlace = { ...at, over: [9] }
assert.equal(placeChange(withPanel, now(win(7, 100, 80, 800, 600), win(9, 250, 108, 500, 300, { z_index: 11 }))), undefined, "a panel already over it at the screenshot")

// --- A control session: the token travels with the screenshot and is checked before the driver hears anything --------
// The windows move as a person moves them: outside Mako, in a file the driver reads on every call.
const worldDir = await mkdtemp(join(tmpdir(), "mako-window-place-world-"))
const worldFile = join(worldDir, "windows.json")
const picture = (await sharp({ create: { width: 200, height: 150, channels: 3, background: "#ffffff" } }).png().toBuffer()).toString("base64")
const driverSource = `
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
const server = new Server({name:'driver',version:'1'},{capabilities:{tools:{}}});
const target = {session:{type:'string'},pid:{type:'integer'},window_id:{type:'integer'},x:{type:'number'},y:{type:'number'}};
server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
  {name:'click',description:'Click',inputSchema:{type:'object',properties:target,required:['session']}},
  {name:'get_window_state',description:'Capture',inputSchema:{type:'object',properties:{...target,include_screenshot:{type:'boolean'},include_accessibility_tree:{type:'boolean'},max_elements:{type:'integer'}},required:['session','pid','window_id']}},
  {name:'list_windows',description:'Windows',inputSchema:{type:'object',properties:{pid:{type:'integer'},on_screen_only:{type:'boolean'}}}},
  {name:'get_config',description:'Config',inputSchema:{type:'object',properties:{}}},
]}));
let clicks=[];
server.setRequestHandler(CallToolRequestSchema,async request=>{
  const name=request.params.name, args=request.params.arguments??{};
  const windows=JSON.parse(readFileSync(${JSON.stringify(worldFile)},'utf8'));
  if(name==='get_window_state'){
    const value={snapshot_id:'s00000001',pid:args.pid,window_id:args.window_id,elements:[],screenshot_scale:1,window_bounds:windows.find(w=>w.window_id===args.window_id)?.bounds};
    return {content:[{type:'text',text:JSON.stringify(value)},{type:'image',data:${JSON.stringify(picture)},mimeType:'image/png'}],structuredContent:value};
  }
  const value=name==='click'?(clicks.push(args),{clicked:clicks.length,args}):name==='list_windows'?{windows:windows.filter(w=>args.pid===undefined||w.pid===args.pid)}:{clicks};
  return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
});
await server.connect(new StdioServerTransport());
`
const artifacts = await mkdtemp(join(tmpdir(), "mako-window-place-"))
process.env.MAKO_CONTROL_ARTIFACTS = artifacts
const session = controlSessionProbe({ command: process.execPath, args: ["--input-type=module", "--eval", driverSource] }, "place-task", undefined, { surface: "driver" })
const FaultSchema = z.object({ code: z.string(), outcome: z.string(), message: z.string() })
const ClicksSchema = z.array(z.unknown())
const ViewSchema = z.string().uuid()
const run = async (source: string) => {
  const answer = await session.request({ method: "exec", arguments: { source } })
  const fault = answer.isError ? FaultSchema.parse(answer.structuredContent) : undefined
  return { answer, fault, text: JSON.stringify(answer.content) }
}
const clicksSent = async () => ClicksSchema.parse(JSON.parse(JSON.parse((await run("return (await computer.get_config({})).clicks")).text)[0].text)).length
const world = (windows: unknown[]) => writeFile(worldFile, JSON.stringify(windows))
const home = win(7, 100, 80, 800, 600)
await world([home])
try {
  // Raw reads: get_window_state's screenshot returns a view token, and a click with it goes while the window stays.
  const shot = await run("const state = await computer.get_window_state({pid: 42, window_id: 7}); return state.view")
  assert.equal(shot.fault, undefined)
  const view = ViewSchema.parse(JSON.parse(JSON.parse(shot.text)[0].text))
  const click = (more = "") => run(`return await computer.click({pid: 42, window_id: 7, x: 20, y: 30${more}})`)
  assert.equal((await click(`, view: ${JSON.stringify(view)}`)).fault, undefined, "the window is where its screenshot saw it")
  assert.equal(await clicksSent(), 1)

  // Moved: refused before the driver hears it, naming why and what to do.
  await world([{ ...home, bounds: { ...home.bounds, x: 160 } }])
  const moved = await click(`, view: ${JSON.stringify(view)}`)
  assert.equal(moved.fault?.code, "window-changed")
  assert.equal(moved.fault?.outcome, "not-dispatched")
  assert.match(moved.fault?.message ?? "", /moved from 100,80 to 160,80 .*Nothing was sent\. Take a new screenshot/)
  assert.equal(await clicksSent(), 1, "the driver never heard the refused click")
  // Without a token, coordinates go as given.
  assert.equal((await click()).fault, undefined, "an action without a token keeps working")
  assert.equal(await clicksSent(), 2)
  // Resized, and a sheet over it: each refused.
  await world([{ ...home, bounds: { ...home.bounds, height: 500 } }])
  assert.match((await click(`, view: ${JSON.stringify(view)}`)).fault?.message ?? "", /resized from 800×600 to 800×500/)
  await world([home, win(9, 250, 108, 500, 300, { title: "", z_index: 11 })])
  assert.match((await click(`, view: ${JSON.stringify(view)}`)).fault?.message ?? "", /new window of its app over it/)
  assert.equal(await clicksSent(), 2)
  // A new screenshot, sheet and all, gives a token that goes again.
  const again = await run("return (await computer.get_window_state({pid: 42, window_id: 7})).view")
  const fresh = JSON.parse(JSON.parse(again.text)[0].text)
  assert.equal((await click(`, view: ${JSON.stringify(fresh)}`)).fault, undefined)
  assert.equal(await clicksSent(), 3)
  // A token that isn't one, or is another window's, is refused too.
  assert.equal((await click(`, view: "made-up"`)).fault?.code, "missing-view")
  assert.equal((await run(`return await computer.click({pid: 42, window_id: 8, x: 1, y: 1, view: ${JSON.stringify(fresh)}})`)).fault?.code, "stale-view")
  assert.equal(await clicksSent(), 3)

} finally {
  await session.close()
}

// The SDK: window.screenshot()'s view carries the same check for {x,y,view}. Background pointer input into a window is
// a Mac route; elsewhere the SDK refuses it as unsupported before the place matters, and nothing is sent either way.
const sdk = controlSessionProbe({ command: process.execPath, args: ["--input-type=module", "--eval", driverSource] }, "place-sdk-task")
const exec = async (source: string) => {
  const answer = await sdk.request({ method: "exec", arguments: { source } })
  return { fault: answer.isError ? FaultSchema.parse(answer.structuredContent) : undefined, text: JSON.stringify(answer.content) }
}
const sdkClicks = async () => (await exec("return (await control.native('get_config', {})).clicks.length")).text
try {
  const before = await sdkClicks()
  await world([home])
  await exec("state.w = control.window({pid: 42, window_id: 7}); state.shot = await state.w.screenshot(); return 1")
  await world([{ ...home, bounds: { ...home.bounds, y: 200 } }])
  const moved = await exec("return await state.w.click({x: 20, y: 30, view: state.shot.view})")
  if (process.platform !== "darwin") {
    assert.equal(moved.fault?.code, "unsupported", moved.text)
    assert.equal(moved.fault?.outcome, "not-dispatched")
    assert.equal(await sdkClicks(), before, "the driver never heard it")
    console.log(`window place: the SDK's background pointer route is a Mac route; on ${process.platform} it refuses before the place matters`)
  } else {
    assert.equal(moved.fault?.code, "window-changed", moved.text)
    assert.equal(moved.fault?.outcome, "not-dispatched")
    assert.match(moved.fault?.message ?? "", /moved from 100,80 to 100,200/)
    assert.equal(await sdkClicks(), before, "the driver never heard it")
    await world([home])
    const still = await exec(`const w = control.window({pid: 42, window_id: 7}); const s = await w.screenshot(); return await w.click({x: 20, y: 30, view: s.view})`)
    assert.equal(still.fault, undefined, still.text)
    assert.notEqual(await sdkClicks(), before, "a window where its screenshot saw it takes the click")
  }
} finally {
  await sdk.close()
  await rm(artifacts, { recursive: true, force: true })
  await rm(worldDir, { recursive: true, force: true })
}
console.log("window place: a screenshot's view token holds where its window was, and coordinates are refused before any input once it moved, was resized, left the screen or got a sheet over it; without a token they go as before")
