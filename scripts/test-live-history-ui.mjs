import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, wheelIntoView } from "./lib/test-window.mjs"

async function check() {
app.setPath('userData', join(process.env.MAKO_HISTORY_ROOT, 'browser'))
await app.whenReady()
const window = new BrowserWindow({ show: false, width: 1200, height: 850, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
const page = window.webContents
const evaluate = code => page.executeJavaScript(code)
const until = async code => {
  const end = Date.now() + 20000
  while (!await evaluate(code)) { assert.ok(Date.now() < end, code); await new Promise(resolve => setTimeout(resolve, 40)) }
}
const evidence = testScratch('mako-live-history-ui-')
const capture = async name => {
  window.showInactive()
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  // Chromium may have committed DOM/layout before its visible compositor has
  // presented that frame. Capture the settled frame, not the previous fixture.
  await new Promise(resolve => setTimeout(resolve, 350))
  await writeFile(join(evidence, name), (await capturedPage(page)).toPNG())
}
const deadline = setTimeout(() => app.exit(1), 90000)
try {
  await navigate(window, process.env.MAKO_HISTORY_URL + 'scripts/live-workflow.html')
  await until("Boolean(document.querySelector('.composer-input'))")
  await evaluate(`(async () => {
    const original = window.mako;
    const { installWebBridge } = await import('/src/dev/web-bridge.ts');
    await installWebBridge(); const real = window.mako;
    // Only workspace/provider discovery is a fixture. All history calls use
    // the production web bridge, proxy, peer router and owner reader.
    window.historyReadCounts = { reads: 0, details: 0, bytes: 0 };
    window.mako = { ...original, liveRead: async (...args) => {
      const result = await real.liveRead(...args);
      window.historyReadCounts.reads++;
      if (args[1].kind === 'detail') window.historyReadCounts.details++;
      window.historyReadCounts.bytes += new TextEncoder().encode(JSON.stringify(result)).length;
      return result;
    }, liveSnapshot: real.liveSnapshot, copy: async text => { window.copiedHistory = text } };
    const { hydrateLive, applyLiveBatch } = await import('/src/state/live-recovery.ts');
    real.onEvent(event => { if(event.type === 'live-batch') applyLiveBatch(event.batch) });
    const { acpStore } = await import('/src/state/acp-state.ts');
    window.historyState = () => acpStore.get().conversations[${JSON.stringify(process.env.MAKO_HISTORY_ID)}];
    window.refreshHistory = () => hydrateLive(${JSON.stringify(process.env.MAKO_HISTORY_ID)});
    await hydrateLive(${JSON.stringify(process.env.MAKO_HISTORY_ID)});
    acpStore.set({activeKey:${JSON.stringify(process.env.MAKO_HISTORY_ID)}});
  })()`)
  await until("document.body.textContent.includes('Finding 299')")
  assert.ok(await evaluate('historyState().blocks.length < 100'))
  assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"), 0)
  await capture('recent-history.png')

  // Real scroll gestures climb to the earlier-history edge. Paging is owned
  // by the existing timeline, not a test-only Load button. A programmatic
  // scrollTop is not reader intent: the timeline still follows the end, and
  // turns taking their real size near the top pin it back to the bottom.
  const before = await evaluate('historyState().history.blockStart')
  const point = await evaluate("(()=>{const r=document.querySelector('.scroll-fade-scroller').getBoundingClientRect();return {x:Math.round(r.left+200),y:Math.round(r.top+150)}})()")
  const climb = Date.now() + 20000
  while (!await evaluate(`historyState().history.blockStart < ${before}`)) {
    assert.ok(Date.now() < climb, 'Wheeling up pages in earlier history')
    page.sendInputEvent({ type: 'mouseWheel', ...point, deltaY: 500, deltaX: 0, canScroll: true })
    await new Promise(resolve => setTimeout(resolve, 40))
  }
  assert.ok(await evaluate('historyState().blocks.length > 80'))
  await capture('earlier-history.png')

  await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Jump to latest'))?.click()")
  await until("(()=>{const s=document.querySelector('.scroll-fade-scroller');return s.scrollHeight-s.scrollTop-s.clientHeight<5})()")
  await until("Array.from(document.querySelectorAll('article')).some(e=>e.textContent.includes('Finding 299'))")
  // A settled turn folds its work: open the fold, then the tool's own row, whose opening reads the rest of its output.
  await evaluate(`(()=>{
    const article=Array.from(document.querySelectorAll('article')).find(e=>e.textContent.includes('Finding 299'));
    const button=article?.querySelector('button[aria-expanded="false"]');
    if(!button)throw Error('The turn fold is missing');button.click();
  })()`)
  const toolRow = "Array.from(document.querySelectorAll('article')).find(e=>e.textContent.includes('Finding 299')).querySelector('[data-transcript-tool] button[aria-expanded=\"false\"]')"
  await until(`${toolRow} !== null`)
  await evaluate(`${toolRow}.click()`)
  await until("historyState().blocks.some(b=>b.type==='tool' && b.id==='tool-299' && !b.historyRest && b.output.length>120000)")
  await until("document.body.textContent.includes('Fixture output 299')")
  // With the wheel, as a reader goes there: moved by script, the transcript would still follow its end, and go back there.
  await wheelIntoView(page, "Array.from(document.querySelectorAll('article')).find(e=>e.textContent.includes('Finding 299'))", { block: 'start' })
  await capture('complete-tool-output.png')
  const refresh = await evaluate(`(async () => {
    const before = {...window.historyReadCounts};
    const view = historyState();
    const start = performance.now();
    for(let n=0;n<30;n++) await window.refreshHistory();
    return { elapsedMs: performance.now()-start, sameView: view === historyState(),
      details: window.historyReadCounts.details-before.details,
      bytes: window.historyReadCounts.bytes-before.bytes,
      reads: window.historyReadCounts.reads-before.reads };
  })()`)
  assert.equal(refresh.sameView, true)
  assert.equal(refresh.details, 0)
  assert.equal(refresh.reads, 30)
  assert.ok(refresh.bytes < 16000)
  await capture('cached-refresh.png')
  await writeFile(join(evidence, 'refresh-ui.json'), JSON.stringify(refresh, null, 2) + '\n')
  console.log('Thirty unchanged refreshes through the browser/peer/owner: ' + JSON.stringify(refresh))
  await evaluate(`(()=>{const article=Array.from(document.querySelectorAll('article')).find(e=>e.textContent.includes('Finding 299'));article.querySelector('[aria-label="Copy answer"]').click()})()`)
  await until("window.copiedHistory?.includes('Finding 299')")
  assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"), 0)
  console.log('PASS: production UI opens >32 MiB history through browser/forwarded owner, scrolls to earlier content, reads complete tool output, copies answer, no restart/error notice')
} catch (error) {
  console.error(error)
  await capture('failure.png')
  process.exitCode = 1
} finally {
  clearTimeout(deadline)
  window.destroy()
  app.exit(process.exitCode ?? 0)
}

}
void check().catch(error => { console.error(error); app.exit(1) })
