/** Page verbs an agent reaches for, driven through the js MCP tool against a
 * real headless Chromium: waits, name patterns, page scripts, inspection,
 * hover, HTML5 and pointer drags, scrolling, refs across screenshots and
 * compact discovery. Run: tsx scripts/test-control-page-verbs.ts */
import { HEADLESS_CHROME_ARGS } from "./lib/headless-chrome.ts"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { z } from "zod"
import { createControlRuntime } from "@mako/control-runtime"
import { createControlMcpServer } from "@mako/control-runtime/mcp"
import {
  readControlSession,
  invokeControlSession,
  serveControlSession,
} from "@mako/control-runtime/session"

const executable =
  process.env.CHROMIUM_EXECUTABLE ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/chromium")
if (!existsSync(executable)) {
  console.log(
    `Page verbs skipped: no Chromium at ${executable}; set CHROMIUM_EXECUTABLE`
  )
  process.exit(0)
}

const html = `<title>Live</title>
<button>Inbox <span>3</span></button>
<div role=button aria-label="Hover zone" onmouseenter="document.getElementById('menu').hidden=false" style="padding:10px;width:120px">Hover me</div>
<div id=menu hidden role=menu aria-label="Actions"><button>Rename</button></div>
<ul><li id=h5 draggable=true aria-label="Card A">Card A</li></ul>
<div id=drop role=region aria-label="Done column" style="width:200px;height:80px;border:1px solid">Drop</div>
<div id=p role=button aria-label="Pointer card" style="position:absolute;left:300px;top:20px;width:80px;height:40px;background:#ccc;touch-action:none">P</div>
<div id=ptarget role=region aria-label="Pointer target" style="position:absolute;left:300px;top:200px;width:120px;height:80px;border:1px solid">T</div>
<a href="/docs" style="color: rgb(255, 0, 0)">Docs</a>
<div style="height:3000px"></div>
<button>Far away</button>
<script>
const drop=document.getElementById('drop');drop.addEventListener('dragover',e=>e.preventDefault());drop.addEventListener('drop',e=>{e.preventDefault();document.title='dropped:'+e.dataTransfer.getData('text/plain')});
document.getElementById('h5').addEventListener('dragstart',e=>e.dataTransfer.setData('text/plain','A'));
let dragging=false;const p=document.getElementById('p');
p.addEventListener('pointerdown',e=>{dragging=true;p.setPointerCapture(e.pointerId)});
p.addEventListener('pointermove',e=>{if(dragging){p.style.left=(e.clientX-40)+'px';p.style.top=(e.clientY-20)+'px'}});
p.addEventListener('pointerup',e=>{dragging=false;const t=document.getElementById('ptarget').getBoundingClientRect();window.pointerDropped=e.clientX>=t.left&&e.clientX<=t.right&&e.clientY>=t.top&&e.clientY<=t.bottom});
setTimeout(()=>{const d=document.createElement('p');d.textContent='Loaded later';document.body.prepend(d)},800);
</script>`
// A data URL longer than the observation's URL limit: shortening the tab URL
// must not mark element text incomplete.
const url = `data:text/html,${encodeURIComponent(html)}`
assert.ok(url.length > 2048)

const root = await mkdtemp(join(tmpdir(), "mako-page-verbs-"))
const chromium = spawn(
  executable,
  [
    ...HEADLESS_CHROME_ARGS,
    "--remote-debugging-port=0",
    `--user-data-dir=${join(root, "profile")}`,
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] }
)
const endpoint = await new Promise<string>((resolve, reject) => {
  let stderr = ""
  const timeout = setTimeout(
    () => reject(new Error("Chromium startup timed out")),
    15_000
  )
  chromium.once("error", reject)
  chromium.once("exit", () =>
    reject(new Error("Chromium exited before its endpoint"))
  )
  chromium.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-16_384)
    const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/)
    if (match) {
      clearTimeout(timeout)
      resolve(match[1]!)
    }
  })
})
const runtime = createControlRuntime({
  artifacts: join(root, "artifacts"),
  browsers: [
    { id: "live", name: "Live Chromium", endpoint: async () => endpoint },
  ],
})
const owner = await serveControlSession(runtime)
const descriptor = await readControlSession(owner.file)
const server = createControlMcpServer((operation, signal) =>
  invokeControlSession(
    descriptor,
    operation,
    signal ?? new AbortController().signal
  )
)
const client = new Client({ name: "page-verbs", version: "1" })
const [agentTransport, serverTransport] = InMemoryTransport.createLinkedPair()
await server.connect(serverTransport)
await client.connect(agentTransport)
const cdpReply = z.object({ id: z.number(), result: z.json().optional(), error: z.object({ message: z.string() }).optional() })
const cdpTargets = z.object({ targetInfos: z.array(z.object({ targetId: z.string(), type: z.string(), title: z.string() })) })
const cdpAttached = z.object({ sessionId: z.string() })
/** A CDP command's parameters, as this test sends them. */
type CdpParams = Record<string, string | number | boolean>
/** Runs one script in the page titled `title` over the browser's own CDP socket, beside the session, which takes a
 * tab's calls one at a time and would hold this behind a wait on the same tab. */
async function pageScript(title: string, expression: string) {
  const socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  const pending = new Map<number, (message: z.infer<typeof cdpReply>) => void>()
  socket.onmessage = (event) => {
    const parsed = cdpReply.safeParse(JSON.parse(String(event.data)))
    if (parsed.success) pending.get(parsed.data.id)?.(parsed.data)
  }
  let next = 0
  const send = (method: string, params: CdpParams, sessionId?: string) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++next
      pending.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)))
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
    })
  try {
    const { targetInfos } = cdpTargets.parse(await send("Target.getTargets", {}))
    const target = targetInfos.find((info) => info.type === "page" && info.title === title)
    assert.ok(target, `a page titled ${title}`)
    const { sessionId } = cdpAttached.parse(await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }))
    await send("Runtime.evaluate", { expression }, sessionId)
  } finally {
    socket.close()
  }
}
const toolResult = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
})
const js = async (code: string) => {
  const result = toolResult.parse(
    await client.callTool({
      name: "js",
      arguments: { code, timeout_ms: 30_000 },
    })
  )
  const texts = result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
  return {
    error: result.isError === true,
    texts,
    text: texts.join("\n"),
    value: () => JSON.parse(texts.at(-1)!),
  }
}
try {
  assert.match(
    (await js("await control.browsers()")).text,
    /Mako browser and computer use/
  )
  const open = await js(
    `await control.connectBrowser("live"); const tab = await control.openTab({browser:"live", url:${JSON.stringify(url)}}); await tab.observe({interactive:true})`
  )
  assert.equal(open.error, false, open.text)
  assert.doesNotMatch(
    open.text,
    /Mako browser and computer use|Observation has nodes/,
    "action results carry no guides"
  )

  const waited = await js(
    `await tab.waitFor({text:"Loaded later"},{timeoutMs:10000})`
  )
  assert.equal(waited.error, false, waited.text)
  // A hidden tab runs its timers about once a second, so a wait that polled with the page's own timers would be a
  // second late. This Chromium runs with that throttling off, so a tab whose timers never fire stands in for it: text
  // put there mid-wait, from outside the session, is seen by a wait that answers on the page's mutations, which need
  // no timer. It judges no wall time; a 400 ms bound on a hidden tab here measured a busy runner's round trips once
  // the throttling was off.
  const still = await js(
    `const still = await control.openTab({browser:"live", url:"data:text/html,<title>Still</title>"}); await still.cdp("Emulation.setVirtualTimePolicy", {policy:"pause"}); await still.evaluate("setTimeout(()=>{window.timerRan=true},0)")`
  )
  assert.equal(still.error, false, still.text)
  const appended = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    await pageScript("Still", "document.body.append('Appeared late')")
  })()
  const stillWaited = await js(`await still.waitFor({text:"Appeared late"},{timeoutMs:20000})`)
  await appended
  assert.equal(stillWaited.error, false, `a wait sees new text on a tab whose own timers don't run: ${stillWaited.text}`)
  const stillAfter = await js(`await still.evaluate("window.timerRan === true")`)
  assert.equal(stillAfter.value(), false, "the stand-in tab's timers stayed still through the wait")
  // Let Chrome advance straight to the negative check's timer. With a wall clock the reply races the
  // session deadline on a busy Mac, testing an unanswered page instead of an answered, unmet condition.
  const missed = await js(
    `await still.cdp("Emulation.setVirtualTimePolicy", {policy:"advance"}); await still.waitFor({text:"Never shown"},{timeoutMs:300})`
  )
  assert.equal(missed.error, true)
  assert.match(missed.text, /^Error assertion-failed \(nothing dispatched\): Not established within 300 ms/)
  const resumed = await js(`const ran = await still.evaluate("window.timerRan === true"); await still.close(); ran`)
  assert.equal(resumed.value(), true, "Chrome ran the page's timers after virtual time resumed")
  const badSelector = await js(`await tab.waitFor({selector:"[[bad"},{timeoutMs:500})`)
  assert.match(badSelector.text, /^Error invalid-request \(nothing dispatched\): selector "\[\[bad" is not valid CSS: /, badSelector.text)
  const titled = await js(`await tab.expect({title:"Live"})`)
  assert.equal(titled.error, false, titled.text)
  assert.match(titled.text, /^satisfied \{"title":"Live"\} after \d+ ms$/, "expect takes a page condition")
  const located = await js(`await tab.expect({url:"data:text/html"}, {timeoutMs:2000})`)
  assert.equal(located.error, false, located.text)

  const paged = await js(`await tab.observe({max:2})`)
  assert.equal(paged.error, false, paged.text)
  assert.match(paged.text, /^page "Live" data:text\/html,\S{100,160}… \(\d{4,} chars in \.page\.url\) · /, paged.text)
  assert.ok(paged.text.split("\n")[0]!.length < 300, "a long page URL is not repeated whole on every read")
  assert.match(paged.text, /rows 1–2 of \d+; observe\(\{offset:2\}\) reads on/, paged.text)
  const next = await js(`await tab.observe({max:2, offset:2})`)
  assert.equal(next.error, false, next.text)
  assert.match(next.text, /rows 3–4 of \d+/, next.text)

  const live = await js(
    `await tab.locator({role:"button",name:{prefix:"inbox"}}).click(); (await tab.observe({match:{role:"button",name:/^Inbox \\d+$/}})).nodes.map((node) => node.name)`
  )
  assert.equal(live.error, false, live.text)
  assert.deepEqual(live.value(), ["Inbox 3"])
  const receipt = await js(`await tab.locator({role:"button",name:{prefix:"Inbox"}}).click()`)
  assert.match(receipt.text, /^dispatched click e\d+ · page · \w+/, "a receipt names the call that made it")
  const unnamed = await js(`await tab.observe({within:[{role:"list"}]})`)
  assert.equal(unnamed.error, false, unnamed.text)
  assert.match(unnamed.text, /^scope list$/m, unnamed.text)
  assert.match(unnamed.text, /listitem "Card A"/, "an unnamed container that is the only one of its role scopes a read")
  const ambiguous = await js(`await tab.observe({within:[{role:"button"}]})`)
  assert.equal(ambiguous.error, true)
  assert.match(ambiguous.text, /Scope requires one button; found \d+\. Add its name or an outer within scope/, ambiguous.text)

  assert.equal(
    (await js(`await tab.evaluate((a, b) => a + b, 2, 3)`)).value(),
    5
  )
  const thrown = await js(`await tab.evaluate("null.x")`)
  assert.equal(thrown.error, true)
  assert.match(
    thrown.text,
    /^Error [a-z-]+ \([a-z ]+\): Page script threw TypeError: Cannot read properties of null .* at line 1, column \d+/
  )

  const inspected = await js(
    `await tab.locator({role:"link",name:"Docs"}).inspect({attributes:["href"],styles:["color"]})`
  )
  assert.equal(inspected.error, false, inspected.text)
  assert.match(
    inspected.text,
    /^a "Docs" · \d+×\d+ at \d+,\d+ · visible\nstyles color: rgb\(255, 0, 0\)\nattributes href="\/docs"$/,
    "an inspection prints the element, then the styles and attributes asked for"
  )
  const facts = await js(
    `const facts = await tab.locator({role:"link",name:"Docs"}).inspect({styles:["color"]}); [facts.tag, facts.attributes.href, facts.styles.color, facts.visible]`
  )
  assert.deepEqual(facts.value(), ["a", "/docs", "rgb(255, 0, 0)", true], "the value keeps every field")
  const styled = await js(`await tab.locator({role:"link",name:"Docs"}).inspect({styles:["color"]})`)
  assert.doesNotMatch(styled.text, /attributes/, "unrequested attributes stay in the value when styles were asked for")

  const hovered = await js(
    `await tab.locator({role:"button",name:"Hover zone"}).hover(); await tab.expect({role:"menu",name:"Actions"},{timeoutMs:2000})`
  )
  assert.equal(hovered.error, false, hovered.text)

  const html5 = await js(
    `const html5 = await tab.locator({role:"listitem",name:"Card A"}).dragTo(tab.locator({role:"region",name:"Done column"})); [html5.status, html5.result.mode, await tab.evaluate("document.title")]`
  )
  assert.equal(html5.error, false, html5.text)
  assert.deepEqual(html5.value(), ["dispatched", "html5", "dropped:A"])
  const pointer = await js(
    `const pointer = await tab.locator({role:"button",name:"Pointer card"}).dragTo(tab.locator({role:"region",name:"Pointer target"})); [pointer.status, pointer.result.mode, await tab.evaluate("window.pointerDropped")]`
  )
  assert.equal(pointer.error, false, pointer.text)
  assert.deepEqual(pointer.value(), ["dispatched", "pointer", true])

  const scrolled = await js(
    `(await tab.locator({role:"button",name:"Far away"}).scrollIntoView()).result.scrollY`
  )
  assert.equal(scrolled.error, false, scrolled.text)
  assert.ok(scrolled.value() > 1000)

  // A wheel settles on the page's scrollend, or at once when nothing under the pointer can move that way. Neither
  // needs the page's timers: on a page whose setTimeout never fires, a 16 ms poll or the 250 ms cap would never
  // answer, so a scroll that returns there settled by the event, and its position is where the page came to rest.
  const scroller = await js(
    `const scroller = await control.openTab({browser:"live", url:"data:text/html,<title>Scroller</title><div style='height:5000px'>Tall</div>"}); await scroller.evaluate("window.setTimeout = () => 0"); await scroller.scroll({deltaY:600}); const moved = await scroller.evaluate("window.scrollY"); const rest = await scroller.evaluate("new Promise((done) => { let frames = 10; const next = () => --frames ? requestAnimationFrame(next) : done(window.scrollY); requestAnimationFrame(next) })"); await scroller.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)"); const bottom = await scroller.evaluate("window.scrollY"); await scroller.scroll({deltaY:600}); const edge = await scroller.evaluate("window.scrollY"); await scroller.close(); [moved, rest, edge, bottom]`
  )
  assert.equal(scroller.error, false, scroller.text)
  const [movedY, restY, edgeY, bottomY] = scroller.value()
  assert.ok(movedY > 0, `the wheel scrolled: ${scroller.text}`)
  assert.equal(movedY, restY, "a scroll returns once the page has come to rest")
  assert.ok(bottomY > movedY)
  assert.equal(edgeY, bottomY, "a wheel at the page's edge answers without waiting for a move")

  const kept = await js(
    `const view = await tab.observe({interactive:true}); await tab.screenshot(); await tab.click(view.get({role:"button",name:"Far away"}).ref); true`
  )
  assert.equal(kept.error, false, `a page screenshot keeps refs: ${kept.text}`)
  const blind = await js(`await tab.click({x:5,y:5,view:"viewport"})`)
  assert.equal(blind.error, true)
  assert.match(blind.text, /^Error missing-view /)

  const listed = (await js(`(await control.tabs("live")).pages.map((page) => Object.keys(page).sort().join())`)).value()
  assert.ok(listed.length >= 1)
  for (const keys of listed) assert.equal(keys, "claimed,tab,title,url")
  const printedTabs = (await js(`await control.tabs("live")`)).text
  assert.match(printedTabs, /^tabs in live: /)
  assert.match(printedTabs, /^[0-9A-F]{32} "dropped:A" data:text\/html,\S+ claimed$/m, "a tab prints as one line, its ID first")

  const saved = await js(
    `artifacts.save("buttons", await tab.evaluate(() => [...document.querySelectorAll("button")].map((button) => button.innerText)))`
  )
  assert.equal(saved.error, false, saved.text)
  assert.match(saved.value().path, /buttons/)

  const covers = `<title>Covers</title>
<div style="position:relative;width:200px"><button onclick="window.badged=1" style="width:160px;height:40px">Badged</button><span style="position:absolute;left:70px;top:10px;width:20px;height:20px;background:red"></span></div>
<div style="position:relative;width:200px"><button onclick="window.covered=1" style="width:160px;height:40px">Covered</button><div class="shade dim" style="position:absolute;inset:0;background:rgba(0,0,0,.2)"></div></div>
<div style="position:relative;width:200px"><button onclick="window.later=1" style="width:160px;height:40px">Later</button><div id=fade style="position:absolute;inset:0"></div></div>`
  const pointed = await js(`const covers = await control.openTab({browser:"live", url:${JSON.stringify(`data:text/html,${encodeURIComponent(covers)}`)}});
await covers.locator({role:"button",name:"Badged"}).click();
await covers.evaluate("setTimeout(() => document.getElementById('fade').remove(), 200)");
await covers.locator({role:"button",name:"Later"}).click();
const covered = await covers.locator({role:"button",name:"Covered"}).click().catch((error) => [error.code, error.message]);
[await covers.evaluate("[window.badged, window.later, window.covered ?? null]"), covered]`)
  assert.equal(pointed.error, false, pointed.text)
  const [clicked, refused] = pointed.value()
  assert.deepEqual(clicked, [1, 1, null], "a badge over the centre and an overlay that fades away no longer stop a click; a cover does")
  assert.equal(refused[0], "target-covered")
  assert.match(refused[1], /covered at every visible point by <div\.shade\.dim>\. Nothing was clicked/, "the refusal names what covers it")

  // Several inputs in one call: each is sent once and checked against the change it expects before the next.
  const form = `<title>Form</title><label>Name <input id=name></label>
<button onclick="document.getElementById('out').textContent='Saved '+document.getElementById('name').value">Save</button>
<button onclick="window.nexted=(window.nexted??0)+1">Next</button><button onclick="window.after=1">After</button>
<button onclick="window.deleted=1">Delete account</button><p id=out></p>`
  const stepped = await js(`const form = await control.openTab({browser:"live", url:${JSON.stringify(`data:text/html,${encodeURIComponent(form)}`)}});
await form.steps([
  {do:"setValue", at:{role:"textbox",name:"Name"}, text:"Ada", expect:{role:"textbox",name:"Name",value:"Ada"}},
  {do:"click", at:{role:"button",name:"Save"}, expect:{text:"Saved Ada"}},
])`)
  assert.equal(stepped.error, false, stepped.text)
  assert.match(stepped.text, /^1\. setValue textbox "Name" · matched e\d+ textbox "Name"[^\n]*\n2\. click button "Save" · satisfied \{"text":"Saved Ada"\} after \d+ ms$/)
  // As for the missed wait, the form must answer that the expected text never appeared.
  const advance = await js(`await form.cdp("Emulation.setVirtualTimePolicy", {policy:"advance"})`)
  assert.equal(advance.error, false, advance.text)
  const unmet = await js(`await form.steps([
  {do:"click", at:{role:"button",name:"Next"}, expect:{text:"Step two"}, timeoutMs:300},
  {do:"click", at:{role:"button",name:"After"}},
])`)
  assert.equal(unmet.error, true)
  // Keep the warning separate so it survives even if the page description gets clipped.
  assert.equal(unmet.texts.length, 2)
  const [warning, detail] = unmet.texts
  assert.equal(warning, "Cell failed. The call was rejected. The failing step was sent. Cell effects: 1 completed, 0 unknown. Do not rerun the cell. Check the exact target before acting again.\n")
  assert.match(detail!, /^Error step-unmet \(rejected\): Step 1 of 2 \(click button "Next"\) was sent, but the change it expected, \{"text":"Step two"\}, didn't appear within 300 ms\. The target shows instead:\npage "Form"/)
  assert.match(detail!, /\nStep 1 was sent; step 2 wasn't\.\nBefore failing, this cell ran: click e\d+\. Observe before acting again; do not rerun the cell\.$/)
  const destructive = await js(`await form.steps([{do:"click", at:{role:"button",name:"Delete account"}}])`)
  assert.match(destructive.text, /^Error destructive-step \(nothing dispatched\): Step 1 \(click button "Delete account"\) can delete/)
  assert.deepEqual((await js(`await form.evaluate("[window.nexted ?? null, window.after ?? null, window.deleted ?? null]")`)).value(), [1, null, null], "Next once, nothing after it, nothing deleted")
  console.log(
    "Page verbs: waitFor, name patterns, evaluate, inspect, hover, HTML5 and pointer drag, scrollIntoView, click points past badges and fading overlays, refs across screenshots, view tokens, batched steps with expected changes, compact tabs and artifacts passed against real Chromium"
  )
} finally {
  await client.close()
  await server.close()
  await owner.close()
  await runtime.close()
  const exited = new Promise((resolve) => chromium.once("exit", resolve))
  chromium.kill()
  await exited
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
