import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

if (!process.versions.electron) {
  const { createServer } = await import('vite')
  const root = testScratch('mako-live-refresh-ui-')
  const server = await createServer({ cacheDir: join(root, 'cache'), server: {host:'127.0.0.1',port:0,hmr:false,watch:{ignored:['**']}} })
  await server.listen()
  await writeFile(join(root,'package.json'),JSON.stringify({main:fileURLToPath(import.meta.url)}))
  const env={...process.env,MAKO_REFRESH_URL:server.resolvedUrls.local[0],MAKO_REFRESH_ROOT:root}
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child=spawn(resolve('node_modules/.bin/electron'),[root],{env,stdio:'inherit'})
    process.exitCode=await new Promise((r,j)=>{child.once('exit',r);child.once('error',j)})
  } finally { await server.close(); await rm(root,{recursive:true,force:true}) }
} else {
  void check().catch(async error => { console.error(error); const {app}=await import('electron');app.exit(1) })
}

async function check() {
  const {app,BrowserWindow}=await import('electron')
  app.setPath('userData',join(process.env.MAKO_REFRESH_ROOT,'profile'))
  withMotion(app)
  await app.whenReady()
  const w=new BrowserWindow({show:false,width:1200,height:850,webPreferences:{contextIsolation:true,nodeIntegration:false}})
  atSize(w, 1200, 850)
  const page=w.webContents
  const evaluate=s=>page.executeJavaScript(s)
  const until=async(s)=>{const end=Date.now()+15000;while(!await evaluate(s)){if(Date.now()>end)throw Error(s);await new Promise(r=>setTimeout(r,40))}}
  const evidence=testScratch('mako-live-refresh-evidence-')
  const capture=async(name)=>{
    w.showInactive()
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
    await evaluate("Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))).then(()=>true)")
    await writeFile(join(evidence,name),(await capturedPage(page)).toPNG())
  }
  const timer=setTimeout(()=>app.exit(1),90000)
  try {
    await navigate(w, process.env.MAKO_REFRESH_URL+'scripts/live-workflow.html')
    await until("Boolean(document.querySelector('.composer-input'))")
    await evaluate(`(async()=>{
      const {acpStore}=await import('/src/state/acp-state.ts');
      const {applyLiveSnapshot,hydrateLive}=await import('/src/state/live-recovery.ts');
      const {hostConnectionStore}=await import('/src/state/host-connection.ts');
      const {RuntimeDisconnectedError,HOST_OUTAGE_MESSAGE}=await import('/packages/host/src/contracts/host-connection.ts');
      const live=acpStore.get().conversations[acpStore.get().activeKey];
      window.refreshFixture=(await import('/src/dev/harness-fixtures.ts')).fixtureHarnesses.map(({provider:harness},index)=>({session:{...live.session,id:'00000000-0000-4000-8000-'+String(index+100).padStart(12,'0'),harness,title:'Retained conversation'},revision:1,epoch:'fixture',createdAt:1,base:null,blocks:live.blocks,requests:[],permissions:[]}));
      window.refreshFixture.forEach(s=>applyLiveSnapshot(s));
      acpStore.set({activeKey:window.refreshFixture[0].session.id});
      window.mako.liveSnapshot=async()=>{throw new RuntimeDisconnectedError(true)};
      hostConnectionStore.set({kind:'disconnected',message:HOST_OUTAGE_MESSAGE,since:Date.now()-20000,stage:'long'});
      for(let round=0;round<5;round++)await Promise.all(window.refreshFixture.map(s=>hydrateLive(s.session.id)));
    })()`)
    // Lost past the quiet time: one notice under the title bar, the pill gone, nothing to press.
    await until("[...document.querySelectorAll('[role=status]')].some(e=>e.textContent.includes('Reconnecting to Mako'))")
    assert.equal(await evaluate("document.querySelectorAll('[data-reconnecting]').length"),0,"never the pill beside the notice")
    assert.equal(await evaluate("[...document.querySelectorAll('button')].some(b=>/reconnect|reload/i.test(b.textContent))"),false,"no reload button")
    // Exactly one action on the notice: Try now, which asks the client to reconnect, never a reload.
    const noticeButtons=`[...document.querySelectorAll('[data-notice]')].filter(e=>e.textContent.includes('Mako')).flatMap(e=>[...e.querySelectorAll('button')].map(b=>b.textContent.trim()))`
    assert.deepEqual(await evaluate(noticeButtons),['Try now'],"one action while it keeps trying")
    await evaluate(`(async()=>{window.reconnects=0;window.mako.reconnectHost=()=>{window.reconnects++;return new Promise(resolve=>{window.settleTry=resolve})};document.querySelector('[data-notice] button').click()})()`)
    await until("window.reconnects===1")
    // While that try runs, pressing again would do nothing: the button says so, and can't be pressed.
    await until(`${noticeButtons}.join()==='Trying…'`)
    assert.equal(await evaluate("[...document.querySelectorAll('[data-notice] button')].find(b=>b.textContent.includes('Trying'))?.disabled"),true,"Trying… is not a button that does nothing")
    await evaluate("window.settleTry()")
    await until(`${noticeButtons}.join()==='Try now'`)
    // Past the second bound, or no host to reach: one action, Restart Mako.
    await evaluate(`(async()=>{const {hostConnectionStore}=await import('/src/state/host-connection.ts');hostConnectionStore.set({...hostConnectionStore.get(),stage:'restart'})})()`)
    await until(`${noticeButtons}.join()==='Restart Mako'`)
    await capture('restart-notice.png')
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"),0)
    await capture('one-connection-notice.png')
    await evaluate(`(async()=>{
      const {hydrateLive}=await import('/src/state/live-recovery.ts');
      const {hostConnectionStore}=await import('/src/state/host-connection.ts');
      window.mako.liveSnapshot=async id=>({...window.refreshFixture.find(s=>s.session.id===id),revision:10});
      await Promise.all(window.refreshFixture.map(s=>hydrateLive(s.session.id)));
      hostConnectionStore.set({kind:'connected'});
    })()`)
    await until("![...document.querySelectorAll('[role=status]')].some(e=>e.textContent.includes('Reconnecting to Mako'))")
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"),0)
    await capture('recovered-conversation.png')
    // The preload has lost the prototype. A timeout still belongs to this pane and its retry only reads.
    await evaluate(`(async()=>{
      const {hydrateLive}=await import('/src/state/live-recovery.ts');
      const {HostCallTimeoutError}=await import('/packages/host/src/contracts/host-connection.ts');
      const read=window.mako.liveSnapshot;
      window.refreshReads=0;
      window.mako.liveSnapshot=async id=>{
        if (++window.refreshReads===1) throw Error(String(new HostCallTimeoutError(false)));
        window.mako.liveSnapshot=read;
        return read(id);
      };
      await hydrateLive(window.refreshFixture[0].session.id);
    })()`)
    const retryRead = "document.querySelector('[data-live-conversation] [data-mend] button')"
    await until(`${retryRead}?.textContent.includes('Try again')`)
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"),0)
    await evaluate(`${retryRead}.click()`)
    await until(`window.refreshReads===2 && !${retryRead}`)

    // A typed refusal survives context isolation as data. Only an explicit check can refresh this Thread.
    await evaluate(`(async()=>{
      const {hydrateLive}=await import('/src/state/live-recovery.ts');
      const id=window.refreshFixture[0].session.id;
      const read=window.mako.liveSnapshot;
      window.refreshReads=0;
      window.mako.liveSnapshot=async key=>{
        if (++window.refreshReads===1) throw {interruption:'held',unconfirmed:false};
        return read(key);
      };
      await hydrateLive(id);
      await Promise.all(Array.from({length:32},()=>hydrateLive(id)));
    })()`)
    const checkHeld = "document.querySelector('[data-cloud-recovery] button')"
    await until(`${checkHeld}?.textContent.includes('Check status')`)
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast], [data-cloud-recovery] button').length"),1)
    assert.equal(await evaluate("window.refreshReads"),1)
    await evaluate("document.querySelector('.composer-input').focus()")
    await page.insertText("Keep this draft")
    await until("document.querySelector('.composer-input').value.includes('Keep this draft')")
    await evaluate(`${checkHeld}.click()`)
    await until(`window.refreshReads===2 && !${checkHeld}`)
    assert.ok(await evaluate("document.querySelector('.composer-input').value.includes('Keep this draft')"))

    await evaluate(`(async()=>{
      const {hydrateLive,applyLiveBatch}=await import('/src/state/live-recovery.ts');
      window.refreshReads=0;window.mako.liveSnapshot=async()=>{window.refreshReads++;throw Error('The host response is too large to load in this version of Mako.')};
      const id=window.refreshFixture[0].session.id;await hydrateLive(id);
      for(let i=0;i<100;i++)applyLiveBatch({id,revision:12+i,updates:[]});
    })()`)
    await until("document.querySelector('[data-sonner-toast]')?.textContent.includes('too large to load')")
    assert.equal(await evaluate('window.refreshReads'),1)
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"),1)
    await capture('size-error-once.png')
    // The toast may have expired while the screenshot settled. Otherwise use its own close button.
    await evaluate("document.querySelector('[data-sonner-toast]')?.querySelector('[data-close-button]').click()")
    await until("!document.querySelector('[data-sonner-toast]')")
    await evaluate(`(async()=>{const {hydrateLive}=await import('/src/state/live-recovery.ts');for(let i=0;i<5;i++)await hydrateLive(window.refreshFixture[0].session.id)})()`)
    assert.equal(await evaluate("document.querySelectorAll('[data-sonner-toast]').length"),0)
    // A sidebar update and a pending queue refresh must both leave the first answer readable.
    await evaluate(`(async()=>{
      const {acpStore}=await import('/src/state/acp-state.ts')
      const {applyLiveSnapshot,listLive}=await import('/src/state/live-recovery.ts')
      const fixture=window.refreshFixture[1]
      const source={account:'account',device:'peer',session:'session',thread:'thread',conversation:fixture.session.id,generation:1}
      const row={...fixture,threadId:source.thread,sessionId:source.session,rail:{source},accountListed:true,elsewhere:'Studio',
        session:{...fixture.session,connection:'connected',status:'ready'},revision:10}
      listLive([row])
      acpStore.set({activeKey:row.session.id})
      const answer={...row,blocks:[{type:'text',text:'The saved result is ready.'}],
        history:{token:'view',blockStart:0,blockEnd:1,turnStart:0,earlierRequests:[],before:null}}
      applyLiveSnapshot(answer)
      window.mako.liveSnapshot=()=>new Promise(resolve=>{window.finishRefresh=()=>resolve(answer)})
      listLive([{...row,railOnly:true,epoch:undefined,revision:0,threadTitle:'Updated project'}])
      listLive([row])
    })()`)
    await until("!!window.finishRefresh && document.body.innerText.includes('The saved result is ready.')")
    await capture('reading-during-refresh.png')
    assert.equal(await evaluate("document.body.innerText.includes('Loading history from')"),false)
    await evaluate('window.finishRefresh()')
    console.log('PASS: all-six outages create zero restore toasts; one shared banner, successful restoration, genuine size error once, no per-batch refetch and dismissal preserved')
  } finally { clearTimeout(timer);w.destroy();app.quit() }
}
