import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { capturedPage, navigate, pageIdle, press } from "./lib/test-window.mjs"

if (process.versions.electron) {
  const { app } = await import("electron")
  void checkClipboard().then(() => app.exit(0)).catch(error => {
    console.error(error)
    app.exit(1)
  })
} else {
  const { createServer } = await import("vite")
  const root = testScratch("mako-clipboard-ui-")
  const server = await createServer({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false } })
  await server.listen()
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-clipboard-check", main: fileURLToPath(import.meta.url) }))
  const host = process.argv[2]
  if (host) assert.ok(["127.0.0.1", "localhost"].includes(new URL(host).hostname))
  const env = { ...process.env, MAKO_CLIPBOARD_ROOT: root, MAKO_CLIPBOARD_URL: server.resolvedUrls.local[0] }
  if (host) env.MAKO_CLIPBOARD_HOST = host
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    await server.close()
  }
}

async function checkClipboard() {
  const { app, BrowserWindow, clipboard, nativeImage } = await import("electron")
  const root = process.env.MAKO_CLIPBOARD_ROOT
  const base = process.env.MAKO_CLIPBOARD_URL
  app.setPath("userData", join(root, "profile"))
  await app.whenReady()
  const savedClipboard = { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF() }
  const savedImage = clipboard.readImage()
  if (!savedImage.isEmpty()) savedClipboard.image = savedImage
  const windows = []
  const png = nativeImage.createFromBitmap(Buffer.alloc(80 * 60 * 4, 255), { width: 80, height: 60 }).toPNG()
  await writeFile(join(root, "Screenshot.png"), png)
  const imageUrl = `data:image/png;base64,${png.toString("base64")}`
  const watchdog = setTimeout(() => app.exit(1), 120_000)
  const createPage = async (host) => {
    const window = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    windows.push(window)
    const page = window.webContents
    // A script that throws in the page names itself, not only "Script failed to execute".
    const run = page.executeJavaScript.bind(page)
    page.executeJavaScript = (code) => run(code).catch((error) => { throw new Error(`${error.message}: ${code.slice(0, 240)}`) })
    page.debugger.attach("1.3")
    await navigate(window, new URL(`${host ? "" : "scripts/live-workflow.html"}?preview=clipboard-${windows.length}`, host ?? base).href)
    await until(page, "Boolean(document.querySelector('.composer-input:not([readonly])'))")
    if (!host) await page.executeJavaScript(`(() => {
      window.mako.stageFile = async name => ({path:'/clipboard-fixture/'+crypto.randomUUID()+'-'+name,name,size:1});
      window.mako.readFile = async path => ({path,kind:'image',previewUrl:${JSON.stringify(imageUrl)}});
      window.mako.resolveFileUrl = url => url;
      window.mako.copy = text => navigator.clipboard.writeText(text);
    })()`)
    return page
  }
  const until = async (page, code) => {
    const deadline = Date.now() + 10_000
    while (!(await page.executeJavaScript(code))) {
      if (Date.now() > deadline) throw new Error(`Timed out: ${code}`)
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }
  /** A person's press on `selector`, failing if it moved between aim and press (`press` in `lib/test-window.mjs`). */
  const click = (page, selector) => press(page, selector)
  /**
   * `act` (a copy, a cut or a paste, as the window's Edit menu sends it) once the page has handled it: its event heard,
   * then whatever the handler queued run and a frame drawn (`pageIdle`). A copy is done once the clipboard holds
   * something new: a mark is put there first, and the copy replaces it.
   */
  const handled = async (page, type, act) => {
    await page.executeJavaScript(`(() => { window.__clipboardHeard = new Promise((done) => document.addEventListener(${JSON.stringify(type)}, () => done(true), { once: true, capture: true })); return true })()`)
    const mark = `mako-clipboard-check-${Date.now()}`
    if (type === "copy") clipboard.writeText(mark)
    act()
    await page.executeJavaScript("window.__clipboardHeard")
    await pageIdle(page)
    for (const end = Date.now() + 10_000; type === "copy" && clipboard.readText() === mark; ) {
      if (Date.now() > end) throw new Error("The copy never reached the clipboard")
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }
  const copy = (page) => handled(page, "copy", () => page.copy())
  const cut = (page) => handled(page, "cut", () => page.cut())
  // The textarea shows each chip's label (`@Conversation`, `@Pasted image 9:41 AM.png`); the draft keeps what it
  // stands for, a conversation's token and a record's anchor (`draft-view.ts`), which is what a paste must bring back.
  const value = page => page.executeJavaScript("document.querySelector('.composer-input').value")
  const draft = page => page.executeJavaScript("import('/src/state/drafts.ts').then(({draftsStore}) => draftsStore.get().drafts.at(-1)?.text ?? '')")
  const anchors = text => text.match(/@ctx:[\w-]+/g) ?? []
  /** The draft holds `count` records' anchors, each one a chip with its own record. */
  const chips = count => `import('/src/state/drafts.ts').then(({draftsStore}) => ((draftsStore.get().drafts.at(-1)?.text ?? '').match(/@ctx:[\\w-]+/g) ?? []).length === ${count})`
  const select = (page, start = 0, end = null) => page.executeJavaScript(`(() => {const input=document.querySelector('.composer-input'); input.focus(); input.setSelectionRange(${start},${end ?? "input.value.length"});})()`)
  const preview = page => until(page, "(() => {const buttons=[...document.querySelectorAll('[aria-label=\"Attachments\"] [aria-label^=\"Preview \"]')]; return buttons.length > 0 && buttons.every(button => button.querySelector('canvas[data-ready]')?.width > 0)})()")
  const paste = (page) => handled(page, "paste", () => page.paste())
  try {
    const source = await createPage()
    await select(source)
    await source.debugger.sendCommand("Input.insertText", { text: "Compare @src/index.css @thread:claude:clipboard-test " })
    assert.ok(!nativeImage.createFromBuffer(png).isEmpty(), "Screenshot fixture must decode")
    clipboard.writeImage(nativeImage.createFromBuffer(png))
    await source.executeJavaScript("document.querySelector('.composer-input').addEventListener('paste', event => {window.pastedKinds={types:[...event.clipboardData.types],files:event.clipboardData.files.length}}, {once:true})")
    await paste(source)
    console.log("Native screenshot paste:", clipboard.availableFormats(), await source.executeJavaScript("window.pastedKinds"))
    await preview(source)
    await until(source, "!document.querySelector('[aria-label=\"Attachments\"] [title*=\"Adding\"]')")
    await select(source)
    await copy(source)
    const target = await createPage()
    await select(target)
    await paste(target)
    await preview(target)
    assert.equal(await value(target), await value(source), "Cross-window paste preserves the text and its chips")
    const compared = /^Compare @src\/index.css @thread:claude:clipboard-test @ctx:[\w-]+$/
    assert.match(await draft(source), compared, "The source's draft keeps the conversation's token and the image's anchor")
    assert.match(await draft(target), compared, "Cross-window paste brings back the conversation's token and the image's record")
    assert.notDeepEqual(anchors(await draft(target)), anchors(await draft(source)), "A pasted record gets an id of its own")
    await writeFile(join(root, "cross-window.png"), (await capturedPage(target)).toPNG())
    await select(target)
    target.cut()
    await until(target, "document.querySelector('.composer-input').value === '' && !document.querySelector('[aria-label=\"Attachments\"]')")
    await paste(target)
    await preview(target)
    assert.match(await value(target), /^Compare @src\/index.css @Conversation @Pasted image [^@]+\.png$/, "Cut/paste restores the chips, the image under its pasted name")
    assert.match(await draft(target), compared, "Cut/paste restores the conversation's token and the image's record with its preview")
    await select(target, "document.querySelector('.composer-input').value.length")
    await paste(target)
    await until(target, chips(2))
    await preview(target)
    await select(source, 0, 7)
    await source.executeJavaScript(`(() => {const data=new DataTransfer(); data.setData('text/plain','Mixed text '); data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png.toString("base64"))}), ch=>ch.charCodeAt(0))], 'mixed.png', {type:'image/png'})); document.querySelector('.composer-input').dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));})()`)
    await until(source, chips(2))
    assert.match(await value(source), /^Mixed text @mixed\.png ?@src\/index.css/, "Mixed paste inserts text and image while replacing only the selection")
    assert.match(await draft(source), /^Mixed text @ctx:[\w-]+ ?@src\/index.css/, "Mixed paste places the image's record")
    await select(target)
    await source.executeJavaScript("document.querySelector('.composer-input').focus()")
    // The first pasted image's chip, copied and pasted over itself: a new record in its place, which undo and redo
    // swap with the original, told apart by their anchors since both show the same label.
    const label = (await value(source)).match(/@Pasted image [^@]+?\.png/)?.[0]
    assert.ok(label, `the screenshot's chip: ${await value(source)}`)
    const [original] = anchors(await draft(source)).slice(-1)
    await select(source, `document.querySelector('.composer-input').value.lastIndexOf(${JSON.stringify(label)})`, `document.querySelector('.composer-input').value.lastIndexOf(${JSON.stringify(label)}) + ${label.length}`)
    await copy(source)
    await paste(source)
    assert.ok(!(await value(source)).includes("\n"), "Replacing a reference must not strand text and append the replacement elsewhere")
    assert.ok(!(await draft(source)).includes(original), "The pasted chip replaces the selected one")
    await preview(source)
    const inDraft = (anchor) => `import('/src/state/drafts.ts').then(({draftsStore}) => (draftsStore.get().drafts.at(-1)?.text ?? '').includes(${JSON.stringify(anchor)}))`
    // ⌘Z and ⇧⌘Z, pressed: the composer answers them from its draft's own history (`draft-history.ts`), since the
    // field's text set from the draft leaves Chromium's undo with nothing.
    const historyKey = async (page, modifiers) => {
      for (const type of ["rawKeyDown", "keyUp"]) await page.debugger.sendCommand("Input.dispatchKeyEvent", {type,key:"z",code:"KeyZ",windowsVirtualKeyCode:90,modifiers})
    }
    await historyKey(source, 4)
    await until(source, inDraft(original))
    await preview(source)
    await historyKey(source, 4 | 8)
    await until(source, `${inDraft(original)}.then(found => !found)`)
    await preview(source)
    const copiedText = clipboard.readText()
    const copiedHtml = clipboard.readHTML()
    const question = await createPage()
    await question.executeJavaScript(`import('/src/dev/clipboard-check.tsx').then(({mountClipboardQuestion}) => mountClipboardQuestion(${JSON.stringify(`Question @src/index.css $review @thread:claude:clipboard-test\n${copiedText}`)}))`)
    await until(question, "Boolean(document.querySelector('#clipboard-question [aria-label=\"Copy question\"]'))")
    await click(question, '#clipboard-question [aria-label="Copy question"]')
    // Copied, the button says so in its label.
    await until(question, "Boolean(document.querySelector('#clipboard-question [aria-label=\"Copied question\"]'))")
    const fromQuestion = await createPage()
    await select(fromQuestion)
    await paste(fromQuestion)
    await preview(fromQuestion)
    assert.match(await draft(fromQuestion), /^Question @src\/index.css \$review @thread:claude:clipboard-test/, "Copy question retains references")
    await question.executeJavaScript("(() => {document.activeElement?.blur(); const node=document.querySelector('#clipboard-question .prompt-prose'); const range=document.createRange(); range.selectNodeContents(node); const selection=window.getSelection(); selection.removeAllRanges(); selection.addRange(range);})()")
    await copy(question)
    // The plain text is the message as the agent reads it (markers and a context block, `writeDraft`), which still
    // names every reference; the rich text brings the chips back as their tokens.
    const selectedText = clipboard.readText()
    for (const named of ["src/index.css", "clipboard-test"]) assert.ok(selectedText.includes(named), `Selected transcript text names ${named}: ${selectedText.slice(0, 400)}`)
    const selectedQuestion = await createPage()
    await select(selectedQuestion)
    await paste(selectedQuestion)
    await preview(selectedQuestion)
    // The skill comes back in its `/` form, as the transcript draws it; `$review` is the same skill.
    assert.match(await draft(selectedQuestion), /@src\/index.css [$/]review @thread:claude:clipboard-test/, "Selected transcript chips retain their full reference tokens")
    await writeFile(join(root, "question-selection.png"), (await capturedPage(selectedQuestion)).toPNG())
    const plain = await createPage()
    clipboard.writeText(copiedText)
    await select(plain)
    await paste(plain)
    await preview(plain)
    const missing = await createPage()
    await missing.executeJavaScript("window.mako.readFile = async () => {throw new Error('Fixture file was removed')}; void 0")
    clipboard.write({text:copiedText,html:copiedHtml})
    await select(missing)
    await paste(missing)
    // A tile whose file can't be read says so in its title, beside its name and size (#1889).
    await until(missing, "[...document.querySelectorAll('[aria-label=\"Attachments\"] [title]')].some(tile => tile.title.includes('Preview unavailable'))")
    console.log("PASS: native screenshots, mixed paste, cross-window clipboard, references, cut/paste, repeated paste, selection replacement, undo/redo, Copy question, transcript selection, plain-text fallback, and unavailable previews")
    const pending = await createPage()
    await pending.executeJavaScript("window.mako.stageFile = name => new Promise(resolve => {window.finishClipboardStage = () => resolve({path:'/clipboard-fixture/pending-'+name,name,size:1})}); void 0")
    await select(pending)
    clipboard.writeImage(nativeImage.createFromBuffer(png))
    await paste(pending)
    await until(pending, "Boolean(window.finishClipboardStage)")
    const pendingText = await value(pending)
    await select(pending)
    await cut(pending)
    assert.equal(await value(pending), pendingText, "Cut must not remove an attachment that is still staging")
    await pending.executeJavaScript("window.finishClipboardStage()")
    await until(pending, "!document.querySelector('[aria-label=\"Attachments\"] [title*=\"Adding\"]')")
    await source.executeJavaScript("(async () => {const {getMako}=await import('/src/lib/bridge.ts');getMako().livePrompt=async (...args)=>{window.copiedAttachmentSend=args};})()")
    const stagedPaths = await source.executeJavaScript("import('/src/lib/draft-persistence.ts').then(({readAttachmentDrafts}) => Object.values(readAttachmentDrafts()).flat().map(item=>item.stagedPath))")
    await click(source, 'button[aria-label="Send"]')
    await until(source, "Boolean(window.copiedAttachmentSend)")
    const sent = await source.executeJavaScript("JSON.stringify(window.copiedAttachmentSend)")
    assert.ok(stagedPaths.length > 0)
    for (const path of stagedPaths) assert.ok(sent.includes(path), "Every pasted attachment reaches the outgoing provider payload")
    console.log("PASS: pending cut keeps the draft intact and pasted attachments survive the outgoing payload")
    const host = process.env.MAKO_CLIPBOARD_HOST
    if (host) {
      const realSource = await createPage(host)
      await select(realSource)
      await realSource.debugger.sendCommand("Input.insertText", {text:"Screenshot round trip @src/index.css "})
      clipboard.writeImage(nativeImage.createFromBuffer(png))
      await paste(realSource)
      await preview(realSource)
      await until(realSource, "!document.querySelector('[aria-label=\"Attachments\"] [title*=\"Adding\"]')")
      const originalText = await value(realSource)
      await select(realSource)
      await copy(realSource)
      const realTarget = await createPage(host)
      await select(realTarget)
      await paste(realTarget)
      await preview(realTarget)
      assert.equal(await value(realTarget), originalText)
      await click(realTarget, '[aria-label="Attachments"] [aria-label^="Preview "]')
      await until(realTarget, "(() => {const content=document.querySelector('[data-slot=\"popover-content\"]');return content?.getAttribute('data-state') === 'open' && getComputedStyle(content).opacity === '1' && content.querySelector('img')?.naturalWidth > 0})()")
      const pixels = await realTarget.executeJavaScript("(() => {const image=document.querySelector('[data-slot=\"popover-content\"] img'); const canvas=document.createElement('canvas'); canvas.width=image.naturalWidth;canvas.height=image.naturalHeight; const context=canvas.getContext('2d');context.drawImage(image,0,0);return {width:canvas.width,height:canvas.height,pixel:[...context.getImageData(0,0,1,1).data]};})()")
      assert.deepEqual(pixels, {width:80,height:60,pixel:[255,255,255,255]})
      await realTarget.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))")
      await writeFile(join(root, "real-host-preview.png"), (await capturedPage(realTarget)).toPNG())
      await new Promise(resolve => {realTarget.once('did-finish-load', resolve);realTarget.reload()})
      await until(realTarget, "Boolean(document.querySelector('.composer-input:not([readonly])'))")
      await preview(realTarget)
      assert.equal(await value(realTarget), originalText)
      console.log("PASS: real host stages the native screenshot, another window reloads the exact pixels, the enlarged preview opens, and the pasted draft survives reload; no provider prompt sent")
    }
  } catch (error) {
    for (const [index, window] of windows.entries()) await writeFile(join(root, `failure-${index}.png`), (await capturedPage(window.webContents)).toPNG())
    throw error
  } finally {
    clearTimeout(watchdog)
    for (const window of windows) window.destroy()
    clipboard.write(savedClipboard)
  }
}
