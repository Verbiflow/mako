import assert from "node:assert/strict"
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import {
  BACKGROUND_INPUT_LADDER,
  type SessionProbe,
  controlSessionProbe,
} from "./lib/control-session-probe.ts"
import { connectMcpComputerDriver, type ComputerDriverClient } from "../packages/control-runtime/src/computer-driver-client.js"
import { canonicalDriverPath } from "../packages/control-runtime/src/computer-paths.js"
import type { JsonValue } from "../packages/control-runtime/src/json.js"
import { computerHelpers, type StepClock } from "../packages/control/src/computer/steps.js"

const source = `
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({name:'fixture',version:'1'},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[{name:'get_window_state',description:'Native capture',inputSchema:{type:'object',properties:{session:{type:'string'},pid:{type:'integer'}},required:['session','pid']},annotations:{readOnlyHint:true}}]}));
server.setRequestHandler(CallToolRequestSchema,request=>({content:[{type:'image',mimeType:'image/png',data:'aW1hZ2U='},{type:'text',text:JSON.stringify(request.params.arguments)}],structuredContent:{session:request.params.arguments.session,pid:request.params.arguments.pid,max_elements:request.params.arguments.max_elements,screenshot_scale:2}}));
await server.connect(new StdioServerTransport());
`
// A driver-shaped fixture: numeric formats in its schemas, a window-state
// result that names its snapshot and writes the capture to disk, an
// unverifiable hotkey, an app list whose active app is never the target, a
// huge accessibility tree, and an echo of every forwarded argument.
// The fixture transport accepts degraded/malformed snapshots so the engine
// boundary, rather than the MCP SDK output validator, handles those cases.
const driverSource = `
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({name:'driver',version:'1'},{capabilities:{tools:{}}});
const target = {session:{type:'string'},pid:{type:'integer',format:'int32'},window_id:{type:'integer',format:'uint32'},element_token:{type:'string'},snapshot_id:{type:'string'},max_elements:{type:'integer',format:'uint32'},screenshot_out_file:{type:'string'},delivery_mode:{type:'string',enum:['background','foreground']}};
server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
  {name:'get_window_state',description:'Capture. Returns both.',inputSchema:{type:'object',properties:{...target,max_depth:{type:'integer'}},required:['session','pid','window_id']},outputSchema:{type:'object',properties:{snapshot_id:{type:['string','number']},pid:{type:'integer',format:'int32'},window_id:{type:'integer',format:'uint32'},screenshot_scale:{type:'number',format:'double'}}}},
  {name:'click',description:'Click',inputSchema:{type:'object',properties:{...target,button:{type:'string',enum:['left','right','middle']}},required:['session']}},
  {name:'hotkey',description:'Press a key combination.',inputSchema:{type:'object',properties:{...target,keys:{type:'array',items:{type:'string'}}},required:['session','keys']}},
  {name:'list_apps',description:'Apps',inputSchema:{type:'object',properties:{session:{type:'string'}}}},
  {name:'list_windows',description:'Windows',inputSchema:{type:'object',properties:{session:{type:'string'},pid:{type:'integer'},on_screen_only:{type:'boolean'}}}},
  {name:'get_accessibility_tree',description:'Whole tree',inputSchema:{type:'object',properties:target,required:['session','pid']}},
  {name:'zoom',description:'Zoom',inputSchema:{type:'object',properties:target,required:['session','pid','window_id']}},
  {name:'invoke_menu',description:'Invoke a menu item.',inputSchema:{type:'object',properties:{...target,path:{type:'array',items:{type:'string'}}},required:['session','pid','window_id','path']}},
  {name:'set_value',description:'Set a value.',inputSchema:{type:'object',properties:{...target,value:{type:'string'}},required:['session','element_token','value']}},
  {name:'set_agent_cursor_enabled',description:'Show or hide the agent cursor owned by a session.',inputSchema:{type:'object',properties:{session:{type:'string'},enabled:{type:'boolean'}},required:['session','enabled']}},
  {name:'set_agent_cursor_motion',description:'Configure only movement physics and visibility timing for a session cursor.',inputSchema:{type:'object',properties:{session:{type:'string'},glide_duration_ms:{type:['number','null']},dwell_after_click_ms:{type:['number','null']}},required:['session']}},
  {name:'get_config',description:'Config.',inputSchema:{type:'object',properties:{}}}
]}));
const cursorCalls=[]; const keyboardCalls=[]; const pointerCalls=[];
let writes=0; let clicks=0; let fieldValue=''; let captures=0; let images=0; let newest=''; let refreshes=0;
// Like the driver: every capture is a new snapshot and only the newest
// snapshot's tokens are honoured.
const stale=(token)=>typeof token==='string'&&token!=='refuse'&&!token.startsWith(newest+':');
server.setRequestHandler(CallToolRequestSchema,async request=>{
  const args=request.params.arguments;
  if(request.params.name==='get_window_state'){
    if(args.window_id===9004 && args.max_depth!==5) throw new Error('Native max_depth was not forwarded');
    if(args.window_id===9001 || args.window_id===9002 || (args.window_id===9003 && ++refreshes>1)){const value=args.window_id!==9002?{degraded:true,degraded_reason:'ax_window_unresolved',elements:[],elements_complete:true}:{snapshot_id:123,elements:[]};return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};}
    captures+=1; if(args.include_screenshot!==false) images+=1; newest='s'+(10+captures).toString(16).padStart(8,'0');
    const elements=[{element_token:newest+':0',role:'AXButton',label:'Go'},{element_token:newest+':90',role:'AXMenuBar',depth:0},{element_token:newest+':1',role:'AXMenuItem',label:'About',depth:1},...(clicks?[{element_token:newest+':2',role:'AXStaticText',label:'Done',value:'Done'}]:[]),{element_token:newest+':3',role:'AXTextField',label:'Name',value:fieldValue,value_exact:fieldValue!=='legacy-normalized'}];
    const value={snapshot_id:newest,pid:args.pid,window_id:args.window_id,max_elements:args.max_elements,screenshot_scale:2,tree_markdown:'- [0] AXWindow',_note:'prefer elements',elements,returned_element_count:elements.length,screenshot_file_path:args.screenshot_out_file,screenshot_mime_type:'image/png'};
    return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
  }
  if(stale(args.element_token)) return {isError:true,content:[{type:'text',text:'element_token is stale; call get_window_state again to refresh'}]};
  if(request.params.name==='click'){ pointerCalls.push(args); if(args.element_token==='refuse') return {isError:true,content:[{type:'text',text:'no such element in this snapshot'}]}; clicks+=1; const value={route:'accessibility',effect:'unverifiable',forwarded:args}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='set_agent_cursor_motion'){ cursorCalls.push({session:args.session,glide_duration_ms:args.glide_duration_ms,dwell_after_click_ms:args.dwell_after_click_ms}); const value={motion:{glide_duration_ms:args.glide_duration_ms,dwell_after_click_ms:args.dwell_after_click_ms},session:args.session}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='set_agent_cursor_enabled'){ cursorCalls.push({session:args.session,enabled:args.enabled}); const value={enabled:args.enabled,session:args.session}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='get_config'){ const value={cursorCalls,captures,images,writes,keyboardCalls,pointerCalls}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='set_value'&&args.value==='input-busy-fixture') return {isError:true,content:[{type:'text',text:'text input is already active for pid 1'}],structuredContent:{status:'refused',refusal:{code:'input_busy',message:'text input is already active for pid 1'}}};
  if(request.params.name==='set_value'&&args.value==='stale-cause-fixture') return {isError:true,content:[{type:'text',text:'element_token is stale; call get_window_state again to refresh (an earlier driver process issued it; the driver restarted since)'}],structuredContent:{status:'refused',refusal:{code:'stale_element_token',message:'element_token is stale; call get_window_state again to refresh',cause:'earlier_process',reason:'an earlier driver process issued it; the driver restarted since'}}};
  if(request.params.name==='set_value'){ writes+=1; fieldValue=args.value; if(args.value==='ax-unacknowledged-fixture') return {isError:true,content:[{type:'text',text:'AX action failed: AXUIElementPerformAction(AXPress) returned -25204'}]}; if(args.value==='unknown-outcome-fixture') return {isError:true,content:[{type:'text',text:'connection lost after possible write'}]}; const value={effect:'unverifiable',route:'accessibility',forwarded:args}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='invoke_menu'){ const value={effect:'invoked',path:args.path,forwarded:args}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='zoom') return {content:[{type:'image',mimeType:'image/png',data:'aW1hZ2U='}],structuredContent:{pid:args.pid,window_id:args.window_id,screenshot_scale:4}};
  if(request.params.name==='hotkey'){ keyboardCalls.push(args); const dropped=args.keys.includes('x'); const value={effect:'unverifiable',keys:args.keys,delivery:{mode:args.delivery_mode??'background'},pid:args.pid,...(dropped?{escalation:{reason:'delivery_failed',target:'foreground'},route:'synthetic_events'}:{})}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='list_apps'){ const value={apps:[{pid:1,active:true,name:'Other'},{pid:42,active:false,name:'Fixture'}]}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='list_windows'&&(args.pid===process.ppid||args.pid===999999)) return {content:[{type:'text',text:'{"windows":[]}'}],structuredContent:{windows:[]}};
  if(request.params.name==='list_windows'){ const value={windows:[{pid:args.pid,window_id:7,z_index:1,is_on_screen:true},{pid:args.pid,window_id:8,title:'',bounds:{x:0,y:0,width:1352,height:30},is_on_screen:false},{pid:args.pid,window_id:9,title:'Downloads',bounds:{x:0,y:0,width:900,height:600},is_on_screen:true}]}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  if(request.params.name==='get_accessibility_tree'){ const value={pid:args.pid,elements:Array.from({length:4000},(_,index)=>({element_index:index,role:'AXStaticText',label:'Row '+index+' '+'description '.repeat(6)}))}; return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value}; }
  return {content:[{type:'text',text:JSON.stringify(args)}]};
});
await server.connect(new StdioServerTransport());
`
const fixtureRoot = await mkdtemp(join(tmpdir(), "mako-computer-reconnect-"))
process.env.MAKO_CONTROL_ARTIFACTS = join(fixtureRoot, "artifacts")
const warnings: string[] = []
const originalWarn = console.warn
console.warn = (...values: unknown[]) => {
  warnings.push(values.map(String).join(" "))
}
const textBlocks = z.array(
  z.object({ type: z.string(), text: z.string().optional() })
)
const firstText = (content: CallToolResult["content"] | undefined) =>
  z.string().parse(textBlocks.parse(content)[0]?.text)
const exec = (client: SessionProbe, program: string) =>
  client.request({
    method: "exec",
    arguments: { source: program },
  })
try {
  for (const task of ["first", "second"]) {
    const marker = join(fixtureRoot, task)
    const failOnce = `import { existsSync, writeFileSync } from "node:fs"; const marker = ${JSON.stringify(marker)}; if (!existsSync(marker)) { writeFileSync(marker, "failed initialization"); process.exit(1); }\n`
    const server = controlSessionProbe(
      {
        command: process.execPath,
        args: ["--input-type=module", "--eval", failOnce + source],
      },
      task,
      undefined,
      { surface: "driver" }
    )
    const client = server
    try {


      assert.match(client.instructions ?? "", /delivered_chars/)
      assert.match(client.instructions ?? "", /invoke_menu/)
      assert.match(client.instructions ?? "", /view\(target\)/)
      assert.match(client.instructions ?? "", /act\('click'/)
      // A failed driver start is reported and retried on the next call.
      const failed = await client.request({
        method: "help",
        arguments: {},
      })
      assert.equal(failed.isError, true)
      assert.match(String(failed.structuredContent?.message), /closed/i)
      // The program tool's description carries the reference, read from the
      // live driver: helpers first, then every action with its return shape.
      const execDescription = await client.reference()
      const unsupportedDepth = await client.request({
        method: "exec",
        arguments: { source: "return await computer.get_window_state({pid:42,max_depth:5})" },
      })
      assert.equal(unsupportedDepth.isError, true)
      assert.equal(unsupportedDepth.structuredContent?.code, "unsupported-operation")
      assert.equal(unsupportedDepth.structuredContent?.outcome, "not-dispatched")
      assert.match(
        execDescription,
        /Helpers \(async, available in every program\):\n  view\(/
      )
      assert.match(execDescription, /\n  act\(action, args/)
      assert.match(
        execDescription,
        /\n  computer\.get_window_state\(\{pid, include_markdown\?, include_menu_bar\?\}\)  Native capture$/
      )
      const help = z
        .object({
          actions: z.array(
            z.object({ action: z.string(), signature: z.string() })
          ),
          routes: z.array(z.object({ route: z.string() })),
        })
        .parse(
          JSON.parse(
            firstText(
              (
                await client.request({
                  method: "help",
                  arguments: {},
                })
              ).content
            )
          )
        )
      assert.deepEqual(help.actions, [
        {
          action: "script",
          signature: "computer.script({language?, source, timeout_ms?})",
        },
        {
          action: "shell",
          signature: "computer.shell({command, cwd?, timeout_ms?})",
        },
        { action: "page_routes", signature: "computer.page_routes({})" },
        {
          action: "get_window_state",
          signature:
            "computer.get_window_state({pid, include_markdown?, include_menu_bar?})",
        },
      ])
      assert.deepEqual(
        help.routes.map((rung) => rung.route),
        BACKGROUND_INPUT_LADDER.map((rung) => rung.route)
      )
      const detail = z
        .object({
          action: z.literal("get_window_state"),
          inputSchema: z.object({
            properties: z.record(z.string(), z.json()),
            required: z.array(z.string()),
          }),
          annotations: z.object({ readOnlyHint: z.literal(true) }),
          notes: z.array(z.string()),
        })
        .parse(
          JSON.parse(
            firstText(
              (
                await client.request({
                  method: "help",
                  arguments: { tool: "get_window_state" },
                })
              ).content
            )
          )
        )
      assert.equal(detail.inputSchema.properties.session, undefined)
      assert.deepEqual(detail.inputSchema.required, ["pid"])
      assert.match(detail.notes.join(" "), /max_elements to 300/)
      const result = await exec(
        client,
        "return await computer.get_window_state({pid: 42, session: 'other-task'})"
      )
      assert.ok(!result.isError, JSON.stringify(result))
      // A program's result is the driver's data itself, with the image it
      // carried on `content`; the MCP envelope and the text echo are gone.
      const value = z
        .object({
          session: z.string(),
          pid: z.number(),
          screenshot_scale: z.number(),
          max_elements: z.number(),
          content: z.array(
            z.object({
              type: z.string(),
              data: z.string().optional(),
              mimeType: z.string().optional(),
            })
          ),
        })
        .strict()
        .parse(JSON.parse(firstText(result.content)))
      assert.match(value.session, new RegExp(`^mako-${task}-[0-9a-f]{8}$`))
      assert.equal(value.screenshot_scale, 2)
      assert.equal(value.pid, 42)
      assert.equal(value.max_elements, 300)
      assert.deepEqual(value.content, [
        { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
      ])
    } finally {

      await server.close()
    }
  }

  // The driver refuses an output path whose deepest existing ancestor is a
  // symbolic link (macOS `/tmp`), so the wrapper forwards the real ancestor.
  const real = join(fixtureRoot, "real")
  const link = join(fixtureRoot, "link")
  await mkdir(real)
  await symlink(real, link)
  const realRoot = await realpath(real)
  assert.equal(
    await canonicalDriverPath(join(link, "nested", "shot.png")),
    join(realRoot, "nested", "shot.png")
  )
  assert.equal(
    await canonicalDriverPath("captures/shot.png", link),
    join(realRoot, "captures", "shot.png")
  )
  assert.equal(
    await canonicalDriverPath("~/mako-missing-dir/shot.png"),
    join(await realpath(homedir()), "mako-missing-dir", "shot.png")
  )

  // Previews are posted to the host's control endpoint; capture them here.
  const observations: Array<{
    operation: string
    status: string
    image?: { data: string; mimeType: string }
  }> = []
  const browserCommands: unknown[] = []
  let browserOwnerReleases = 0
  /** What each input asked the desktop before it went (`NativeDriveGate`): the window and the tool. */
  const driveAsks: unknown[] = []
  /** How long the desktop takes to answer an ask, so a case can hold an input in its checks before it is sent. */
  let driveAnswerMs = 0
  const control = createServer((request, response) => {
    let body = ""
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8")
    })
    request.on("end", () => {
      if (request.url === "/browser/release-owner") {
        browserOwnerReleases++
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, value: { released: 0, closed: 0 } }))
        return
      }
      const parsed = z.json().parse(JSON.parse(body))
      // The desktop answers each input's ask with the drive's state; nobody here has paused or stopped it.
      if (request.url === "/computer-drive") {
        driveAsks.push(parsed)
        setTimeout(() => response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, value: { state: "active" } })), driveAnswerMs)
        return
      }
      if (request.url === "/browser") {
        browserCommands.push(parsed)
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, value: { echo: parsed } }))
        return
      }
      observations.push(
        z
          .object({
            operation: z.string(),
            status: z.string(),
            image: z
              .object({ data: z.string(), mimeType: z.string() })
              .optional(),
          })
          .parse(parsed)
      )
      response.writeHead(200).end("{}")
    })
  })
  await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve))
  const port = z.object({ port: z.number() }).parse(control.address()).port
  process.env.MAKO_CONTROL_URL = `http://127.0.0.1:${port}/browser`
  process.env.MAKO_CONTROL_TOKEN = "fixture-token"
  process.env.ELECTRON_RUN_AS_NODE = "1"
  const server = controlSessionProbe(
    {
      command: process.execPath,
      args: ["--input-type=module", "--eval", driverSource],
    },
    "paths",
    undefined,
    { surface: "driver" }
  )
  const client = server
  try {


    assert.match(await client.reference(), /computer\.get_window_state/)
    const statusSchema = z.object({
      available: z.literal(true),
      driverTools: z.literal(12),
      agentCursor: z.string(),
      program: z.literal("mako-control exec"),
      helpers: z.array(z.string()),
      makoActions: z.array(z.string()),
      browser: z.string(),
      inputRoutes: z.object({
        default: z.literal("background"),
        order: z.array(z.string()),
        foreground: z.literal("explicit-preflight"),
        automaticEscalation: z.literal(false),
      }),
      frontingEvents: z.number(),
      pageRoutes: z.record(z.string(), z.json()),
      artifacts: z.string(),
    })
    const readStatus = async () =>
      statusSchema.parse(
        JSON.parse(
          firstText(
            (
              await client.request({
                method: "status",
                arguments: {},
              })
            ).content
          )
        )
      )
    const status = await readStatus()
    z.object({}).parse(
      JSON.parse(
        firstText(
          (
            await client.request({
              method: "status",
              arguments: {},
            })
          ).content
        )
      )
    )
    assert.deepEqual(status.helpers, [
      "view",
      "act",
      "until",
      "expect",
      "token",
      "windows",
      "fill",
      "submit",
      "routes",
      "route",
    ])
    assert.deepEqual(status.makoActions, ["script", "shell", "page_routes"])
    assert.match(status.browser, /available in programs/)
    assert.equal(status.frontingEvents, 0)
    assert.deepEqual(status.pageRoutes, {})
    assert.equal(status.inputRoutes.order[0], "accessibility")
    assert.equal(status.inputRoutes.order.at(-1), "foreground")
    assert.ok(status.artifacts.startsWith(join(fixtureRoot, "artifacts")))
    const hotkeyHelp = z
      .object({
        signature: z.string(),
        notes: z.array(z.string()),
        inputSchema: z.object({
          properties: z.object({
            pid: z.object({ minimum: z.number(), maximum: z.number() }),
          }),
        }),
      })
      .parse(
        JSON.parse(
          firstText(
            (
              await client.request({
                method: "help",
                arguments: { tool: "hotkey" },
              })
            ).content
          )
        )
      )
    assert.match(hotkeyHelp.signature, /^computer\.hotkey\(\{/)
    assert.match(hotkeyHelp.notes.join("\n"), /never escalates automatically/)
    assert.match(hotkeyHelp.notes.join("\n"), /invoke_menu/)
    assert.match(hotkeyHelp.signature, /foreground\?, force\?\}\)$/)
    assert.equal(
      hotkeyHelp.inputSchema.properties.pid.minimum,
      -2_147_483_648,
      "driver formats are published as ranges"
    )
    const shot = join(link, "nested", "shot.png")
    await mkdir(join(realRoot, "nested"))
    const pixels = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aOioAAAAASUVORK5CYII=",
      "base64"
    )
    await writeFile(join(realRoot, "nested", "shot.png"), pixels)
    const result = await exec(
      client,
      `return await computer.get_window_state({pid: 42, window_id: 7, screenshot_out_file: ${JSON.stringify(shot)}})`
    )
    assert.ok(!result.isError, JSON.stringify(result))
    const captured = z
      .object({
        snapshot_id: z.string(),
        max_elements: z.number(),
        screenshot_file_path: z.string(),
        tree_markdown: z.string().optional(),
        _note: z.string().optional(),
        content: z.array(z.json()).optional(),
        elements: z.array(z.object({ role: z.string() })),
        returned_element_count: z.number(),
        menu_bar_elements_omitted: z.number(),
      })
      .parse(JSON.parse(firstText(result.content)))
    assert.equal(captured.max_elements, 300)
    assert.equal(
      captured.screenshot_file_path,
      join(realRoot, "nested", "shot.png")
    )
    assert.equal(captured.tree_markdown, undefined)
    assert.equal(captured._note, undefined)
    assert.equal(captured.content, undefined, "no image, no content")
    // The application's menu bar is not part of a window state.
    assert.deepEqual(
      captured.elements.map((element) => element.role),
      ["AXButton", "AXTextField"]
    )
    assert.equal(captured.returned_element_count, 2)
    assert.equal(captured.menu_bar_elements_omitted, 2)
    const verbose = await exec(
      client,
      "return await computer.get_window_state({pid: 42, window_id: 7, max_elements: 5, include_markdown: true, include_menu_bar: true})"
    )
    const verboseState = z
      .object({
        tree_markdown: z.string(),
        max_elements: z.number(),
        elements: z.array(z.json()),
        include_menu_bar: z.boolean().optional(),
      })
      .parse(JSON.parse(firstText(verbose.content)))
    assert.equal(verboseState.max_elements, 5)
    assert.equal(verboseState.elements.length, 4)
    assert.equal(
      verboseState.include_menu_bar,
      undefined,
      "Mako's flags never reach the driver"
    )

    // list_windows rows carry a kind; windows() drops the helper strips and
    // puts the titled document before the untitled unknown window.
    const kinds = await exec(
      client,
      "const listed = await computer.list_windows({pid: 42}); const documents = await windows(42); return {kinds: listed.windows.map(w => [w.window_id, w.kind]), documents: documents.map(w => w.window_id)}"
    )
    assert.deepEqual(JSON.parse(firstText(kinds.content)), {
      kinds: [
        [7, "unknown"],
        [8, "helper"],
        [9, "document"],
      ],
      documents: [9, 7],
    })

    // view reads the window as lines; act performs a step and returns what
    // changed; expect stops a program on a screen it did not assume.
    const stepped = await exec(
      client,
      "const lines = await view({pid: 42, window_id: 7}); const step = await act('click', {element_token: lines[0].split(' ')[0]}, {settle: 10, wait: 50}); await expect(l => l.some(line => /Done/.test(line)), 'Done never showed'); let failed; try { await expect(l => l.length === 99, 'Wrong screen') } catch (error) { failed = error.message.split('\\n')[0] } return {lines, step, failed, target: state.target}"
    )
    assert.ok(!stepped.isError, JSON.stringify(stepped))
    const steppedResult = z
      .object({
        lines: z.array(z.string()),
        step: z.object({
          action: z.string(),
          result: z.record(z.string(), z.json()),
          added: z.array(z.string()),
          removed: z.array(z.string()),
          unchanged: z.number(),
        }),
        failed: z.string(),
        target: z.object({ pid: z.number(), window_id: z.number() }),
      })
      .parse(JSON.parse(firstText(stepped.content)))
    assert.deepEqual(
      steppedResult.lines.map((line) => line.replace(/^s[0-9a-f]{8}/, "s*")),
      ['s*:0 Button "Go"', 's*:3 TextField "Name"']
    )
    assert.equal(steppedResult.step.action, "click")
    assert.deepEqual(steppedResult.step.result, {
      route: "accessibility",
      effect: "unverifiable",
    })
    assert.deepEqual(
      steppedResult.step.added.map((line) =>
        line.replace(/^s[0-9a-f]{8}/, "s*")
      ),
      ['s*:2 StaticText "Done"']
    )
    assert.deepEqual(steppedResult.step.removed, [])
    assert.equal(steppedResult.step.unchanged, 2)
    assert.equal(steppedResult.failed, "Wrong screen. The window shows:")
    assert.deepEqual(steppedResult.target, { pid: 42, window_id: 7 })

    // The click waits on its checks before it is sent (the desktop's answer, here 150 ms), well past act's 10 ms
    // settle. act's read of the window waits for the click to reach the driver: read first, it would take a new
    // snapshot and the driver would refuse the click's token as stale.
    driveAnswerMs = 150
    const held = await exec(
      client,
      "const lines = await view({pid: 42, window_id: 7}); const step = await act('click', {element_token: lines[0].split(' ')[0]}, {settle: 10, wait: 50}); return step.action"
    ).finally(() => { driveAnswerMs = 0 })
    assert.ok(!held.isError, `a read during an input's checks never makes its token stale: ${JSON.stringify(held)}`)

    // fill returns its exact read-back view. The next action takes a token
    // from that view; Mako never guesses that an older role/label still names
    // the same control.
    const composed = await exec(
      client,
      "const lines = await view({pid: 42, window_id: 7}); const field = lines.find(l => /TextField/.test(l)).split(' ')[0]; const oldButton = lines.find(l => /Button \"Go\"/.test(l)).split(' ')[0]; const written = await fill(field, 'fresh'); const button = written.view.find(l => /Button \"Go\"/.test(l)).split(' ')[0]; const clicked = await act('click', {element_token: button}, {settle: 10, wait: 50}); let stale; try { await computer.click({element_token: oldButton}) } catch (error) { stale = error.message } return {confirmed: written.confirmed, oldButton, button, clicked: clicked.result, stale}"
    )
    assert.ok(!composed.isError, JSON.stringify(composed))
    const composedResult = z
      .object({
        confirmed: z.boolean(),
        oldButton: z.string(),
        button: z.string(),
        clicked: z.object({ route: z.string() }).loose(),
        stale: z.string(),
      })
      .parse(JSON.parse(firstText(composed.content)))
    assert.equal(composedResult.confirmed, true)
    assert.notEqual(composedResult.oldButton, composedResult.button)
    assert.equal(composedResult.clicked.route, "accessibility")
    assert.match(composedResult.stale, /stale/)

    // fill writes through set_value and reads the control back by role and
    // label; submit confirms; routes decides before any round trip.
    const filled = await exec(
      client,
      "const lines = await view({pid: 42, window_id: 7}); const field = lines.find(l => /TextField/.test(l)).split(' ')[0]; const written = await fill(field, 'Ada', {wait: 300}); const current = written.view.find(l => /TextField/.test(l)).split(' ')[0]; const sent = await submit(current); const verdicts = await routes(); return {written, sent: sent.route, verdicts}"
    )
    assert.ok(!filled.isError, JSON.stringify(filled))
    const filledResult = z
      .object({
        written: z.object({
          action: z.literal("fill"),
          route: z.literal("set_value"),
          confirmed: z.literal(true),
          line: z.string(),
          view: z.array(z.string()),
        }),
        sent: z.literal("confirm"),
        verdicts: z.object({
          target: z.object({
            pid: z.number(),
            window_id: z.number(),
          }),
          routes: z.array(
            z.object({
              route: z.string(),
              status: z.string(),
              reason: z.string().optional(),
            })
          ),
        }),
      })
      .parse(JSON.parse(firstText(filled.content)))
    assert.match(filledResult.written.line, /TextField "Name" ="Ada"$/)
    assert.deepEqual(filledResult.verdicts.target, {
      pid: 42,
      window_id: 7,
    })
    const keyboardCapability = filledResult.verdicts.routes.find(
      (route) => route.route === "pid-keyboard"
    )
    assert.equal(keyboardCapability?.status, "unavailable")
    assert.match(keyboardCapability?.reason ?? "", /2 document windows/)
    assert.equal(
      filledResult.verdicts.routes.find((route) => route.route === "page")
        ?.status,
      "unavailable"
    )
    // A refused driver action is a thrown error inside the program.
    const refused = await exec(
      client,
      "try { await computer.click({pid: 42, element_token: 'refuse'}); return 'ran' } catch (error) { return error.message }"
    )
    assert.equal(
      JSON.parse(firstText(refused.content)),
      "no such element in this snapshot"
    )

    // A chain: observe, act by token (the snapshot's pid and window follow),
    // and return only what was decided from.
    const executed = await exec(
      client,
      "const view = await computer.get_window_state({pid: 42, window_id: 7}); state.token = view.elements[0].element_token; const clicked = await computer.click({element_token: state.token}); return {snapshot: view.snapshot_id, click: clicked.forwarded}"
    )
    const executedResult = z
      .object({
        snapshot: z.string(),
        click: z.object({
          pid: z.number(),
          window_id: z.number(),
          session: z.string(),
        }),
      })
      .parse(JSON.parse(firstText(executed.content)))
    assert.match(executedResult.snapshot, /^s[0-9a-f]{8}$/)
    assert.equal(executedResult.click.pid, 42)
    assert.equal(executedResult.click.window_id, 7)
    assert.match(executedResult.click.session, /^mako-paths-[0-9a-f]{8}$/)
    // The driver's animated agent cursor is quieted once per session (the
    // awaited glide made every action on a new element 2.5 s), before the
    // first call that names the session, and never toggled again.
    const cursor = z
      .object({
        cursorCalls: z.array(
          z.union([
            z.object({ session: z.string(), enabled: z.boolean() }),
            z.object({
              session: z.string(),
              glide_duration_ms: z.number(),
              dwell_after_click_ms: z.number(),
            }),
          ])
        ),
      })
      .parse(
        JSON.parse(
          firstText(
            (await exec(client, "return await computer.get_config({})")).content
          )
        )
      )
    assert.deepEqual(cursor.cursorCalls, [
      {
        session: executedResult.click.session,
        glide_duration_ms: 1,
        dwell_after_click_ms: 0,
      },
      { session: executedResult.click.session, enabled: false },
    ])
    assert.ok(
      Buffer.byteLength(JSON.stringify(executed.content)) < 400,
      "the chain returns its decision, not the tree"
    )
    // A token cannot be redirected to another application by supplying a conflicting pid.
    const explicit = await exec(
      client,
      "const clicked = await computer.click({element_token: state.token, pid: 99}); return clicked.forwarded.pid"
    )
    assert.deepEqual(JSON.parse(firstText(explicit.content)), { code: "stale-reference", message: "The snapshot changed or belongs to a different window. Observe this window again. Nothing was sent.", outcome: "not-dispatched" })

    // emitImage carries the snapshot receipt beside the pixels.
    const emitted = await exec(
      client,
      "const zoom = await computer.zoom({pid:42,window_id:7}); emitImage(zoom)"
    )
    const emittedContent = z
      .array(
        z.discriminatedUnion("type", [
          z.object({ type: z.literal("text"), text: z.string() }),
          z.object({
            type: z.literal("image"),
            data: z.string(),
            mimeType: z.string(),
          }),
        ])
      )
      .parse(emitted.content)
    assert.deepEqual(JSON.parse(firstText(emittedContent)), {
      pid: 42,
      window_id: 7,
      screenshot_scale: 4,
    })
    assert.equal(emittedContent[1]?.type, "image")

    // A background Cmd chord is refused before the driver is asked; force
    // posts it, and the flag never reaches the driver.
    const chord = await exec(
      client,
      "try { await computer.hotkey({pid: 42, window_id: 7, keys: ['cmd', 'a']}); return 'posted' } catch (error) { return error.message }"
    )
    assert.match(
      String(JSON.parse(firstText(chord.content))),
      /Background Command.*Nothing was posted/
    )
    const forced = await exec(
      client,
      "return await computer.hotkey({pid: 42, window_id: 7, keys: ['cmd', 'a'], force: true})"
    )
    assert.ok(!forced.isError, JSON.stringify(forced))
    const forcedResult = z
      .object({ keys: z.array(z.string()), force: z.boolean().optional() })
      .loose()
      .parse(JSON.parse(firstText(forced.content)))
    assert.deepEqual(forcedResult.keys, ["cmd", "a"])
    assert.equal(forcedResult.force, undefined, "Mako's flag is stripped")

    // A background hotkey goes through unchanged; a result the driver could
    // not confirm carries Mako's reading and the routes that can do the job.
    const combo = await exec(
      client,
      "return await computer.hotkey({pid: 42, window_id: 7, keys: ['shift', 'left']})"
    )
    assert.ok(!combo.isError, JSON.stringify(combo))
    const comboSchema = z
      .object({
        effect: z.literal("unverifiable"),
        delivery: z.object({ mode: z.literal("background") }),
        mako_routes: z.object({
          status: z.enum(["unverifiable", "unconfirmed"]),
          reason: z.string(),
          routes: z.string(),
        }),
        escalation: z.object({ reason: z.string() }).strict().optional(),
        content: z.array(z.json()).optional(),
      })
      .loose()
    const comboResult = comboSchema.parse(JSON.parse(firstText(combo.content)))
    assert.equal(comboResult.mako_routes.status, "unverifiable")
    assert.match(comboResult.mako_routes.routes, /invoke_menu/)
    // The program sees the structured data once: no envelope, no text echo.
    assert.equal(comboResult.content, undefined)
    // The driver's delivery_failed escalation becomes an unconfirmed verdict
    // with the routes that work; its foreground nudge is stripped to the reason.
    const dropped = comboSchema.parse(
      JSON.parse(
        firstText(
          (
            await exec(
              client,
              "return await computer.hotkey({pid: 42, window_id: 7, keys: ['shift', 'x']})"
            )
          ).content
        )
      )
    )
    assert.equal(dropped.mako_routes.status, "unconfirmed")
    assert.match(dropped.mako_routes.reason, /Read the field back/)
    assert.match(dropped.mako_routes.routes, /set_value/)
    assert.deepEqual(dropped.escalation, { reason: "delivery_failed" })

    // Foreground delivery is declared with foreground: true, and then still
    // meets Mako's preflight: the fixture's active app is pid 1, so pid 42
    // is refused before dispatch.
    const undeclared = await exec(
      client,
      "return await computer.hotkey({pid: 42, window_id: 7, keys: ['cmd', 'z'], delivery_mode: 'foreground'})"
    )
    assert.equal(undeclared.isError, true)
    assert.match(
      String(undeclared.structuredContent?.message),
      /Pass foreground: true/
    )
    const foreground = await exec(
      client,
      "return await computer.hotkey({pid: 42, window_id: 7, keys: ['cmd', 'z'], delivery_mode: 'foreground', foreground: true})"
    )
    assert.equal(foreground.isError, true)
    assert.match(String(foreground.structuredContent?.message), /not frontmost/)
    // The refusal is a thrown error inside the program, so a program can
    // catch it and take a background route instead.
    const recovered = await exec(
      client,
      "try { await computer.hotkey({pid: 42, window_id: 7, keys: ['cmd', 'z'], delivery_mode: 'foreground', foreground: true}); return 'sent' } catch (error) { return {refused: error.message.includes('frontmost')} }"
    )
    assert.deepEqual(JSON.parse(firstText(recovered.content)), {
      refused: true,
    })

    // Fronting is declared and counted: invoke_menu without the flag is
    // refused before the driver; with it the result reports fronted.ms.
    const menuRefused = await exec(
      client,
      "try { await computer.invoke_menu({pid: 42, window_id: 7, path: ['Edit', 'Select All']}); return 'invoked' } catch (error) { return error.message }"
    )
    assert.match(
      String(JSON.parse(firstText(menuRefused.content))),
      /takes the user's screen.*Pass foreground: true/
    )
    const menu = await exec(
      client,
      "return await computer.invoke_menu({pid: 42, window_id: 7, path: ['Edit', 'Select All'], foreground: true})"
    )
    assert.ok(!menu.isError, JSON.stringify(menu))
    const menuResult = z
      .object({
        effect: z.literal("invoked"),
        fronted: z.object({ pid: z.literal(42), ms: z.number() }),
        forwarded: z.object({ foreground: z.boolean().optional() }).loose(),
      })
      .loose()
      .parse(JSON.parse(firstText(menu.content)))
    assert.equal(menuResult.forwarded.foreground, undefined)
    assert.equal((await readStatus()).frontingEvents, 1)

    // Mako's own actions: a shell command and, on macOS, a JXA script, each
    // returning the command's output as data.
    const shellRun = await exec(
      client,
      "return await computer.shell({command: 'printf hi; printf err 1>&2; exit 3'})"
    )
    assert.ok(!shellRun.isError, JSON.stringify(shellRun))
    assert.deepEqual(
      z
        .object({
          stdout: z.string(),
          stderr: z.string(),
          exit_code: z.number(),
          timed_out: z.boolean(),
          truncated: z.boolean(),
        })
        .parse(JSON.parse(firstText(shellRun.content))),
      {
        stdout: "hi",
        stderr: "err",
        exit_code: 3,
        timed_out: false,
        truncated: false,
      }
    )
    // Installed workers run in Electron's Node mode; an Electron app started
    // from a command must start as an app.
    const inherited = await exec(
      client,
      `return await computer.shell({command: 'printf %s "\${ELECTRON_RUN_AS_NODE-unset}:\${MAKO_CONTROL_TOKEN}"'})`
    )
    assert.equal(
      z
        .object({ stdout: z.string() })
        .loose()
        .parse(JSON.parse(firstText(inherited.content))).stdout,
      "unset:"
    )
    const slow = await exec(
      client,
      "return await computer.shell({command: 'sleep 5', timeout_ms: 200})"
    )
    assert.equal(
      z
        .object({ timed_out: z.boolean() })
        .loose()
        .parse(JSON.parse(firstText(slow.content))).timed_out,
      true
    )
    if (process.platform === "darwin") {
      const script = await exec(
        client,
        "return await computer.script({language: 'jxa', source: '(function(){ return 6 * 7 })()'})"
      )
      assert.ok(!script.isError, JSON.stringify(script))
      const scriptResult = z
        .object({ stdout: z.string(), exit_code: z.number() })
        .loose()
        .parse(JSON.parse(firstText(script.content)))
      assert.equal(scriptResult.stdout, "42\n")
      assert.equal(scriptResult.exit_code, 0)
    }

    // The browser object rides on the host's browser control: a valid
    // command reaches it, an invalid one is refused before dispatch.
    const browserCommandCount = browserCommands.length
    const browsed = await exec(
      client,
      "const status = await browser.status({}); let refused; try { await browser.click({}) } catch (error) { refused = error.message } return {status, refused}"
    )
    assert.ok(!browsed.isError, JSON.stringify(browsed))
    const browsedResult = z
      .object({
        status: z.object({ echo: z.object({ action: z.literal("status") }) }),
        refused: z.string(),
      })
      .parse(JSON.parse(firstText(browsed.content)))
    assert.match(browsedResult.refused, /Invalid arguments for browser\.click/)
    assert.equal(browserCommands.length, browserCommandCount + 1)
    assert.deepEqual(browserCommands.at(-1), { action: "status" })

    // A huge tree returned from a program is written whole and outlined.
    const huge = await exec(
      client,
      "return await computer.get_accessibility_tree({pid: 42})"
    )
    assert.ok(!huge.isError, JSON.stringify(huge).slice(0, 300))
    const receipt = z
      .object({
        artifact: z.literal(true),
        kind: z.literal("json"),
        path: z.string(),
        bytes: z.number(),
        outline: z.object({
          type: z.literal("object"),
          keys: z.array(
            z.object({ name: z.string(), type: z.string(), bytes: z.number() })
          ),
        }),
      })
      .parse(JSON.parse(firstText(huge.content)))
    assert.ok(receipt.bytes > 200_000)
    assert.ok(
      receipt.path.startsWith(join(fixtureRoot, "artifacts", "computer"))
    )
    const elements = receipt.outline.keys.find((key) => key.name === "elements")
    assert.equal(elements?.type, "array")
    const saved = z
      .object({ elements: z.array(z.json()) })
      .parse(JSON.parse(await readFile(receipt.path, "utf8")))
    assert.equal(saved.elements.length, 4000, "nothing was cut")
    // The same tree filtered inside the program stays inline.
    const filtered = await exec(
      client,
      "const tree = await computer.get_accessibility_tree({pid: 42}); return tree.elements.filter(e => e.label.startsWith('Row 39')).map(e => e.element_index)"
    )
    assert.equal(
      z.array(z.number()).parse(JSON.parse(firstText(filtered.content))).length,
      111
    )

    for (let attempt = 0; attempt < 100; attempt++) {
      if (observations.some((entry) => entry.image)) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const preview = observations.find(
      (entry) =>
        entry.operation === "get_window_state" && entry.status === "observed"
    )
    assert.ok(preview?.image, "the file capture reaches the preview")
    assert.equal(preview.image.mimeType, "image/png")
    assert.equal(preview.image.data, pixels.toString("base64"))
  } finally {

    await server.close()
    assert.ok(browserOwnerReleases > 0)
    assert.ok(driveAsks.some((ask) => JSON.stringify(ask) === JSON.stringify({ pid: 42, windowId: 7, tool: "click" })), "an input asks the desktop first, naming its window")
    control.close()
    delete process.env.MAKO_CONTROL_URL
    delete process.env.MAKO_CONTROL_TOKEN
    delete process.env.ELECTRON_RUN_AS_NODE
  }
  assert.deepEqual(
    warnings.filter((line) => /unknown format/i.test(line)),
    [],
    "driver integer formats compile without validator warnings"
  )
} finally {
  console.warn = originalWarn
  await rm(fixtureRoot, { recursive: true, force: true })
}

let unifiedPageValue = ""
let programCancellations = 0
const unifiedNavigations: string[] = []
const cancellationStarted = Promise.withResolvers<void>()
let holdPageObservation = false
const pageObservationStarted = Promise.withResolvers<void>()
const pageObservationReleased = Promise.withResolvers<void>()
const waitingDialog = Promise.withResolvers<void>()
const answeredDialog = Promise.withResolvers<void>()
const unifiedPageTarget = {
  browser: "fixture-browser",
  tab: "fixture-tab",
  generation: "fixture-generation",
  lease: "fixture-lease",
}
const unifiedServer = controlSessionProbe(
  {
    command: process.execPath,
    args: ["--input-type=module", "--eval", driverSource],
  },
  "unified-control",
  undefined,
  {
    surface: "control",
    onProgramCancelled: () => { programCancellations++ },
    browserCall: async (command, signal): Promise<JsonValue> => {
      if (command.action === "status")
        return [{ id: "fixture-browser", connection: { status: "connected" } }]
      if (command.action === "connect") {
        assert.equal(command.browser, "fixture-browser")
        return { status: "connected", generation: "fixture-generation" }
      }
      if (command.action === "tabs")
        return [{ id: "fixture-tab", title: "Fixture", url: "about:blank" }]
      if (command.action === "open" || command.action === "select")
        return unifiedPageTarget
      if (command.action === "observe") {
        if (holdPageObservation) {
          holdPageObservation = false
          pageObservationStarted.resolve()
          await pageObservationReleased.promise
        }
        return {
          observation: `page-${unifiedPageValue || "empty"}`,
          nodes: [
            {
              depth: 0,
              role: "RootWebArea",
              name: "Fixture settings",
            },
            {
              depth: 1,
              role: "region",
              name: "Account",
            },
            {
              ref: "abc123:1",
              depth: 2,
              role: "textbox",
              name: "Page proof",
              value: unifiedPageValue,
            },
          ],
          viewport: null,
          matched: 1,
          nextOffset: null,
          omitted: 0,
          truncatedTextFields: 0,
        }
      }
      if (command.action === "cdp" && command.params.expression === "release-observation") {
        await pageObservationStarted.promise
        pageObservationReleased.resolve()
        return { result: { value: true } }
      }
      if (command.action === "navigate") {
        unifiedNavigations.push(command.url)
        if (command.url.endsWith("/lost-reply")) throw new Error("reply lost after navigation")
        if (command.url.endsWith("/dialog-wait")) {
          waitingDialog.resolve()
          await answeredDialog.promise
        }
        if (command.url.endsWith("/late-cancellation")) {
          cancellationStarted.resolve()
          // Simulate a backend which completes input after transport cancellation.
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => setTimeout(resolve, 5), { once: true }))
        }
        return { completion: "commit" }
      }
      if (command.action === "dialog") {
        await waitingDialog.promise
        answeredDialog.resolve()
        return { answered: command.respond ? { respond: command.respond } : {} }
      }
      if (command.action === "children") return { children: [], note: "fixture" }
      if (command.action === "type") {
        unifiedPageValue = command.text
        return { typed: true }
      }
      if (command.action === "screenshot")
        return { data: "aW1hZ2U=", mimeType: "image/png", view: "fixture-view" }
      if (command.action === "cdp") return { result: { value: command.method } }
      return { echo: command }
    },
  }
)
const unifiedClient = unifiedServer
try {


  assert.match(
    unifiedClient.instructions ?? "",
    /Mako browser and computer use — persistent JavaScript/
  )
  const help = JSON.parse(
    firstText(
      (
        await unifiedClient.request({
          method: "help",
          arguments: {},
        })
      ).content
    )
  )
  assert.equal(help.version, 2)
  assert.match(help.handles, /control.window/)
  const protocolHelp = JSON.parse(
    firstText(
      (
        await unifiedClient.request({
          method: "help",
          arguments: { domain: "Runtime", method: "evaluate" },
        })
      ).content
    )
  )
  assert.equal(protocolHelp.command.name, "evaluate")
  const routed = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `state.window = control.window({pid:42,window_id:7});
const before = await state.window.observe();
state.oldRef = before.get({role:'TextField',name:'Name'}).ref;
await control.connectBrowser('fixture-browser');
const receipt = await state.window.setValue(state.oldRef, 'unified');
return {ref: state.oldRef, line: before.lines.find(line => line.includes('Name')), receipt, proof: await state.window.expect({role:'TextField',name:'Name',value:'unified'})};`,
    },
  })
  assert.ok(!routed.isError, JSON.stringify(routed))
  const result = JSON.parse(firstText(routed.content))
  assert.match(result.ref, /^n\d+$/, "a native element prints a short alias, not the driver token")
  assert.doesNotMatch(result.line, /s[0-9a-f]{8}:/)
  assert.equal(result.receipt.status, "dispatched")
  assert.equal(result.receipt.verification, "not-requested")
  assert.equal(result.receipt.route, "accessibility")
  assert.equal(result.receipt.observation, undefined)
  assert.equal(result.proof.status, "matched")
  assert.equal(result.proof.evidence.value, "unified")
  const lossy = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const view=await state.window.observe();
await state.window.setValue(view.get({role:'TextField',name:'Name'}).ref,'legacy-normalized');
try {await state.window.expect({role:'TextField',name:'Name',value:'legacy-normalized'},{timeoutMs:0});return 'false positive'} catch(e) {return e.message}`,
    },
  })
  assert.match(firstText(lossy.content), /Exact value unavailable/)
  const reuse = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `let stale; try { await state.window.setValue(state.oldRef,'bad') } catch(e) { stale=e.message }; return {stale,view:await state.window.observe()}`,
    },
  })
  assert.ok(!reuse.isError, JSON.stringify(reuse))
  assert.match(firstText(reuse.content), /latest observation/)
  const removed = await unifiedClient.request({
    method: "exec",
    arguments: {
      source:
        "return {act:typeof control.act, page:typeof page, observe:typeof control.observe, advanced:typeof control.advanced}",
    },
  })
  assert.deepEqual(JSON.parse(firstText(removed.content)), {
    act: "undefined",
    page: "undefined",
    observe: "undefined",
    advanced: "undefined",
  })
  const crossTarget = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const observed = await control.window({pid:42,window_id:7}).observe();
const ref = observed.get({role:'Button',name:'Go'}).ref;
return control.window({pid:42,window_id:9}).activate(ref);`,
    },
  })
  assert.equal(crossTarget.isError, true)
  assert.match(
    String(crossTarget.structuredContent?.message),
    /belongs to another target/
  )
  assert.equal(crossTarget.structuredContent?.code, "stale-reference")
  assert.equal(crossTarget.structuredContent?.outcome, "not-dispatched")
  // An empty window list says whether the process runs at all, and never claims a permission refusal.
  const empty = await unifiedClient.request({
    method: "exec",
    arguments: { source: `return [await control.windows(${process.pid}), await control.windows(999999)]` },
  })
  assert.ok(!empty.isError, JSON.stringify(empty))
  const [windowless, missing] = z.array(z.object({ windows: z.array(z.unknown()), next: z.string() })).parse(JSON.parse(firstText(empty.content)))
  assert.deepEqual([windowless!.windows, missing!.windows], [[], []])
  assert.match(windowless!.next, new RegExp(`^Process ${process.pid} owns no native windows right now.*not a permission refusal.*control\\.browsers\\(\\)`))
  assert.equal(missing!.next, "No process 999999 is running. Use control.apps() for current PIDs.")
  const dispatchOnly = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const initial=await control.native('get_config');
const view=await state.window.observe(); const ref=view.get({role:'TextField',name:'Name'}).ref;
await state.window.setValue(ref,'dispatch-only');
let stale; try {await state.window.setValue(ref,'must-not-run')} catch(e) {stale={code:e.code,outcome:e.outcome}};
const final=await control.native('get_config'); return {reads:final.captures-initial.captures,images:final.images-initial.images,stale};`,
    },
  })
  assert.ok(!dispatchOnly.isError, JSON.stringify(dispatchOnly))
  assert.deepEqual(JSON.parse(firstText(dispatchOnly.content)), {
    reads: 1,
    images: 0,
    stale: { code: "stale-reference", outcome: "not-dispatched" },
  })
  const unknown = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const view=await state.window.observe(); const faults=[];
try {await state.window.setValue(view.get({role:'TextField',name:'Name'}).ref,'unknown-outcome-fixture')} catch(e) {faults.push(e.outcome)};
try {await state.window.pressKey('Enter')} catch(e) {faults.push(e.code)};
try {await state.window.raw('press_key',{key:'Enter'})} catch(e) {faults.push(e.code)};
try {await state.window.screenshot()} catch(e) {};
try {await state.window.raw('hotkey',{keys:['a']})} catch(e) {faults.push(e.code)};
const proof=await state.window.expect({role:'TextField',name:'Name',value:'unknown-outcome-fixture'}); return {faults,status:proof.status};`,
    },
  })
  assert.ok(!unknown.isError, JSON.stringify(unknown))
  assert.deepEqual(JSON.parse(firstText(unknown.content)), {
    faults: ["unknown", "observation-required", "observation-required", "observation-required"],
    status: "matched",
  })
  const shallow = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const panel=control.window({pid:42,window_id:9004});const before=await control.native('get_config');const view=await panel.observe({maxDepth:5});const after=await control.native('get_config');return {scope:view.data.scope,complete:view.coverage.complete,reads:after.captures-before.captures,images:after.images-before.images};` },
  })
  assert.ok(!shallow.isError, JSON.stringify(shallow))
  const shallowView = JSON.parse(firstText(shallow.content))
  assert.equal(shallowView.scope.maxDepth, 5)
  assert.equal(shallowView.complete, false, "An incomplete backend read stays incomplete")
  assert.equal(shallowView.reads, 1)
  assert.equal(shallowView.images, 0)
  const unavailable = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const failures=[];
for (const id of [9001,9002,9003]) {
 const window=control.window({pid:42,window_id:id});
 if(id===9003) await window.observe();
 try {await window.observe()} catch(e) {failures.push({code:e.code,outcome:e.outcome,message:e.message})}
 try {await window.pressKey('Enter')} catch(e) {failures.push({code:e.code,outcome:e.outcome})}
}
return failures;` },
  })
  assert.ok(!unavailable.isError, JSON.stringify(unavailable))
  const unavailableFailures = JSON.parse(firstText(unavailable.content))
  assert.deepEqual(unavailableFailures.map(({code, outcome}: {code: string; outcome: string}) => ({code,outcome})), [
    {code:"observation-unavailable",outcome:"rejected"},
    {code:"observation-required",outcome:"not-dispatched"},
    {code:"invalid-driver-response",outcome:"unknown"},
    {code:"observation-required",outcome:"not-dispatched"},
    {code:"observation-unavailable",outcome:"rejected"},
    {code:"observation-required",outcome:"not-dispatched"},
  ])
  assert.match(unavailableFailures[0].message, /parent window/)
  assert.doesNotMatch(unavailableFailures[2].message, /invalid_type|snapshot_id/)
  const unacknowledged = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const before=await control.native('get_config');let failure;
const view=await state.window.observe();
try {await state.window.setValue(view.get({role:'TextField',name:'Name'}).ref,'ax-unacknowledged-fixture')} catch(e) {failure={code:e.code,outcome:e.outcome,message:e.message}};
let blocked;try {await state.window.pressKey('Enter')} catch(e) {blocked=e.code};
const proof=await state.window.expect({role:'TextField',name:'Name',value:'ax-unacknowledged-fixture'});
return {failure,blocked,status:proof.status,writes:(await control.native('get_config')).writes-before.writes};` },
  })
  assert.ok(!unacknowledged.isError, JSON.stringify(unacknowledged))
  const recovered = JSON.parse(firstText(unacknowledged.content))
  assert.equal(recovered.failure.code,"native-driver-error")
  assert.equal(recovered.failure.outcome,"unknown")
  assert.match(recovered.failure.message,/Observe the window and any new dialog/)
  assert.equal(recovered.blocked,"observation-required")
  assert.equal(recovered.status,"matched")
  assert.equal(recovered.writes,1,"An unacknowledged action is not replayed")
  const busy = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const before=await control.native('get_config');const faults=[];
let view=await state.window.observe();
try {await state.window.setValue(view.get({role:'TextField',name:'Name'}).ref,'input-busy-fixture')} catch(e) {faults.push({code:e.code,outcome:e.outcome,message:e.message})};
view=await state.window.observe(); await state.window.setValue(view.get({role:'TextField',name:'Name'}).ref,'after-typed-refusal');
view=await state.window.observe(); const ref=view.get({role:'TextField',name:'Name'}).ref;
try {await state.window.raw('set_value',{element_token:ref,value:'input-busy-fixture'})} catch(e) {faults.push({code:e.code,outcome:e.outcome,message:e.message})};
await state.window.raw('hotkey',{keys:['a']});
view=await state.window.observe();
try {await state.window.raw('set_value',{element_token:view.get({role:'TextField',name:'Name'}).ref,value:'stale-cause-fixture'})} catch(e) {faults.push({code:e.code,outcome:e.outcome,message:e.message})};
return {faults,writes:(await control.native('get_config')).writes-before.writes};` },
  })
  assert.ok(!busy.isError, JSON.stringify(busy))
  const busyResult = JSON.parse(firstText(busy.content))
  assert.deepEqual(busyResult.faults.map(({code,outcome}:{code:string,outcome:string})=>[code,outcome]), [["native-input-busy","not-dispatched"],["native-input-busy","not-dispatched"],["native-stale-element-token","not-dispatched"]], JSON.stringify(busyResult))
  assert.match(busyResult.faults[0].message, /text input is already active.*nothing was dispatched/)
  assert.match(busyResult.faults[2].message, /^element_token is stale; call get_window_state again to refresh \(an earlier driver process issued it; the driver restarted since\)\. The driver refused/, "a stale refusal's reason reaches the session")
  assert.equal(busyResult.writes,1,"Refused calls wrote nothing; the next calls were not blocked")
  const rawUnknown = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
const page=await tab.observe(); const pageRef=page.get({role:'textbox',name:'Page proof'}).ref;
const view=await state.window.observe(); const ref=view.get({role:'TextField',name:'Name'}).ref;
const before=await control.native('get_config'); const faults=[];
try {await state.window.raw('missing-tool')} catch(e) {if(e.outcome!=='not-dispatched') throw e};
try {await state.window.raw('set_value',{element_token:ref,value:'unknown-outcome-fixture'})} catch(e) {faults.push(e.outcome)};
try {await state.window.raw('set_value',{element_token:ref,value:'must-not-run'})} catch(e) {faults.push(e.code)};
try {await state.window.pressKey('Enter')} catch(e) {faults.push(e.code)};
await control.window({pid:43,window_id:7}).raw('hotkey',{keys:['a']});
await tab.setValue(pageRef,'independent');
const after=await control.native('get_config');
const proof=await state.window.expect({role:'TextField',name:'Name',value:'unknown-outcome-fixture'});
await state.window.raw('hotkey',{keys:['a']});
return {faults,writes:after.writes-before.writes,proof:proof.status};`,
    },
  })
  assert.ok(!rawUnknown.isError, JSON.stringify(rawUnknown))
  assert.deepEqual(JSON.parse(firstText(rawUnknown.content)), {
    faults: ["unknown", "observation-required", "observation-required"],
    writes: 1,
    proof: "matched",
  })
  const rawPageFailure = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
const native=await state.window.observe(); const nativeRef=native.get({role:'TextField',name:'Name'}).ref;
const view=await tab.observe(); const ref=view.get({role:'textbox',name:'Page proof'}).ref;
await tab.children(); await tab.setValue(ref,'after-read');
try {await tab.navigate('https://fixture.invalid/lost-reply')} catch(e) {};
const faults=[];
try {await tab.navigate('https://fixture.invalid/must-not-run')} catch(e) {faults.push(e.code)};
try {await tab.pressKey('Enter')} catch(e) {faults.push(e.code)};
await state.window.setValue(nativeRef,'native-independent');
await tab.observe(); await tab.navigate('https://fixture.invalid/recovered');
return {faults};`,
    },
  })
  assert.ok(!rawPageFailure.isError, JSON.stringify(rawPageFailure))
  assert.deepEqual(JSON.parse(firstText(rawPageFailure.content)), {
    faults: ["observation-required", "observation-required"],
  })
  assert.deepEqual(unifiedNavigations, [
    "https://fixture.invalid/lost-reply", "https://fixture.invalid/recovered",
  ])
  const cancellation = new AbortController()
  const lateCall = unifiedClient.request({
    method: "exec",
    arguments: { source: `await control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}}).navigate('https://fixture.invalid/late-cancellation')` },
  }, { signal: cancellation.signal })
  const cancelledCall = assert.rejects(lateCall)
  await cancellationStarted.promise
  cancellation.abort()
  await cancelledCall
  const afterCancellation = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
let blocked; try {await tab.navigate('https://fixture.invalid/replayed')} catch(e) {blocked=e.code};
await tab.observe(); return {blocked};` },
  })
  assert.ok(!afterCancellation.isError, JSON.stringify(afterCancellation))
  assert.equal(JSON.parse(firstText(afterCancellation.content)).blocked, "observation-required")
  assert.equal(unifiedNavigations.filter((url) => url.endsWith("/late-cancellation")).length, 1)
  assert.ok(!unifiedNavigations.some((url) => url.endsWith("/replayed")))
  assert.equal(programCancellations, 1, "actual program cancellation reaches its supervisor")
  const yieldedReceipt = await unifiedClient.request({
    method: "exec",
    arguments: { source: "await new Promise(resolve=>setTimeout(resolve,12000)); return {completed:true}" },
  })
  const yieldedCell = z.object({ cell: z.number() }).parse(JSON.parse(firstText(yieldedReceipt.content))).cell
  const stopCollecting = new AbortController()
  const collecting = unifiedClient.request({
    method: "exec", arguments: { cell: yieldedCell },
  }, { signal: stopCollecting.signal })
  const stoppedCollecting = assert.rejects(collecting)
  await new Promise((resolve) => setTimeout(resolve, 20))
  stopCollecting.abort()
  await stoppedCollecting
  await new Promise((resolve) => setTimeout(resolve, 2200))
  const retainedReceipt = await unifiedClient.request({
    method: "exec", arguments: { cell: yieldedCell },
  })
  assert.ok(!retainedReceipt.isError, JSON.stringify(retainedReceipt))
  assert.deepEqual(JSON.parse(firstText(retainedReceipt.content)), { completed: true })
  assert.equal(programCancellations, 1, "abandoning receipt collection must not destroy the cloud job")
  holdPageObservation = true
  const overlappingRead = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
const reading=tab.observe().then(()=> 'unsafe-success',e=>e.code);
await tab.raw('cdp',{method:'Runtime.evaluate',params:{expression:'release-observation'},concurrent:true});
const read=await reading;
let blocked; try {await tab.navigate('https://fixture.invalid/stale-read')} catch(e) {blocked=e.code};
await tab.observe(); return {read,blocked};` },
  })
  assert.ok(!overlappingRead.isError, JSON.stringify(overlappingRead))
  assert.deepEqual(JSON.parse(firstText(overlappingRead.content)), {
    read: "observation-interrupted", blocked: "observation-required",
  })
  const concurrentDialog = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
const navigation=tab.navigate('https://fixture.invalid/dialog-wait');
const dialog=await tab.dialog({respond:'dismiss'});
await navigation; return dialog;` },
  })
  assert.ok(!concurrentDialog.isError, JSON.stringify(concurrentDialog))
  assert.equal(JSON.parse(firstText(concurrentDialog.content)).answered.respond, "dismiss")
  const pageRun = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const target={kind:'page',...${JSON.stringify(unifiedPageTarget)}};
const tab=control.tab(target);
const observed=await tab.observe();
const ref=observed.get({role:'textbox',name:'Page proof'}).ref;
const receipt=await tab.setValue(ref,'page value');
return {receipt,proof:await tab.expect({role:'textbox',name:'Page proof',value:'page value'}),observation:await tab.observe()};`,
    },
  })
  assert.ok(!pageRun.isError, JSON.stringify(pageRun))
  const pageResult = z
    .object({
      receipt: z.object({
        route: z.literal("page"),
        verification: z.literal("not-requested"),
      }),
      proof: z.object({ status: z.literal("matched") }),
      observation: z.object({ lines: z.array(z.string()) }),
    })
    .parse(JSON.parse(firstText(pageRun.content)))
  assert.ok(
    pageResult.observation.lines.some((line) => line.includes('="page value"'))
  )
  const pageHelpersRun = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const connection=await control.connectBrowser('fixture-browser');
if(connection.status!=='connected') throw new Error('Browser did not connect');
const tab=await control.openTab({browser:'fixture-browser'});
const observed=await tab.observe();
const selected=observed.select({roles:['textbox'],text:'proof'});
const protocol=await tab.cdp('Runtime.evaluate',{expression:'document.title'});
return {target:tab.target,lines:selected.lines,selection:{matched:selected.matched,context:selected.context},protocol};`,
    },
  })
  assert.ok(!pageHelpersRun.isError, JSON.stringify(pageHelpersRun))
  const pageHelpersResult = z
    .object({
      target: z.object({ kind: z.literal("page") }).loose(),
      lines: z.array(z.string()),
      selection: z.object({
        matched: z.literal(1),
        context: z.literal(2),
      }),
      protocol: z.object({
        result: z.object({ value: z.literal("Runtime.evaluate") }),
      }),
    })
    .parse(JSON.parse(firstText(pageHelpersRun.content)))
  assert.match(pageHelpersResult.lines.at(-1) ?? "", /textbox "Page proof"/)
  const visual = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `const tab=control.tab({kind:'page',...${JSON.stringify(unifiedPageTarget)}});
const shot=await tab.screenshot(); const at={x:2,y:2,view:shot.view};
const receipt=await tab.click(at); let stale; try {await tab.click(at)} catch(e) {stale={code:e.code,outcome:e.outcome}}; return {status:receipt.status,stale};`,
    },
  })
  assert.ok(!visual.isError, JSON.stringify(visual))
  assert.deepEqual(JSON.parse(firstText(visual.content)), {
    status: "dispatched",
    stale: { code: "stale-view", outcome: "not-dispatched" },
  })
  const addressedChord = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const w=control.window({pid:42,window_id:7});
const before=await control.native('get_config');
const view=await w.observe(); const ref=view.get({role:'TextField',name:'Name'}).ref;
const receipt=await w.pressKey('Left',{modifiers:['Shift'],ref});
const after=await control.native('get_config');
return {receipt,before,after};` },
  })
  assert.ok(!addressedChord.isError, JSON.stringify(addressedChord))
  const addressed = JSON.parse(firstText(addressedChord.content))
  assert.equal(addressed.receipt.status, "dispatched")
  assert.equal(addressed.after.keyboardCalls.length, addressed.before.keyboardCalls.length + 1)
  const delivered = addressed.after.keyboardCalls.at(-1)
  assert.equal(delivered.pid, 42)
  assert.equal(delivered.window_id, 7)
  assert.match(delivered.element_token, /^s[0-9a-f]+:3$/)
  assert.deepEqual(delivered.keys, ["Shift", "Left"])
  assert.equal(addressed.after.captures, addressed.before.captures + 1)
  assert.equal(addressed.after.images, addressed.before.images)
  const staleChord = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const w=control.window({pid:42,window_id:7});
const view=await w.observe(); const ref=view.get({role:'TextField',name:'Name'}).ref;
await w.observe(); const before=await control.native('get_config');
let error; try {await w.pressKey('Left',{modifiers:['Shift'],ref})} catch(e) {error={code:e.code,outcome:e.outcome}};
return {error,before,after:await control.native('get_config')};` },
  })
  assert.ok(!staleChord.isError, JSON.stringify(staleChord))
  const staleAddressed = JSON.parse(firstText(staleChord.content))
  assert.deepEqual(staleAddressed.error, {code:"stale-reference",outcome:"not-dispatched"})
  assert.deepEqual(staleAddressed.after.keyboardCalls, staleAddressed.before.keyboardCalls)
  const middleClick = await unifiedClient.request({
    method: "exec",
    arguments: { source: `const w=control.window({pid:42,window_id:7});
const view=await w.observe(); const ref=view.get({role:'Button',name:'Go'}).ref;
const before=await control.native('get_config');
const receipt=await w.click(ref,{button:'middle'});
return {receipt,before,after:await control.native('get_config')};` },
  })
  assert.ok(!middleClick.isError, JSON.stringify(middleClick))
  const middle = JSON.parse(firstText(middleClick.content))
  assert.equal(middle.receipt.status, "dispatched")
  assert.equal(middle.after.pointerCalls.length, middle.before.pointerCalls.length + 1)
  assert.equal(middle.after.pointerCalls.at(-1).button, "middle")
  assert.match(middle.after.pointerCalls.at(-1).element_token, /^s[0-9a-f]+:0$/)
  assert.equal(middle.after.images, middle.before.images)
  const backgroundRefusals = await unifiedClient.request({
    method: "exec",
    arguments: {
      source: `let hidden,chord;
try { await control.window({pid:42,window_id:8}).click({x:2,y:2,view:'missing'}) } catch(e) { hidden=e.message }
try { await control.window({pid:42,window_id:7}).pressKey('a',{modifiers:['Meta']}) } catch(e) { chord=e.message }
return {hidden,chord};`,
    },
  })
  assert.ok(!backgroundRefusals.isError, JSON.stringify(backgroundRefusals))
  const refusals = JSON.parse(firstText(backgroundRefusals.content))
  assert.match(refusals.hidden, /nothing was dispatched/i)
  assert.match(refusals.chord, /foreground-required/)
} finally {

  await unifiedServer.close()
}

// Older drivers must not silently reinterpret an addressed key or middle button.
for (const missing of ["button", "element_token"] as const) {
  const legacy = driverSource.replace(
    "const args=request.params.arguments;",
    "const args=request.params.arguments; if(request.params.name==='hotkey' || request.params.name==='click') throw new Error('Actuator must not run');"
  ).replace(
    "]}));\nconst cursorCalls",
    "].map(tool=>{if(tool.name==='click' || tool.name==='hotkey') delete tool.inputSchema.properties[" + JSON.stringify(missing) + "];return tool})}));\nconst cursorCalls"
  )
  const server = controlSessionProbe({command:process.execPath,args:["--input-type=module","--eval",legacy]}, "legacy-input-" + missing, undefined, {surface:"control"})
  try {
    const result = await server.request({method:"exec",arguments:{source:`const w=control.window({pid:42,window_id:7});
const view=await w.observe();const ref=view.get({role:'TextField',name:'Name'}).ref;
return ${missing === "button" ? "w.click(ref,{button:'middle'})" : "w.pressKey('Left',{modifiers:['Shift'],ref})"};`}})
    assert.equal(result.isError, true)
    assert.equal(result.structuredContent?.code, "unsupported-operation")
    assert.equal(result.structuredContent?.outcome, "not-dispatched")
  } finally { await server.close() }
}

// Unspecified native input can fail before the host has seen any windows.
let reconnectingDriver: ComputerDriverClient | undefined
let reconnects = 0
const unscopedServer = controlSessionProbe(
  { command: process.execPath, args: ["--input-type=module", "--eval", driverSource] },
  "unscoped-control", async (process) => {
    reconnects++
    reconnectingDriver = await connectMcpComputerDriver(process)
    return reconnectingDriver
  }, { surface: "control" }
)
const unscopedClient = unscopedServer
try {


  const reply = await unscopedClient.request({
    method: "exec",
    arguments: { source: `const faults=[];
try {await control.native('set_value',{element_token:'refuse',value:'unknown-outcome-fixture'})} catch(e) {faults.push(e.outcome)};
const window=control.window({pid:42,window_id:7});
try {await window.raw('hotkey',{keys:['a']})} catch(e) {faults.push(e.code)};
await window.observe(); await window.raw('hotkey',{keys:['a']});
try {await control.native('hotkey',{keys:['a']})} catch(e) {faults.push(e.code)};
try {await control.window({pid:43,window_id:7}).raw('hotkey',{keys:['a']})} catch(e) {faults.push(e.code)};
return {faults,writes:(await control.native('get_config')).writes};` },
  })
  assert.ok(!reply.isError, JSON.stringify(reply))
  assert.deepEqual(JSON.parse(firstText(reply.content)), {
    faults: ["unknown", "observation-required", "observation-required", "observation-required"],
    writes: 1,
  })
  assert.ok(reconnectingDriver)
  await reconnectingDriver.close()
  const reconnected = await unscopedClient.request({
    method: "exec",
    arguments: { source: `await control.native('get_config');
let blocked; try {await control.window({pid:43,window_id:7}).raw('hotkey',{keys:['a']})} catch(e) {blocked=e.code};
const window=control.window({pid:43,window_id:7}); await window.observe(); await window.raw('hotkey',{keys:['a']});
return {blocked};` },
  })
  assert.ok(!reconnected.isError, JSON.stringify(reconnected))
  assert.equal(JSON.parse(firstText(reconnected.content)).blocked, "observation-required")
  assert.equal(reconnects, 2)
} finally {

  await unscopedServer.close()
}

const guardDriverSource = `
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server=new Server({name:'guard-fixture',version:'1'},{capabilities:{tools:{}}});
const target={session:{type:'string'},pid:{type:'integer'},window_id:{type:'integer'},element_token:{type:'string'},max_elements:{type:'integer'}};
server.setRequestHandler(ListToolsRequestSchema,()=>({tools:[
  {name:'get_window_state',inputSchema:{type:'object',properties:target,required:['session','pid','window_id']}},
  {name:'click',inputSchema:{type:'object',properties:target,required:['session','element_token']}},
  {name:'list_windows',inputSchema:{type:'object',properties:{session:{type:'string'},pid:{type:'integer'}},required:['session','pid']}}
]}));
let opened=false; let failedPid; let lateReads=0;
server.setRequestHandler(CallToolRequestSchema,request=>{
  const args=request.params.arguments;
  if(request.params.name==='get_window_state'){
    const value={snapshot_id:'s00000001',pid:args.pid,window_id:args.window_id,elements:[{element_token:'s00000001:0',role:'AXButton',label:'Open later'}]};
    return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
  }
  if(request.params.name==='click'){
    if(args.pid===43) failedPid=43;
    setTimeout(()=>{opened=true},60);
    const value={route:'accessibility',effect:'unverifiable',...(args.pid===43||args.pid===44?{}:{focus_change:{previous_pid:10,current_pid:10,restoration_attempted:true,input_activity_observed:false}})};
    return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
  }
  if(args.pid===44 && ++lateReads>1) return {isError:true,content:[{type:'text',text:'late window enumeration failed'}]};
  if(args.pid===failedPid) return {isError:true,content:[{type:'text',text:'window enumeration failed after input'}]};
  const windows=[{window_id:7,title:'Main',is_on_screen:true},...(opened?[{window_id:9,title:'Late',is_on_screen:true}]:[])];
  const value={windows};
  return {content:[{type:'text',text:JSON.stringify(value)}],structuredContent:value};
});
await server.connect(new StdioServerTransport());`
const previousGuard = process.env.MAKO_CONTROL_ASYNC_GUARD
process.env.MAKO_CONTROL_ASYNC_GUARD = "1"
const guardServer = controlSessionProbe(
  {
    command: process.execPath,
    args: ["--input-type=module", "--eval", guardDriverSource],
  },
  "guard-control",
  undefined,
  { surface: "control" }
)
const guardClient = guardServer
try {


  const acted = await guardClient.request({
    method: "exec",
    arguments: {
      source: `const target={kind:'window',pid:42,window_id:7};
const window=control.window(target);
const observed=await window.observe();
const ref=observed.get({role:'Button',name:'Open later'}).ref;
const receipt=await window.activate(ref);
let blocked; try {await window.activate(ref)} catch(error) {blocked={code:error.code,outcome:error.outcome}}
const fresh=await window.observe(); await window.activate(fresh.get({role:'Button',name:'Open later'}).ref);
return {...receipt,blocked};`,
    },
  })
  const actedValue = z
    .object({
      focus_change: z.object({previous_pid:z.literal(10),current_pid:z.literal(10),restoration_attempted:z.literal(true),input_activity_observed:z.literal(false)}),
      blocked: z.object({code:z.literal("observation-required"),outcome:z.literal("not-dispatched")}),
      guard: z.object({
        status: z.literal("watching"),
        action_id: z.string(),
      }),
    })
    .parse(JSON.parse(firstText(acted.content)))
  await new Promise((resolve) => setTimeout(resolve, 250))
  const events = await guardClient.request({
    method: "exec",
    arguments: {
      source: "return control.window({pid:42,window_id:7}).events({after:0})",
    },
  })
  const eventValue = z
    .object({
      events: z.array(
        z.object({
          kind: z.string(),
          detail: z.object({
            action_id: z.string(),
            opened: z.array(z.number()).optional(),
          }),
        })
      ),
    })
    .parse(JSON.parse(firstText(events.content)))
  assert.ok(
    eventValue.events.some(
      (event) =>
        event.kind === "topology" &&
        event.detail.action_id === actedValue.guard.action_id &&
        event.detail.opened?.includes(9)
    ),
    "a late popup is emitted after the verified action returns"
  )
  const failedGuard = await guardClient.request({
    method: "exec",
    arguments: {
      source: `const window=control.window({pid:43,window_id:7});
const view=await window.observe(); const ref=view.get({role:'Button',name:'Open later'}).ref;
const receipt=await window.activate(ref);
let blocked; try {await window.activate(ref)} catch(e) {blocked=e.code};
return {status:receipt.status,guard:receipt.guard.status,blocked};`,
    },
  })
  assert.ok(!failedGuard.isError, JSON.stringify(failedGuard))
  assert.deepEqual(JSON.parse(firstText(failedGuard.content)), {
    status: "dispatched",
    guard: "unavailable",
    blocked: "observation-required",
  })

  const lateGuard = await guardClient.request({
    method: "exec",
    arguments: { source: `const window=control.window({pid:44,window_id:7});
const view=await window.observe(); const receipt=await window.activate(view.get({role:'Button',name:'Open later'}).ref);
let events; for(let i=0;i<100;i++) {events=await window.events(); if(events.events.some(e=>e.kind==='guard-unavailable')) break; await new Promise(r=>setTimeout(r,10))};
let blocked; try {await window.raw('click',{element_token:'s00000001:0'})} catch(e) {blocked=e.code};
return {guard:receipt.guard.status,events:events.events.map(e=>e.kind),blocked};` },
  })
  assert.ok(!lateGuard.isError, JSON.stringify(lateGuard))
  assert.deepEqual(JSON.parse(firstText(lateGuard.content)), {
    guard: "watching", events: ["guard-unavailable"], blocked: "observation-required",
  })

} finally {

  await guardServer.close()
  if (previousGuard === undefined) delete process.env.MAKO_CONTROL_ASYNC_GUARD
  else process.env.MAKO_CONTROL_ASYNC_GUARD = previousGuard
}

// act and fill end on evidence, never on a fixed grid: a change is seen
// within half its own delay, an action with no visible effect ends on quiet
// (and says so) a second after dispatch instead of 2.5 s, and an explicit
// wait or a postcondition is watched to its deadline exactly as before.
// Every case runs on a virtual clock that jumps to the next timer once
// nothing else is pending, so the bounds hold however loaded the machine is.
{
  const virtualClock = () => {
    let now = 1_000_000
    let order = 0
    let pumping = false
    const timers: { at: number; order: number; fire: () => void }[] = []
    const pump = () => {
      if (pumping) return
      pumping = true
      // setImmediate runs only after every pending promise has settled, so
      // the next timer fires only once the steps and the fake driver wait.
      setImmediate(() => {
        pumping = false
        timers.sort((left, right) => left.at - right.at || left.order - right.order)
        const next = timers.shift()
        if (!next) return
        now = Math.max(now, next.at)
        next.fire()
        if (timers.length) pump()
      })
    }
    const clock: StepClock = {
      now: () => now,
      after: (ms, fire) => {
        const timer = { at: now + Math.max(0, ms), order: order++, fire }
        timers.push(timer)
        pump()
        return () => {
          const index = timers.indexOf(timer)
          if (index >= 0) timers.splice(index, 1)
        }
      },
    }
    return clock
  }
  const settleWindow = (changeAt: number | null, answerMs = 5, normalize?: (value: string) => string) => {
    const clock = virtualClock()
    const pause = (ms: number) => new Promise<void>((resolve) => clock.after(ms, resolve))
    let snapshot = 0
    let dispatchedAt = 0
    let reads = 0
    let readsAfterAnswer = 0
    let answered = false
    let value = ""
    let written = ""
    const changed = () => changeAt !== null && dispatchedAt > 0 && clock.now() - dispatchedAt >= changeAt
    const dispatch = async () => {
      dispatchedAt = clock.now()
      answered = false
      await pause(answerMs)
      answered = true
      return { route: "accessibility" }
    }
    return {
      api: {
        get_window_state: async () => {
          reads += 1
          if (answered) readsAfterAnswer += 1
          await pause(5)
          const id = `s${(++snapshot).toString(16).padStart(8, "0")}`
          value = changed() ? (normalize ? normalize(written) : written) : value
          const elements: JsonValue[] = [
            { element_token: `${id}:0`, role: "AXButton", label: "Go" },
            ...(changed() ? [{ element_token: `${id}:1`, role: "AXStaticText", label: "Done", value: "Done" }] : []),
            { element_token: `${id}:2`, role: "AXTextField", label: "Name", value, value_exact: true },
          ]
          return { elements }
        },
        click: dispatch,
        set_value: async (args: Record<string, JsonValue> = {}) => {
          written = String(args.value)
          return dispatch()
        },
      },
      clock,
      reads: () => reads,
      readsAfterAnswer: () => readsAfterAnswer,
    }
  }
  const stepOn = async (
    window: ReturnType<typeof settleWindow>,
    run: (helpers: ReturnType<typeof computerHelpers>, lines: string[]) => Promise<{ verification?: { status: string; ended?: string; ms?: number } }>
  ) => {
    const helpers = computerHelpers(window.api, {}, window.clock)
    const lines = await helpers.view({ pid: 42, window_id: 7 })
    const started = window.clock.now()
    const receipt = await run(helpers, lines)
    return { ms: window.clock.now() - started, verification: receipt.verification }
  }
  const click = (options: Parameters<ReturnType<typeof computerHelpers>["act"]>[2] = {}) =>
    async (helpers: ReturnType<typeof computerHelpers>, lines: string[]) =>
      (await helpers.act("click", { element_token: helpers.token(lines[0]) }, options)).receipt
  const fillName = (wait?: number) =>
    async (helpers: ReturnType<typeof computerHelpers>, lines: string[]) =>
      (await helpers.fill(helpers.token(lines[lines.length - 1]), "Ada", wait === undefined ? {} : { wait })).receipt

  const noop = await stepOn(settleWindow(null), click())
  assert.deepEqual([noop.verification?.status, noop.verification?.ended], ["unchanged", "quiet"])
  assert.ok(noop.ms >= 1_000 && noop.ms < 1_400, `A no-op act ends on quiet a second after dispatch, not at 2.5 s: ${noop.ms} ms`)
  assert.ok((noop.verification?.ms ?? 0) >= 1_000)

  const delayed = await stepOn(settleWindow(300), click())
  assert.deepEqual([delayed.verification?.status, delayed.verification?.ended], ["changed", "seen"])
  assert.ok(delayed.ms >= 300 && delayed.ms < 300 + 150 + 60, `A change 300 ms after dispatch is seen within half its delay: ${delayed.ms} ms`)

  const slowAnswer = settleWindow(null, 1_300)
  const slow = await stepOn(slowAnswer, click())
  assert.equal(slow.verification?.ended, "quiet")
  assert.ok(slow.ms >= 1_300 && slow.ms < 1_400, `A slow driver answer wakes a read at once, and quiet needs that read: ${slow.ms} ms`)
  assert.ok(slowAnswer.readsAfterAnswer() >= 1, "Quiet is declared only from a read taken after the driver answered")

  const slowerThanWait = settleWindow(null, 3_000)
  const slowest = await stepOn(slowerThanWait, click())
  assert.deepEqual([slowest.verification?.status, slowest.verification?.ended], ["unchanged", "quiet"], "A driver slower than the default wait still ends on quiet, never on a wait the caller didn't give")
  assert.ok(slowest.ms >= 3_000 && slowest.ms < 3_100, `It ends at the first read after the driver answered: ${slowest.ms} ms`)
  assert.ok(slowerThanWait.readsAfterAnswer() >= 1, "That read came after the driver answered")

  const waited = await stepOn(settleWindow(null), click({ settle: 10, wait: 2_000 }))
  assert.deepEqual([waited.verification?.status, waited.verification?.ended], ["unchanged", "wait"])
  assert.ok(waited.ms >= 2_010 && waited.ms < 2_120, `An explicit wait is honoured to its end, not cut by quiet: ${waited.ms} ms`)

  const late = await stepOn(settleWindow(1_500), click({ wait: 2_500 }))
  assert.deepEqual([late.verification?.status, late.verification?.ended], ["changed", "seen"], "A transition slower than the quiet window is seen when the caller waits for it")

  const unmet = await stepOn(settleWindow(null), click({ postcondition: (lines) => lines.some((line) => /Done/.test(line)) }))
  assert.deepEqual([unmet.verification?.status, unmet.verification?.ended], ["unchanged", "wait"])
  assert.ok(unmet.ms >= 2_550 && unmet.ms < 2_700, `A postcondition is watched for the full default wait: ${unmet.ms} ms`)

  const met = await stepOn(settleWindow(200), click({ postcondition: (lines) => lines.some((line) => /Done/.test(line)) }))
  assert.deepEqual([met.verification?.status, met.verification?.ended], ["confirmed", "seen"])

  const filled = await stepOn(settleWindow(0), fillName())
  assert.deepEqual([filled.verification?.status, filled.verification?.ended], ["confirmed", "seen"])

  const filledLater = await stepOn(settleWindow(300), fillName())
  assert.deepEqual([filledLater.verification?.status, filledLater.verification?.ended], ["confirmed", "seen"])

  const ignored = await stepOn(settleWindow(null), fillName())
  assert.deepEqual([ignored.verification?.status, ignored.verification?.ended], ["unchanged", "quiet"])
  assert.ok(ignored.ms >= 1_000 && ignored.ms < 1_300, `A write the window never shows ends after a second unchanged, not 1.5 s: ${ignored.ms} ms`)

  const normalized = await stepOn(settleWindow(200, 5, () => "A d a"), fillName())
  assert.deepEqual([normalized.verification?.status, normalized.verification?.ended], ["unchanged", "quiet"])
  assert.ok(normalized.ms >= 1_200 && normalized.ms < 1_450, `Quiet counts from the window's last change: ${normalized.ms} ms`)

  const echoedLate = await stepOn(settleWindow(800), fillName())
  assert.deepEqual([echoedLate.verification?.status, echoedLate.verification?.ended], ["confirmed", "seen"], "A field that shows its text 800 ms after the write is still confirmed")

  const fillWaited = await stepOn(settleWindow(null), fillName(1_200))
  assert.deepEqual([fillWaited.verification?.status, fillWaited.verification?.ended], ["unchanged", "wait"])
  assert.ok(fillWaited.ms >= 1_200 && fillWaited.ms < 1_300, `fill honours an explicit wait exactly: ${fillWaited.ms} ms`)
}
// No native process may be started by discovery of the public contract or page execution.
const pageOnly = controlSessionProbe(
  { command: "/nonexistent/mako-driver", args: [] },
  "page-only",
  undefined,
  { surface: "control", browserCall: async () => [] }
)
const pageOnlyClient = pageOnly
try {


  for (const method of ["status", "help"]) {
    const result = await pageOnlyClient.request({ method, arguments: {} })
    assert.ok(!result.isError, JSON.stringify(result))
  }
  const result = await pageOnlyClient.request({
    method: "exec",
    arguments: { source: "return await control.browsers()" },
  })
  assert.ok(!result.isError, JSON.stringify(result))
  assert.deepEqual(JSON.parse(firstText(result.content)), {
    kind: "browsers",
    available: true,
    browsers: [],
  })
  // The internal engine must preserve a yielded program across a malformed resume.
  const yielded = await pageOnlyClient.request({
    method: "exec",
    arguments: {
      source:
        "state.resumeProof=(state.resumeProof??0)+1; await new Promise(resolve=>setTimeout(resolve,10050)); return state.resumeProof",
    },
  })
  const receipt = z
    .object({
      status: z.literal("running"),
      cell: z.number(),
      wait: z.string(),
    })
    .parse(JSON.parse(firstText(yielded.content)))
  assert.ok(receipt.wait.includes(JSON.stringify({ cell: receipt.cell })))
  const malformed = await pageOnlyClient.request({
    method: "exec",
    arguments: { cell: String(receipt.cell) },
  })
  assert.equal(malformed.structuredContent?.outcome, "not-dispatched")
  const collected = await pageOnlyClient.request({
    method: "exec",
    arguments: { cell: receipt.cell },
  })
  assert.equal(JSON.parse(firstText(collected.content)), 1)
  const count = await pageOnlyClient.request({
    method: "exec",
    arguments: { source: "return state.resumeProof" },
  })
  assert.equal(
    JSON.parse(firstText(count.content)),
    1,
    "resume never reruns source"
  )
} finally {

  await pageOnly.close()
}
// Discovery names the exact next call, or the user action, for every connection state.
const discovery = controlSessionProbe(
  { command: "/nonexistent/mako-driver", args: [] },
  "discovery-next",
  undefined,
  {
    surface: "control",
    browserCall: async (): Promise<JsonValue> => [
      { id: "aside", name: "Aside", kind: "chromium", connection: { status: "disconnected" } },
      { id: "chrome", name: "Google Chrome", kind: "chromium", connection: { status: "setup-required" } },
      { id: "live", name: "Aside", kind: "chromium", connection: { status: "connected", generation: "g" } },
      { id: "mako", name: "Mako (this app)", kind: "desk", connection: { status: "connected", generation: "d" } },
      { id: "direct", name: "Chrome", kind: "chromium", connection: { status: "awaiting-approval", startedAt: 1 } },
      { id: "starting", name: "Edge", kind: "chromium", connection: { status: "connecting" } },
      { id: "gone", name: "Brave", kind: "chromium", connection: { status: "unavailable", reason: "This preferred profile is not available." } },
    ],
  }
)
try {
  const listed = await discovery.request({ method: "exec", arguments: { source: "return await control.browsers()" } })
  assert.ok(!listed.isError, JSON.stringify(listed))
  const rows = z.object({ browsers: z.array(z.object({ id: z.string(), next: z.string() }).loose()) }).parse(JSON.parse(firstText(listed.content))).browsers
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.id, row.next])), {
    aside: 'await control.connectBrowser("aside")',
    chrome: "The user must add the Mako Browser extension to Google Chrome; connecting refuses until then",
    live: 'await control.openTab({browser:"live",url:"https://example.com"}), or await control.tabs("live") then control.claimTab({browser:"live",tab}) for an open tab',
    mako: 'await control.openTab({browser:"mako"})',
    direct: `The user must allow Mako in Chrome's prompt; await control.connectBrowser("direct") finishes once they do`,
    starting: 'await control.connectBrowser("starting") waits for the connection already starting',
    gone: "This preferred profile is not available. Connecting refuses until then",
  }, "Every discovered browser names its next step")
} finally {
  await discovery.close()
}
console.log(
  "Control engine: driver regression and unified programs, host-routed closed operations with receipts, results as data, target-bound refs, compact observations, background policy, browser lending, artifact receipts, previews and clean driver schemas verified"
)
