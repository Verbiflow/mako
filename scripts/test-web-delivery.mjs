import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { preview } from 'vite'
import { webHostProxy } from '../electron/web-dev-proxy.mjs'
import { PREVIEW_MEDIA_TYPE, encodePreviewMedia } from '@mako/control-runtime/contracts'
import { invokeRuntime } from '@mako/host/transport/connection'
import { testScratch } from "./lib/test-scratch.mjs"

const root = testScratch('mako-browser-delivery-')
const socket = join(root, 'host.sock')
const requests = new Map()
const streams = new Set()
let dispatches = 0
let promptCalls = 0
let lostReply = false
let invalidReads = 0
/** What each event stream said it is: a browser desk holds drafts, so it says it's a window through the proxy. */
const declared = []
/** A quit's request the fixture host is waiting on: it says it again on every stream that opens, as the host does. */
let standing
const writeEvent = (stream, payload) => stream.write(JSON.stringify({ channel: 'event', payload }) + '\n')
const host = createServer(async (request, response) => {
  if (request.url === '/events') {
    declared.push(request.headers['x-mako-window-stream'])
    response.writeHead(200, { 'content-type': 'application/x-ndjson' })
    // In one write, as the host's own replay comes straight after `ready`: the page reads both before it has listeners.
    response.write(JSON.stringify({ channel: 'ready' }) + '\n' + (standing ? JSON.stringify({ channel: 'event', payload: standing }) + '\n' : ''))
    streams.add(response)
    response.on('close', () => streams.delete(response))
    return
  }
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const { channel, args } = JSON.parse(Buffer.concat(chunks).toString())
  const values = args.map(arg => arg.kind === 'absent' ? undefined : arg.value)
  if (channel === 'mako:control-preview') {
    assert.equal(request.headers.accept, PREVIEW_MEDIA_TYPE)
    const packet = encodePreviewMedia({ activity: { conversationId: values[0], kind: 'browser', operation: 'observe', target: 'fixture', status: 'running', updatedAt: 3 },
      frame: { id: 'one', capturedAt: 1, publishedAt: 2, image: { mimeType: 'image/jpeg', bytes: new Uint8Array([0, 127, 255]) } } })
    response.writeHead(200, { 'content-type': PREVIEW_MEDIA_TYPE })
    response.write(packet.header); response.end(packet.bytes); return
  }
  if (channel === 'mako:live-snapshot' && values[0] === 'invalid-read') {
    invalidReads++
    response.writeHead(200, { 'content-type': 'application/json' }).end('{invalid')
    return
  }
  let value
  // The page drives the fixture host's quit through prompts it never counts as sends.
  if (channel === 'mako:live-prompt' && values[2]?.startsWith('fixture: ')) {
    const [, id, text] = values
    if (text === 'fixture: ask to quit') standing = { type: 'app-shutdown', requestId: 'fixture-request', action: 'quit' }
    if (text === 'fixture: quit settled') standing = undefined
    // The host goes without settling it: its streams end, and the one the page opens next carries no request.
    if (text === 'fixture: host gone') {
      standing = undefined
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, value: { id, text, attachments: [], status: 'queued' } }))
      for (const stream of streams) stream.destroy()
      return
    }
    const said = text === 'fixture: ask to quit' ? standing
      : text === 'fixture: quit settled' ? { type: 'application-lifecycle', lifecycle: { revision: 'fixture', work: [], operation: { kind: 'error', action: 'quit', message: 'fixture' } } }
      : { type: 'notice', level: 'info', message: text }
    for (const stream of streams) writeEvent(stream, said)
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, value: { id, text, attachments: [], status: 'queued' } }))
    return
  }
  if (channel === 'mako:live-prompt') {
    promptCalls++
    const [, id, text] = values
    if (!requests.has(id)) {
      dispatches++
      requests.set(id, { id, text, attachments: [], status: 'queued' })
      for (const stream of streams) stream.write(JSON.stringify({ channel: 'event', payload: { type: 'notice', level: 'info', message: text } }) + '\n')
    }
    if (!lostReply) { lostReply = true; response.destroy(); return }
    value = requests.get(id)
  } else if (channel === 'mako:live-snapshot') value = { requests: [...requests.values()] }
  else throw new Error('Unexpected fixture method ' + channel)
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, value }))
})
await new Promise(resolve => host.listen(socket, resolve))
// Keep the stream active after losing a reply. It must not trigger a second prompt.
const heartbeat = setInterval(() => { for (const stream of streams) stream.write('\n') }, 200)
await mkdir(join(root, 'dist'))
await build({ entryPoints: ['src/dev/web-bridge.ts'], outfile: join(root, 'dist/bridge.js'), bundle: true, format: 'esm', platform: 'browser', define: { 'import.meta.env': '{}' } })
await build({ entryPoints: ['src/state/message-outbox.ts'], outfile: join(root, 'dist/outbox.js'), bundle: true, format: 'esm', platform: 'browser', tsconfig: 'tsconfig.app.json' })
await writeFile(join(root, 'dist/index.html'), `<title>Mako delivery fixture</title><script type="module">
import {installWebBridge} from './bridge.js';
import * as outbox from './outbox.js';
await installWebBridge(); window.outbox=outbox; window.events=[]; window.mako.onEvent(e=>events.push(e));
outbox.watchPendingMessages(async()=>{
 for(const command of outbox.pendingMessages()) {
  if(command.kind!=='prompt') continue;
  await window.mako.livePrompt(command.conversationId,command.requestId,command.text,command.attachments,command.tuning);
  outbox.settleMessage(command.requestId);
 }
});
window.ready=true;</script>`)
const gateway = await preview({ configFile: false, root, plugins: [webHostProxy(socket)], preview: { host: '127.0.0.1', port: 0 } })
const origin = gateway.resolvedUrls.local[0]
const electronScript = join(root, 'browser.cjs')
await writeFile(electronScript, `
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
app.setPath('userData',${JSON.stringify(join(root, 'browser-data'))});
app.whenReady().then(async()=>{
 const windows=[];
 const wait=async(fn)=>{const end=Date.now()+10000;while(!await fn()){assert.ok(Date.now()<end,'browser condition timed out');await new Promise(r=>setTimeout(r,30));}};
 try {
  for(let i=0;i<2;i++) { const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});windows.push(win);await win.loadURL(${JSON.stringify(origin)});await wait(()=>win.webContents.executeJavaScript('Boolean(window.ready)')); }
  const [a,b]=windows.map(w=>w.webContents);
  for (const page of [a,b]) {
    const media = await page.executeJavaScript('window.mako.controlPreview("fixture",true,"viewer").then(p=>({bytes:Array.from(p.frame.image.bytes),capturedAt:p.frame.capturedAt,publishedAt:p.frame.publishedAt}))');
    assert.deepEqual(media,{bytes:[0,127,255],capturedAt:1,publishedAt:2});
  }
  console.log('PASS: two real web clients receive exact binary preview bytes and source/publication clocks through the same-origin gateway');
  assert.equal(await a.executeJavaScript('window.mako.quitClient().then(()=>"kept",e=>e.message)'),'kept');
  console.log('PASS: a web client answers quit itself; the host never hides its desktop windows for a tab');
  const readFailure=await a.executeJavaScript('window.mako.liveSnapshot("invalid-read").then(()=>null,e=>({name:e.name,message:e.message}))');
  assert.match(readFailure.message,/could not read the host response/);
  assert.ok(!/restarting|not confirmed/.test(readFailure.message));
  const uncertain = await a.executeJavaScript('window.mako.livePrompt("conversation", "browser-first", "First browser message", []).then(() => false, error => error.unconfirmed)')
  assert.equal(uncertain, true)
  const receipt = await a.executeJavaScript('window.mako.liveSnapshot("conversation")')
  assert.deepEqual(receipt.requests.map(request => request.id), ['browser-first']);
  await wait(()=>b.executeJavaScript('events.some(e=>e.message==="First browser message")'));
  await b.executeJavaScript('window.mako.livePrompt("conversation", "browser-second", "Second browser message", [])');
  assert.equal((await a.executeJavaScript('window.mako.liveSnapshot("conversation")')).requests.length,2);
  await a.executeJavaScript('window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})); window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}))');
  await wait(()=>a.executeJavaScript('events.some(e=>e.type==="host-reconnected")'));
  await a.executeJavaScript('window.mako.livePrompt("conversation", "browser-restored", "After cached navigation", [])');
  await b.reload(); await wait(()=>b.executeJavaScript('Boolean(window.ready)'));
  assert.equal((await b.executeJavaScript('window.mako.liveSnapshot("conversation")')).requests.length,3);
  await a.executeJavaScript('window.outbox.saveMessage({kind:"prompt",conversationId:"conversation",requestId:"abandoned-tab",text:"Recover after sender closes",attachments:[]})');
  windows[0].destroy();
  await wait(()=>b.executeJavaScript('events.some(e=>e.message==="Recover after sender closes")'));
  await wait(()=>b.executeJavaScript('window.outbox.pendingMessages().length===0'));
  console.log('PASS: actual cross-window storage event recovers an abandoned command after sender closes');
  // A page that loads while the host waits on a quit reads the request with \`ready\`, before the desk listens; the
  // desk's state listens only once the desk has loaded. The request stands until the host settles it.
  const lateListener='new Promise(r=>{let heard=[];const off=window.mako.onEvent(e=>{heard.push(e.type);if(e.type==="notice"&&e.message==="fixture: mark"){off();r(heard)}});window.mako.livePrompt("conversation",crypto.randomUUID(),"fixture: mark",[])})';
  await b.executeJavaScript('window.mako.livePrompt("conversation", "fixture-ask", "fixture: ask to quit", [])');
  await b.reload(); await wait(()=>b.executeJavaScript('Boolean(window.ready)'));
  assert.ok(await b.executeJavaScript('events.some(e=>e.type==="app-shutdown"&&e.requestId==="fixture-request")'), 'a page loaded while the host waits hears its request');
  assert.ok((await b.executeJavaScript(lateListener)).includes('app-shutdown'), 'so does a listener that attaches after the page read it');
  await b.executeJavaScript('window.mako.livePrompt("conversation", "fixture-settled", "fixture: quit settled", [])');
  await wait(()=>b.executeJavaScript('events.some(e=>e.type==="application-lifecycle")'));
  assert.ok(!(await b.executeJavaScript(lateListener)).includes('app-shutdown'), 'once the host has settled it, a new listener hears no request');
  await b.executeJavaScript('window.mako.livePrompt("conversation", "fixture-ask-again", "fixture: ask to quit", [])');
  assert.ok((await b.executeJavaScript(lateListener)).includes('app-shutdown'), 'a request asked again stands again');
  const reconnects=await b.executeJavaScript('events.filter(e=>e.type==="host-reconnected").length');
  await b.executeJavaScript('window.mako.livePrompt("conversation", "fixture-gone", "fixture: host gone", [])');
  await wait(()=>b.executeJavaScript(\`events.filter(e=>e.type==="host-reconnected").length>\${reconnects}\`));
  assert.ok(!(await b.executeJavaScript(lateListener)).includes('app-shutdown'), 'a stream that ends takes its request with it: a host still waiting says it again');
  console.log('PASS: a page loaded during a quit hears the request it read before it listened, until the host settles it');
  console.log('PASS: two real Chromium clients share sends/events; lost response recovers by receipt; cached-page lifecycle reconnects; reload sees shared history');
 } finally {windows.forEach(w=>{if(!w.isDestroyed())w.destroy()});app.quit();}
}).catch(error=>{console.error(error);app.exit(1)});
`)
try {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(createRequire(import.meta.url)('electron'), [electronScript], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', chunk => { output += chunk; process.stdout.write(chunk) })
  child.stderr.on('data', chunk => { output += chunk })
  const deadline = setTimeout(() => child.kill(), 40_000)
  const code = await new Promise(resolve => child.once('exit', resolve))
  clearTimeout(deadline)
  assert.equal(code, 0, output)
  assert.equal(promptCalls, 4, 'no automatic resend after a lost response')
  assert.equal(dispatches, 4, 'lost response and abandoned tab did not cause duplicate provider dispatches')
  assert.equal(invalidReads, 1, 'Malformed read is not misclassified as a disconnect and replayed')
  assert.ok(declared.length >= 3, 'every page opened and reopened its stream')
  assert.deepEqual(declared.filter(said => said !== '1'), [], 'every browser desk stream, reconnects included, says it is a window')
  await invokeRuntime(socket, 'desktop-fixture', 'mako:live-prompt', ['conversation', 'desktop-next', 'Desktop continues', []])
  assert.equal(requests.size, 5)
  console.log('PASS: desktop socket transport continues the same host conversation')
} finally {
  clearInterval(heartbeat)
  for (const stream of streams) stream.destroy()
  await new Promise(resolve => gateway.httpServer.close(resolve))
  await new Promise(resolve => host.close(resolve))
  await rm(root, { recursive: true, force: true })
}
