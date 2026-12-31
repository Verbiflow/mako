import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  // The job's shared dev server where CI started one, its pages compiled already (`ui-vite.mjs`); else its own.
  const { uiVite } = await import("./lib/ui-vite.mjs")
  const { default: electronPath } = await import("electron")
  const root = testScratch("mako-git-workbench-")
  // A Thread already has its supervised Vite app on its own address.
  const threadUrl = process.env.MAKO_THREAD_URL
  const server = threadUrl ? undefined : await uiVite({
    cacheDir: join(root, "cache"),
    server: { host: "127.0.0.1", port: 0, watch: null },
  })
  if (server) await server.listen()
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "mako-git-workbench-check",
      main: fileURLToPath(import.meta.url),
    })
  )
  const env = {
    ...process.env,
    MAKO_GIT_CHECK_ROOT: root,
    MAKO_GIT_CHECK_URL: `${threadUrl ?? server.resolvedUrls.local[0]}/`.replace(/\/\/$/, "/"),
    MAKO_GIT_REAL_URL: process.argv[2] ?? "",
    MAKO_GIT_REAL_CWD: process.argv[3] ?? "",
  }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(electronPath, [root], { env, stdio: "inherit" })
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("exit", (code) => resolve(code ?? 1))
    })
  } finally {
    if (server) await server.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_GIT_CHECK_ROOT
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  })
  atSize(window, 1200, 900)
  const page = window.webContents
  page.debugger.attach("1.3")
  page.on("console-message", (details) => {
    if (details.level === "error") console.error(`[ui] ${details.message}`)
  })
  // A script that throws in the page says which, where Electron's own error names none.
  const evaluate = (code) => page.executeJavaScript(code).catch((error) => {
    throw new Error(`${error.message} in: ${code.slice(0, 400)}`)
  })
  const fixture = (code) =>
    evaluate(
      `import('/src/dev/git-workbench-check.tsx').then(m => { ${code} })`
    )
  // Menus and dialogs fade in; a screenshot waits for every animation that ends.
  const settled = "document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity)"
  const capture = async (name, sidebar = false) => {
    await until(settled)
    await evaluate(
      "document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))"
    )
    const rectangle = sidebar ? await evaluate("(() => { const aside=document.querySelector('aside'); const r=aside.getBoundingClientRect(); const last=aside.querySelector('fieldset')?.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(Math.min(r.height,(last?.bottom ?? r.bottom)-r.y+8))} })()") : undefined
    await writeFile(join(root, name), (await capturedPage(page, rectangle)).toPNG())
  }
  const captureElement = async (name, selector) => {
    await evaluate("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))")
    const bounds = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height)} })()`)
    await writeFile(join(root, name), (await capturedPage(page, bounds)).toPNG())
  }
  const until = async (code) => {
    const end = Date.now() + 15000
    while (!(await evaluate(code))) {
      if (Date.now() > end) {
        await capture("failure.png")
        throw new Error(`Timed out: ${code}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
  // Pressed where the target is once the pointer reaches it there and it has held still for three frames. Review's
  // stream (`@pierre/diffs`' CodeView) turns pointer events off for 120 ms after each scroll, and the diffs landing
  // above the end scroll it: a press then went to the list behind, and a file's More didn't open. A target that never
  // settles is pressed after three seconds' worth of frames, where it is then.
  const click = async (selector) => {
    const point = await evaluate(
      `new Promise((resolve, reject) => {
        let last, still = 0, frames = 0
        const middle = (node) => { const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } }
        const read = () => {
          const all = [...document.querySelectorAll(${JSON.stringify(selector)})]
          if (!all.length) return reject(new Error('Missing target ' + ${JSON.stringify(selector)}))
          const reached = all.find((node) => { const at = middle(node); return node.contains(document.elementFromPoint(at.x, at.y)) })
          const at = middle(reached ?? all[0])
          still = reached && last && last.x === at.x && last.y === at.y ? still + 1 : 0
          last = at
          if (still >= 3 || ++frames > 180) resolve(at)
          else requestAnimationFrame(read)
        }
        read()
      })`
    )
    for (const type of ["mousePressed", "mouseReleased"])
      await page.debugger.sendCommand("Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount: 1,
        ...point,
      })
  }
  // Push, the pull request and the branch's history open from the branch chip at the top of Changes.
  const openBranch = async () => {
    await until("Boolean(document.querySelector('[data-branch-chip]'))")
    if (!(await evaluate("Boolean(document.querySelector('[data-branch-popover]'))"))) await click("[data-branch-chip]")
    await until("Boolean(document.querySelector('[data-branch-popover] [data-git-actions]'))")
  }
  // Waits with the branch popover open, opening it again if a refresh of the panel put it away.
  const untilBranch = (code) => until(`(() => { if (!document.querySelector('[data-branch-popover]')) document.querySelector('[data-branch-chip]')?.click(); return ${code} })()`)
  const hover = async (selector) => {
    const point = await evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2} })()`)
    await page.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseMoved", ...point })
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  const timer = setTimeout(() => app.exit(1), 150000)
  try {
    await navigate(window, 
      `${process.env.MAKO_GIT_CHECK_URL}scripts/git-workbench.html`
    )
    await until(
      "document.querySelector('[data-change-list]')?.dataset.rowCount === '13000'"
    )
    assert.ok(
      await evaluate(
        "document.querySelectorAll('[data-change-row]').length < 80"
      )
    )
    assert.equal(
      await fixture("return m.calls.diffs"),
      0,
      "Opening Changes must not eagerly load a file"
    )
    const rendering = await fixture(`return (async () => {
      const results = [];
      for (const count of [610, 13000]) {
        const start = performance.now();
        m.selectProject('/fixture/performance-' + count, count);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        results.push({ files: count, paintMs: Math.round(performance.now() - start), rows: Number(document.querySelector('[data-change-list]').dataset.rowCount), mountedRows: document.querySelectorAll('[data-change-row]').length, diffs: m.calls.diffs });
      }
      m.selectProject('/fixture/large');
      return results;
    })()`)
    for (const result of rendering) {
      assert.equal(result.rows, result.files)
      assert.ok(result.mountedRows < 80, "the file count must not expand the mounted list")
      assert.equal(result.diffs, 0, "a large list must not fetch diffs before one is selected")
    }
    console.log(`Changes rendering: ${JSON.stringify(rendering)}`)
    await until("document.querySelector('[data-change-list]')?.dataset.rowCount === '13000'")
    await capture("large-changes.png")
    await evaluate(
      "document.querySelector('[data-change-list]').scrollTop = 13000 * 28"
    )
    await until(
      "Boolean(document.querySelector('[aria-label=\"Stage file-12999.ts\"]'))"
    )
    await click('[aria-label="Stage file-12999.ts"]')
    await until(
      "document.querySelector('[aria-label=\"Unstage file-12999.ts\"]')?.getAttribute('aria-busy') === 'false'"
    )
    assert.equal(await fixture("return m.calls.stages"), 1)
    await capture("last-file-staged.png")
    const frames = await evaluate(
      "new Promise(resolve => { let last=performance.now(), worst=0, count=0; const tick=()=>{const now=performance.now();worst=Math.max(worst,now-last);last=now;if(++count===15)resolve(worst);else requestAnimationFrame(tick)};requestAnimationFrame(tick) })"
    )
    assert.ok(
      frames < 150,
      `Renderer stalled with a large change list: ${frames}ms`
    )
    await openBranch()
    assert.equal(
      await evaluate(
        "document.querySelectorAll('[data-push-control] button[aria-label=\"Push to main\"]').length"
      ),
      1
    )
    assert.equal(
      await evaluate(
        "document.querySelectorAll('button[aria-label=\"Push to main\"]').length"
      ),
      1
    )
    assert.ok(
      await evaluate(
        "document.querySelector('[aria-label=\"Commit message\"]').getBoundingClientRect().height === 40"
      ),
      "the message field is one 40px line until it has more to hold"
    )
    await click('[aria-label="Push to main"]')
    await until(
      "document.querySelector('[data-push-state=pushing]')?.disabled === true"
    )
    assert.equal(await fixture("return m.calls.pushes"), 1)
    await capture("pushing.png")
    await fixture("m.finishPush('/fixture/large', true)")
    await untilBranch(
      "document.querySelector('[data-push-control]')?.textContent.includes('Pushed')"
    )
    await capture("pushed.png")
    await fixture("m.resolveHistory('/fixture/large')")
    await until(
      "document.querySelector('[data-history-panel]')?.textContent.includes('Commit from /fixture/large')"
    )
    await fixture("m.startSwitch('/fixture/second')")
    await until("document.querySelectorAll('[data-git-loading]').length >= 2")
    assert.equal(
      await evaluate(
        "document.querySelector('[data-history-panel]').textContent.includes('Commit from /fixture/large')"
      ),
      false
    )
    await capture("switching-project.png")
    await fixture("m.finishSwitch('/fixture/second', 4)")
    await until(
      "document.querySelector('[data-change-list]')?.dataset.rowCount === '4'"
    )
    assert.equal(
      await evaluate(
        "document.querySelector('[data-history-panel]').textContent.includes('Commit from /fixture/large')"
      ),
      false
    )
    await fixture("m.resolveHistory('/fixture/second')")
    await until(
      "document.querySelector('[data-history-panel]').textContent.includes('Commit from /fixture/second')"
    )
    await openBranch()
    await click('[aria-label="Push to main"]')
    await until("Boolean(document.querySelector('[data-push-state=pushing]'))")
    await fixture("m.selectProject('/fixture/third', 3)")
    assert.equal(
      await evaluate(
        "Boolean(document.querySelector('[data-push-state=pushing]'))"
      ),
      false,
      "A push must not paint another project's button"
    )
    await fixture("m.finishPush('/fixture/second', false)")
    await fixture("m.selectProject('/fixture/second', 4)")
    await openBranch()
    await untilBranch(
      "document.querySelector('[data-push-control]')?.textContent.includes('Pull & merge 3')"
    )
    await capture("push-failed.png")
    assert.equal(await evaluate("document.body.textContent.includes('Retry push')"), false)
    await fixture("m.incoming('/fixture/second')")
    await until("Boolean(document.querySelector('[aria-label=\"Pull and merge 3 incoming commits\"]'))")
    assert.equal(await evaluate("document.querySelector('[aria-label=\"Push to main\"]') === null"), true)
    window.setContentSize(1200, 400)
    await capture("pull-before-push.png", true)
    window.setContentSize(1200, 900)
    // The desk's toasts stand top-right, over the branch popover; a click is for the control under them.
    await fixture("m.dismissToasts()")
    await until("!document.querySelector('[data-sonner-toast]')")
    await click('[aria-label="Pull and merge 3 incoming commits"]')
    await openBranch()
    await untilBranch("document.querySelector('[data-push-control]')?.textContent.includes('Push 3')")
    await capture("merged-ready-to-push.png", true)
    await click('[aria-label="Push to main"]')
    await until("Boolean(document.querySelector('[data-push-state=pushing]'))")
    await page.debugger.sendCommand("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    })
    assert.equal(
      await evaluate(
        "getComputedStyle(document.querySelector('[data-push-state=pushing] > svg')).animationName"
      ),
      "none"
    )
    await fixture("m.finishPush('/fixture/second', true)")
    await openBranch()
    await untilBranch(
      "document.querySelector('[data-push-control]')?.textContent.includes('Pushed')"
    )
    await fixture("m.selectProject('/fixture/commit', 3)")
    await until(
      "Boolean(document.querySelector('[aria-label=\"Commit message\"]'))"
    )
    await click('[aria-label="Commit message"]')
    await page.debugger.sendCommand("Input.insertText", {
      text: "Keep the full change set",
    })
    assert.equal(await evaluate("document.querySelector('[aria-label=\"Commit message\"]').getBoundingClientRect().height"), 40, "one line of message, one line of field")
    await page.debugger.sendCommand("Input.insertText", { text: "\n\nThe body, on a line of its own." })
    await until("document.querySelector('[aria-label=\"Commit message\"]').getBoundingClientRect().height > 60")
    assert.ok(await evaluate("(() => { const box = document.querySelector('[data-commit-box]'); const field = box.querySelector('textarea').getBoundingClientRect(); const commit = [...box.querySelectorAll('button')].find(b => b.textContent.startsWith('Commit all')).getBoundingClientRect(); const generate = box.querySelector('[aria-label^=\"Draft a message\"], [aria-label^=\"Connect an API key\"], [aria-label^=\"Reconnect\"]').getBoundingClientRect(); return Math.abs(commit.top - generate.top) < 4 && commit.top >= field.bottom })()"), "Generate and Commit share the toolbar row under the grown field")
    await capture("commit-grown.png", true)
    const submit = await evaluate(
      "[...document.querySelectorAll('[data-commit-box] button')].find(b=>b.textContent.startsWith('Commit all'))?.outerHTML"
    )
    assert.ok(submit)
    await evaluate(
      "[...document.querySelectorAll('[data-commit-box] button')].find(b=>b.textContent.startsWith('Commit all')).setAttribute('data-test-commit','')"
    )
    await click("[data-test-commit]")
    await until(
      "document.querySelector('[data-commit-box]').textContent.includes('Committing')"
    )
    await until(
      "document.querySelector('[aria-label=\"Commit message\"]')?.placeholder === 'Nothing to commit' && document.querySelector('[aria-label=\"Commit message\"]').disabled"
    )
    assert.equal(await fixture("return m.calls.commits"), 1)
    await capture("committed.png")
    await fixture("return m.showDirtyBlocker('/fixture/commit')")
    await until("document.body.textContent.includes('Local edits overlap incoming changes.')")
    assert.equal(await evaluate("document.body.textContent.includes('Git needs your local edits set aside')"), false)
    assert.equal(await evaluate("document.body.textContent.includes('Pull and keep my edits')"), false)
    assert.equal(await evaluate("document.querySelectorAll('[data-git-remote-notice]').length"), 1)
    assert.equal(await evaluate("document.querySelectorAll('[data-git-footer] [aria-label=\"Copy Git context\"]').length"), 1)
    await click('[aria-label="Copy Git context"]')
    await until("import('/src/dev/git-workbench-check.tsx').then(m => m.calls.context.includes('local-edit.ts'))")
    await captureElement('dirty-pull-recovery.png', '[data-git-footer]')
    await openBranch()
    // The desk's toasts stand top-right, over the branch popover; a click is for the control under them.
    await fixture("m.dismissToasts()")
    await until("!document.querySelector('[data-sonner-toast]')")
    await click('[aria-label="Pull 3 incoming commits with stash"]')
    assert.equal(await fixture("return m.calls.remoteAction"), "merge_autostash")
    await until("!document.querySelector('[data-git-remote-notice]')")
    await openBranch()
    await untilBranch("document.querySelector('[data-push-control]').textContent.includes('Push')")
    await fixture("return m.showUntrackedBlocker('/fixture/commit')")
    await until("document.body.textContent.includes('A local file conflicts with incoming changes.')")
    assert.equal(await evaluate("document.body.textContent.includes('Continue merge')"), false)
    assert.equal(await evaluate("document.body.textContent.includes('Pull and keep my edits')"), false)
    await evaluate("document.querySelector('[aria-label=\"Copy Git context\"]').click()")
    await until("import('/src/dev/git-workbench-check.tsx').then(m => m.calls.context.includes('report.md'))")
    assert.ok((await fixture("return m.calls.context")).includes('recoverable copy'))
    await capture('untracked-collision.png', true)
    await captureElement('git-notice-collapsed.png', '[data-git-remote-notice]')
    await click('[aria-label="View Git details"]')
    await until("document.querySelector('[data-git-details] pre')?.textContent.includes('report.md')")
    await captureElement('git-notice-expanded.png', '[data-git-details]')
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape',bubbles:true}))")
    await until("!document.querySelector('[data-git-details]')")
    await evaluate("document.querySelector('aside').style.width='300px'")
    await captureElement('git-notice-narrow.png', '[data-git-remote-notice]')
    assert.equal(await evaluate("(() => { const box=document.querySelector('[data-git-remote-notice]'); return box.scrollWidth <= box.clientWidth })()"), true)
    await evaluate("document.querySelector('aside').style.width=''")

    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.runGitRemote('fetch'))")
    window.setContentSize(1200, 360)
    await fixture("return m.showMergeConflict('/fixture/commit')")
    await until("document.body.textContent.includes('Continue merge')")
    assert.ok(await evaluate("document.querySelector('[data-git-remote-notice] [aria-label=\"Copy Git context\"]') !== null"))
    assert.equal(await evaluate("document.querySelector('[data-git-remote-notice]').textContent.includes('Resolve and stage')"), false)
    assert.equal(await evaluate("document.querySelectorAll('[data-git-footer] [aria-label=\"Copy Git context\"]').length"), 1)
    assert.equal(await evaluate("document.querySelectorAll('[data-git-footer] [aria-label=\"View Git details\"]').length"), 1)
    assert.ok(await evaluate("document.querySelector('[data-git-remote-notice] [aria-label=\"Copy Git context\"]').parentElement === document.querySelector('[data-git-remote-notice] [aria-label=\"View Git details\"]').parentElement"))
    await captureElement('active-conflict-row.png', '[data-git-remote-notice]')
    await click('[data-git-remote-notice] [aria-label="View Git details"]')
    await until("document.querySelector('[data-git-details] pre')?.textContent.includes('shared.ts')")
    assert.ok(await evaluate("document.querySelector('[data-git-remote-notice] [aria-label=\"Copy Git context\"]') !== null"))
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))")
    await until("!document.querySelector('[data-git-details]')")

    assert.equal(await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Continue merge').disabled"), true)
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.rememberDraft(m.projectDraftKey('/fixture/commit'), 'Keep my existing draft.'))")
    await evaluate("document.querySelector('[aria-label=\"Copy Git context\"]').click()")
    await until("import('/src/dev/git-workbench-check.tsx').then(m => m.calls.context.includes('shared.ts') && m.calls.copied.includes('Saved at'))")
    const copied = await fixture("return m.calls.copied")
    const copiedHtml = await fixture("return m.calls.copiedHtml")
    const conflictContext = await fixture("return m.calls.context")
    assert.ok(copied.includes('commit-git-conflicts.md'))
    assert.ok(conflictContext.includes('/fixture/commit'))
    assert.ok(conflictContext.includes('shared.ts'))
    assert.ok(conflictContext.includes('capturedAt'))
    const identity = JSON.parse(conflictContext.slice(conflictContext.indexOf('{'), conflictContext.lastIndexOf('}') + 1))
    assert.equal(identity.repository, '/fixture/commit')
    assert.equal(identity.branch, 'main')
    assert.equal(identity.head, 'c'.repeat(40))
    assert.equal(identity.upstream, 'origin/main')
    assert.deepEqual(identity.conflictedPaths, ['shared.ts'])
    assert.equal(await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.draftText(m.projectDraftKey('/fixture/commit')))"), 'Keep my existing draft.')
    await capture("merge-conflicts.png", true)
    await captureElement("conflict-footer.png", "[data-commit-box]")
    window.setContentSize(1200, 560)
    await fixture("m.selectMultiRepositoryProject()")
    await until("document.querySelectorAll('section > button[aria-expanded]').length === 2")
    assert.equal(await evaluate("document.body.textContent.includes('Repositories')"), false)
    assert.equal(await evaluate("document.querySelector('[aria-label=\"Changes in mako\"] [data-change-list]')?.dataset.rowCount"), "12")
    assert.equal(await evaluate("document.querySelectorAll('[data-commit-box]').length"), 1)
    assert.ok(await evaluate("document.querySelector('button[aria-label=mako-backend]').getBoundingClientRect().top < 650"), "The next repository follows content instead of being pushed to the panel bottom")
    await capture("repositories-app.png", true)
    await click('button[aria-label="mako"]')
    await until("document.querySelector('button[aria-label=mako]').getAttribute('aria-expanded') === 'false'")
    assert.equal(await evaluate("document.querySelectorAll('[data-commit-box]').length"), 1)
    await click('button[aria-label="mako"]')
    await until("document.querySelector('[data-change-list]')?.dataset.rowCount === '12'")
    await click('button[aria-label="mako-backend"]')
    await until("document.querySelector('[data-change-list]')?.dataset.rowCount === '1'")
    assert.equal(await fixture("return m.calls.selections"), 1)
    // A branch can change without moving HEAD. The selected summary may still name its old branch.
    await fixture("m.store.set({ git: { ...m.store.get().git, branch: 'fix/selected', upstream: undefined, ahead: 239 } })")
    await until("document.querySelector('[data-branch-chip]')?.textContent === 'fix/selected'")
    assert.match(await evaluate("document.querySelector('button[aria-current=true]').title"), /fix\/selected/)
    assert.doesNotMatch(await evaluate("document.querySelector('[data-branch-chip]').title"), /239|to push/)
    await fixture("m.store.set({ git: { ...m.store.get().git, branch: undefined } })")
    await until("document.querySelector('[data-branch-chip]')?.textContent === 'Detached at aaaaaaa'")
    await fixture("m.store.set({ git: { ...m.store.get().git, branch: 'main', upstream: 'origin/main', ahead: 2 } })")
    await until("document.querySelector('[data-branch-chip]')?.textContent.startsWith('main')")
    await openBranch()
    assert.equal(await evaluate("document.querySelectorAll('[data-git-actions]').length"), 1)
    assert.equal(await evaluate("document.querySelector('[data-git-actions]').dataset.repository"), '/fixture/mono/mako-backend')
    assert.equal(await evaluate("document.querySelector('[aria-label=\"Changes in mako-backend\"] [data-push-control]')"), null)
    await captureElement("focused-repository-actions.png", "[data-branch-popover]")
    assert.equal(await evaluate("import('/src/dev/git-workbench-check.tsx').then(m=>m.store.get().meta.cwd)"), "/fixture/mono")
    assert.equal(await evaluate("document.querySelector('button[aria-label=mako-backend]').getAttribute('aria-expanded') === 'true'"), true)
    assert.equal(await evaluate("document.querySelectorAll('[data-commit-box]').length"), 1)
    await capture("repositories-backend.png", true)
    await fixture("m.incoming('/fixture/mono', true)")
    await until("Boolean(document.querySelector('[aria-label=\"Copy Git context\"]'))")
    await evaluate("document.querySelector('[aria-label=\"Copy Git context\"]').click()")
    await until("import('/src/dev/git-workbench-check.tsx').then(m => m.calls.context.includes('/fixture/mono/mako-backend'))")
    assert.equal(await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.draftText(m.projectDraftKey('/fixture/mono')))"), '')
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.store.set({git: {...m.store.get().git, files: m.store.get().git.files.map(file => ({...file, status: 'modified', staged: true}))}}))")
    await until("Array.from(document.querySelectorAll('button')).some(b => b.textContent === 'Continue merge' && !b.disabled)")
    await capture("merge-ready.png", true)
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.store.set({git: {...m.store.get().git, operation: undefined}}))")
    await until("Boolean(document.querySelector('[aria-label=\"Commit message\"]'))")
    assert.equal(await evaluate("document.body.textContent.includes('Continue merge')"), false)

    await click('button[aria-label="mako"]')
    await until("document.querySelector('[data-change-list]')?.dataset.rowCount === '12'")
    assert.equal(await evaluate("import('/src/dev/git-workbench-check.tsx').then(m=>m.store.get().meta.cwd)"), "/fixture/mono")
    console.log("Repository selection: switches both ways, keeps the workspace, and shows one shared commit box")

    await fixture("m.dismissToasts()")
    await until("!document.querySelector('[data-sonner-toast]')")
    // Twelve files list flat: a row each, its folder faint after its name, no folder rows; no letters but a conflict's.
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.store.set({git: {...m.store.get().git, files: m.store.get().git.files.map((file, index) => ({...file, path: `src/${index % 2 ? 'a' : 'b/c'}/${file.path}`, status: index === 0 ? 'deleted' : index === 1 ? 'conflicted' : file.status, staged: index === 2}))}}))")
    await until("document.querySelectorAll('[data-change-folder]').length === 12")
    assert.equal(await evaluate("document.querySelector('[data-change-list]').dataset.rowCount"), "12", "twelve files, twelve rows")
    assert.equal(await evaluate("document.querySelectorAll('[data-change-list] button[aria-expanded]').length"), 0, "no folder rows in the flat list")
    const flatRows = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-change-path]')]
      const deleted = rows.find(row => row.dataset.status === 'deleted').querySelector('button span.truncate')
      const conflicted = rows.find(row => row.dataset.status === 'conflicted')
      const plain = rows.find(row => row.dataset.status === 'modified' || row.dataset.status === 'added' || row.dataset.status === 'untracked')
      const row = rows[0].getBoundingClientRect()
      const name = rows[0].querySelector('button span.truncate')
      return {
        height: row.height,
        nameFont: getComputedStyle(name).fontSize,
        folderFont: getComputedStyle(rows[0].querySelector('[data-change-folder]')).fontSize,
        struck: getComputedStyle(deleted).textDecorationLine,
        conflictLetter: [...conflicted.querySelectorAll('span')].some(node => node.textContent === '!'),
        letters: [...plain.querySelectorAll('span')].some(node => /^[MADU]$/.test(node.textContent)),
      }
    })()`)
    assert.equal(flatRows.height, 28, "28px rows")
    assert.equal(flatRows.nameFont, "13px", "names at the dense rows' 13px (`text-row`, #1486)")
    assert.equal(flatRows.folderFont, "12px", "folders at 12px")
    assert.match(flatRows.struck, /line-through/, "a deleted file is struck through")
    assert.equal(flatRows.conflictLetter, true, "a conflict keeps its letter")
    assert.equal(flatRows.letters, false, "no M, A, D or U letters")
    // The staging box shows under the pointer; a staged file keeps its check without it.
    const box = (path) => `getComputedStyle(document.querySelector('[data-change-path=${JSON.stringify(path)}] [role=checkbox]')).opacity`
    const unstagedPath = await evaluate("[...document.querySelectorAll('[data-change-path]')].find(row => row.dataset.status !== 'conflicted' && row.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'false').dataset.changePath")
    const stagedPath = await evaluate("[...document.querySelectorAll('[data-change-path]')].find(row => row.querySelector('[role=checkbox]').getAttribute('aria-checked') === 'true').dataset.changePath")
    await hover("[data-branch-chip]")
    await until(`${box(unstagedPath)} === '0' && ${box(stagedPath)} === '1'`)
    await hover(`[data-change-path=${JSON.stringify(unstagedPath)}]`)
    await until(`${box(unstagedPath)} === '1'`)
    await captureElement("files-flat-hover.png", '[aria-label="Changes in mako"]')
    const stagesBefore = await fixture("return m.calls.stages")
    await click(`[data-change-path=${JSON.stringify(unstagedPath)}] [role=checkbox]`)
    await until(`import('/src/dev/git-workbench-check.tsx').then(m => m.calls.stages > ${stagesBefore})`)
    // Stage and expand stay reachable without displacing the counts.
    assert.match(await evaluate("document.querySelector('[data-changes-counts]').getAttribute('title')"), /^12 changes · \d+ staged$/)
    await hover("[data-branch-chip]")
    await until("Boolean(document.querySelector('[data-changes-header] [aria-label=\"Review every change\"]')?.offsetParent) && Boolean(document.querySelector('[data-changes-counts]').offsetParent)")
    assert.equal(await evaluate("Boolean(document.querySelector('[data-changes-header] [aria-label$=\"everything\"]')?.offsetParent)"), true, "Stage all under the pointer")
    for (const layout of ["review", "files"]) {
      const selector = `[aria-label="Changes layout"] button:${layout === "files" ? "first" : "last"}-child`
      await evaluate(`document.querySelector('${selector}').focus()`)
      for (const type of ["keyDown", "keyUp"])
        page.sendInputEvent({ type, keyCode: "Space" })
      await until(`document.querySelector('${selector}').getAttribute('aria-pressed') === 'true'`)
      assert.equal(await evaluate(`document.activeElement.matches('${selector}')`), true, "switching layout keeps keyboard focus")
    }
    // A thirteenth file folds the list into the tree.
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.store.set({git: {...m.store.get().git, files: [...m.store.get().git.files.map((file, index) => file.path.startsWith('src/') ? file : ({...file, path: `src/${index % 2 ? 'a' : 'b/c'}/${file.path}`})), {path: 'src/a/extra.ts', status: 'added', staged: false, insertions: 4, deletions: 0, binary: false}]}}))")
    await until("document.querySelectorAll('[data-change-list] button[aria-expanded]').length > 0 && document.querySelectorAll('[data-change-folder]').length === 0")
    const treeRows = Number(await evaluate("document.querySelector('[data-change-list]').dataset.rowCount"))
    assert.ok(treeRows > 13, `thirteen files and their folders: ${treeRows}`)
    await captureElement("files-tree.png", '[aria-label="Changes in mako"]')
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('filesView', 'folders'))")
    await until(`document.querySelector('[data-change-list]')?.dataset.rowCount !== '${treeRows}'`)
    assert.deepEqual(
      await evaluate("Array.from(document.querySelectorAll('[data-change-row]')).map(row => row.textContent).filter(text => text.startsWith('src/')).map(text => text.match(/^src\\/[a-z/]+/)[0])"),
      ["src/a", "src/b/c"],
      "By folder shows each folder once, by its full path"
    )
    await captureElement("files-by-folder.png", '[aria-label="Changes in mako"]')
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('filesView', 'tree'))")
    await until(`document.querySelector('[data-change-list]')?.dataset.rowCount === '${treeRows}'`)
    console.log("Files list: twelve files flat with their folders, letters only for a conflict, deleted struck through, the staging box under the pointer; a thirteenth folds into the tree, by folder or nested")

    window.setContentSize(1200, 900)
    // The first status has no loaded entry to mark stale. Four edits with the same counts still need a fresh read.
    await fixture(`
      m.selectProject('/fixture/refresh', 1)
      window.originalDiff = window.mako.gitDiff
      window.reads = []
      window.mako.gitDiff = async (path) => {
        const contents = window.revision
        window.reads.push(contents)
        if (contents === "old") await new Promise(resolve => { window.releaseDiff = resolve })
        return { path, binary: false, oldFile: { name: path, contents: "start" }, newFile: { name: path, contents } }
      }
      window.revision = "old"
      m.setPref('changesView', 'review')
    `)
    await until("Boolean(window.releaseDiff)")
    const refresh = (revision) => fixture(`
      window.revision = ${JSON.stringify(revision)}
      m.store.set({ git: { ...m.store.get().git } })
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    `)
    for (const version of ["one", "two", "three", "four"]) await refresh(version)
    await evaluate("window.releaseDiff()")
    const added = (text) => `[...document.querySelectorAll('[data-review-stream] diffs-container')].some(node => [...node.shadowRoot.querySelectorAll('[data-line]')].some(line => line.textContent.includes(${JSON.stringify(text)})))`
    await until(added("four"))
    assert.deepEqual(await evaluate("window.reads"), ["old", "four"])
    const fold = "document.querySelector('[data-review-file] button[aria-expanded]')"
    await evaluate(`${fold}.focus(); ${fold}.click()`)
    await until(`${fold}.ariaExpanded === 'false'`)
    for (const version of ["hidden", "latest"]) await refresh(version)
    assert.deepEqual(await evaluate("window.reads"), ["old", "four", "hidden", "latest"], "folded headers still refresh")
    assert.equal(await evaluate(`document.activeElement === ${fold}`), true, "status keeps header focus")
    await evaluate(`${fold}.click()`)
    await until(added("latest"))
    assert.deepEqual(await evaluate("window.reads"), ["old", "four", "hidden", "latest"], "reveal needs no extra trip")
    await evaluate("document.querySelector('[data-review-file] input').click()")
    await refresh("five")
    await until(added("five"))
    assert.equal(await evaluate("document.querySelector('[data-review-file] input').checked"), false, "different contents clear Viewed")
    await fixture(`
      m.selectProject('/fixture/moves', 2)
      const [left] = m.store.get().git.files
      window.mako.gitDiff = async (path) => {
        const contents = Array.from({ length: 5 }, (_, n) => "const movedBlock" + n + " = computeValue(" + n + ")\\n").join("")
        const side = { name: path, contents }
        return { path, binary: false, oldFile: path === left.path ? side : null, newFile: path === left.path ? null : side }
      }
    `)
    const matches = "document.querySelectorAll('[data-review-match]')"
    await until(`${matches}.length === 2`)
    await evaluate(`${fold}.click()`)
    await until(`${fold}.ariaExpanded === 'false'`)
    await refresh("moved")
    await until(`${matches}.length === 2`)
    await evaluate(`${matches}[1].click()`)
    await until(`${fold}.ariaExpanded === 'true' && !!document.querySelector('[data-review-back]')`)
    await fixture("window.mako.gitDiff = window.originalDiff; m.selectProject('/fixture/shortened', 1)")
    const shortened = "document.querySelector('[data-review-file]')?.textContent.includes('Shortened')"
    await until(shortened)
    await evaluate(`${fold}.click()`)
    await until(`${fold}.ariaExpanded === 'false'`)
    await refresh("patch")
    await until(shortened)
    await evaluate(`${fold}.click()`)
    await until(`${fold}.ariaExpanded === 'true' && ${shortened}`)
    await fixture("m.setPref('changesView', 'files')")
    await until("!document.querySelector('[data-review-stream]')")

    await fixture(`
      m.selectProject('/fixture/names', 4)
      const git = m.store.get().git
      const paths = ['host/src/index.ts', 'client/src/index.ts', 'very-long-filename-for-review-stream-regression.test.ts', 'a.tsx']
      const files = paths.map((path, i) => ({ ...git.files[i], path, insertions: 123, deletions: 45 }))
      m.store.set({ git: { ...git, files } })
      m.setPref('changesView', 'review')
    `)
    await until("document.querySelectorAll('[data-review-name]').length === 4")
    for (const width of [340, 620]) {
      await evaluate(`document.querySelector('aside').style.width = '${width}px'`)
      const labels = await evaluate(`[...document.querySelectorAll('[data-review-file]')].map(row => {
        const name = row.querySelector('[data-review-name]')
        const folder = name.nextElementSibling
        const extension = name.lastElementChild
        return [
          folder && folder.clientWidth > 0 && folder.scrollWidth <= folder.clientWidth ? folder.textContent : null,
          extension.clientWidth > 0 && extension.scrollWidth <= extension.clientWidth && extension.textContent,
          row.scrollWidth <= row.clientWidth && row.querySelector('button').ariaLabel.includes(row.dataset.reviewFile),
        ]
      })`)
      assert.deepEqual(labels, [
        ['host/src', '.ts', true], ['client/src', '.ts', true], [null, '.ts', true], [null, '.tsx', true],
      ], `Review keeps repeated names distinct and extensions visible at ${width}px`)
    }
    await evaluate("document.querySelector('aside').style.removeProperty('width')")
    await fixture("m.setPref('changesView', 'files')")
    await until("!document.querySelector('[data-review-stream]')")

    await fixture("m.selectProject('/fixture/review', 5000)")
    const diffsBefore = await fixture("return m.calls.diffs")
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('changesView', 'review'))")
    await until("document.querySelector('[data-review-stream]')?.dataset.fileCount === '5000'")
    await until(`import('/src/dev/git-workbench-check.tsx').then(m => m.calls.diffs > ${diffsBefore}) && document.querySelectorAll('[data-review-stream] diffs-container').length > 0`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const screenDiffs = (await fixture("return m.calls.diffs")) - diffsBefore
    assert.ok(screenDiffs < 60, `Review read ${screenDiffs} diffs for one screen of 5,000 files`)
    assert.ok(await evaluate("document.querySelectorAll('[data-review-file]').length < 80"), "Review keeps the DOM bounded")
    assert.equal(await evaluate("document.querySelectorAll('[data-change-list]').length"), 0, "Review has no staging tree")
    assert.equal(await evaluate("document.querySelectorAll('[data-commit-box]').length"), 1)
    await capture("review-stream.png", true)
    await evaluate("document.querySelector('aside').style.width = '340px'")
    const narrow = await evaluate(`(() => {
      const tools = document.querySelector('[data-review-tools]')
      const name = document.querySelector('[data-review-name]')
      return {
        fits: tools.scrollWidth <= tools.clientWidth,
        readable: name.clientWidth > 0 && name.scrollWidth <= name.clientWidth,
      }
    })()`)
    assert.deepEqual(narrow, { fits: true, readable: true }, "the narrow rail keeps the file name and all review actions")
    await evaluate("document.querySelector('aside').style.removeProperty('width')")
    const scroller = "[...document.querySelectorAll('[data-review-stream] *')].find(node => node.scrollHeight > node.clientHeight + 4 && getComputedStyle(node).overflowY !== 'visible')"
    await evaluate("document.querySelector('[data-review-stream]').focus()")
    for (const type of ["keyDown", "keyUp"])
      await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: "j", code: "KeyJ", text: type === "keyDown" ? "j" : undefined, windowsVirtualKeyCode: 74 })
    await until(`(${scroller})?.scrollTop > 0`)
    // Diffs arriving at the end grow it, as they would under a person's scroll.
    await until(`(() => { const node = ${scroller}; node.scrollTop = node.scrollHeight; return Boolean(document.querySelector('[data-review-file="file-04999.ts"]')) })()`)
    await until("!document.querySelector('[data-review-stream]').textContent.includes('Reading…')")
    const reviewFrames = await evaluate(
      "new Promise(resolve => { let last=performance.now(), worst=0, count=0; const tick=()=>{const now=performance.now();worst=Math.max(worst,now-last);last=now;if(++count===15)resolve(worst);else requestAnimationFrame(tick)};requestAnimationFrame(tick) })"
    )
    assert.ok(reviewFrames < 150, `Review stalled at the end of 5,000 files: ${reviewFrames}ms`)
    const endDiffs = (await fixture("return m.calls.diffs")) - diffsBefore
    assert.ok(endDiffs > screenDiffs && endDiffs < 140, `Scrolling to the end read ${endDiffs} diffs; it must read the last files and not the ones skipped over`)
    await capture("review-stream-end.png", true)
    await evaluate("window.addEventListener('mako:insert', (event) => { window.reviewMention = event.detail }, { once: true }); void 0")
    // The stream (`@pierre/diffs`' CodeView) keeps its scroll offset as the diffs above the end land and grow, so on a
    // slower machine the last file's header can move down out of the rows it draws: at the end again, as a person
    // would scroll, before pressing its More.
    await until(`(() => { const node = ${scroller}; node.scrollTop = node.scrollHeight; return Boolean(document.querySelector('[aria-label="More for file-04999.ts"]')) })()`)
    await click('[aria-label="More for file-04999.ts"]')
    await until("[...document.querySelectorAll('[role=menuitem]')].some(node => node.textContent.includes('Ask the agent about this file'))")
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent.includes('Ask the agent about this file')).setAttribute('data-ask', ''); void 0")
    await click('[role=menuitem][data-ask]')
    await until("window.reviewMention !== undefined")
    assert.equal(await evaluate("window.reviewMention"), "@file-04999.ts ", "Ask the agent mentions the file the way the file palette does")
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('theme', 'light'))")
    await capture("review-stream-light.png", true)
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => { m.setPref('theme', 'dark'); m.setPref('changesView', 'files') })")
    console.log(`Review: 5,000 files in one stream, ${screenDiffs} diffs read for the first screen and ${endDiffs} after jumping to the end, j moves between files, worst frame ${Math.round(reviewFrames)}ms`)

    const escape = async () => {
      for (const type of ["keyDown", "keyUp"])
        await page.debugger.sendCommand("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 })
      await until("!document.querySelector('[role=menu]')")
    }
    const menuItem = (text) => `[...document.querySelectorAll('[role=menuitem],[role=menuitemradio]')].find(node => node.textContent.includes(${JSON.stringify(text)}))`
    await fixture("m.dismissToasts()")
    await fixture("m.selectMediaProject()")
    await openBranch()
    await untilBranch("document.body.textContent.includes('logo.png') && document.querySelector('[data-git-next]')?.dataset.gitNext === 'open-pull'")
    assert.equal(await evaluate("document.querySelectorAll('[data-push-control] button[aria-label=\"Push to feature/logo\"]').length"), 0, "Publishing isn't a second button beside Open pull request")
    await click('[aria-label="More Git actions"]')
    await until(`Boolean(${menuItem("Publish feature/logo")})`)
    await capture("git-control-menu.png", true)
    await escape()
    await click("[data-git-next] button")
    await until("Boolean(document.querySelector('[aria-label=\"Pull request base branch\"]'))")
    await capture("pull-request-form.png", true)
    await click('[aria-label="Cancel"]')
    await until("!document.querySelector('[aria-label=\"Pull request base branch\"]')")
    console.log("Git control: a feature branch opens its pull request, with Publish behind the chevron; the form opens from the control")

    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.commitDrafts.edit('/fixture/media', 'Refresh the logo'))")
    await until("document.querySelector('[aria-label=\"More ways to commit\"]')?.disabled === false")
    await click('[aria-label="More ways to commit"]')
    await until(`Boolean(${menuItem("Commit and open pull request")}) && Boolean(${menuItem("Commit and push")})`)
    await capture("commit-menu.png", true)
    await escape()
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.commitDrafts.edit('/fixture/media', ''))")

    await evaluate("document.querySelector('[aria-label^=\"Discard changes to\"][aria-label$=\"app.ts\"]').click()")
    await until("document.querySelector('[data-confirm-dialog]')?.textContent.includes('Discard changes to app.ts?')")
    assert.ok(await evaluate("document.querySelector('[data-confirm-dialog]').textContent.includes('git stash pop')"), "The dialog says where discarded work goes")
    await capture("discard-confirm.png")
    await click("[data-confirm-action]")
    await until("import('/src/dev/git-workbench-check.tsx').then(m => m.calls.discarded.join() === 'src/app.ts')")
    await until("document.body.textContent.includes('Kept in Git')")
    await capture("discard-undo.png")
    await evaluate("[...document.querySelectorAll('[data-sonner-toast] button')].find(node => node.textContent === 'Undo').click()")
    await until(`import('/src/dev/git-workbench-check.tsx').then(m => m.calls.restored === ${JSON.stringify("d".repeat(40))})`)
    await fixture("m.dismissToasts()")
    await until("!document.querySelector('[data-sonner-toast]')")
    console.log("Discard: confirms with the files and where they go, stashes exactly those, and Undo restores that stash")

    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('changesView', 'review'))")
    await until("Boolean(document.querySelector('[data-review-file=\"assets/logo.png\"] img'))")
    assert.ok(await evaluate("document.querySelector('[data-review-file=\"assets/logo.png\"]').textContent.includes('→')"), "An image's header shows both sizes")
    await capture("review-image.png", true)
    await click('[aria-label^="Showing: "]')
    await until(`Boolean(${menuItem("Uncommitted")})`)
    await fixture("m.resolveHistory('/fixture/media')")
    await until(`Boolean(${menuItem("Commit from /fixture/media")}) && Boolean(${menuItem("Since main")})`)
    await capture("review-scope-menu.png", true)
    await evaluate(`${menuItem("Commit from /fixture/media")}.setAttribute('data-pick', ''); void 0`)
    await click("[data-pick]")
    await until("Boolean(document.querySelector('[aria-label^=\"Showing: commit bbbbbbb\"]')) && document.querySelectorAll('[data-review-file]').length > 0")
    await capture("review-commit-scope.png", true)
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.setPref('changesView', 'files'))")
    console.log("Review: image thumbnails and sizes in the header; the scope picker lists Since main and recent commits and shows one commit")
    // A pull request is the harness's to write by default; the form is the override.
    await evaluate("window.__attached = []; window.addEventListener('mako:attach', (event) => window.__attached.push(event.detail.text('')))")
    await evaluate("import('/src/dev/git-workbench-check.tsx').then(m => m.pullComposer.open('/fixture/media'))")
    await until("Boolean(document.querySelector('section[aria-label=\"Open a pull request\"]'))")
    const card = "document.querySelector('section[aria-label=\"Open a pull request\"]')"
    assert.equal(await evaluate(`Boolean(${card}.querySelector('[aria-label="Pull request title"]'))`), false, "The harness writes the pull request unless you choose to")
    assert.match(await evaluate(`${card}.textContent`), /writes the title and description from the branch's commits/)
    assert.equal(await evaluate("document.querySelectorAll('.lucide-sparkles').length"), 0, "No sparkle icons")
    await capture("pull-request-harness.png", true)
    await evaluate(`[...${card}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Write it yourself').click()`)
    await until(`Boolean(${card}?.querySelector('[aria-label="Pull request title"]'))`)
    await capture("pull-request-written.png", true)
    await evaluate(`[...${card}.querySelectorAll('button')].find(b => b.textContent.startsWith('Let ')).click()`)
    await until(`!${card}?.querySelector('[aria-label="Pull request title"]')`)
    await evaluate(`[...${card}.querySelectorAll('button')].find(b => b.textContent.startsWith('Ask ')).click()`)
    await until("window.__attached.length === 1 && !document.querySelector('section[aria-label=\"Open a pull request\"]')")
    assert.match(await evaluate("window.__attached[0]"), /^Open a pull request for `feature\/logo` into `main`\. Call pull_request_status/)
    // In a project folder of several repositories, the agent is told which one the Git panel shows.
    await evaluate(`(async () => {
      const m = await import('/src/dev/git-workbench-check.tsx')
      const previous = m.store.get().git
      m.store.set({ git: { ...previous, cwd: '/fixture/mono', root: '/fixture/mono/mako-backend', repositories: [{ label: 'mako', root: '/fixture/mono/mako' }, { label: 'mako-backend', root: '/fixture/mono/mako-backend' }] } })
      const { stageGitAction } = await import('/src/state/git-actions.ts')
      stageGitAction({ kind: 'fix-checks', number: 88, failing: ['test'] })
      m.store.set({ git: previous })
    })()`)
    assert.match(await evaluate("window.__attached.at(-1)"), /^test is failing on #88 in `mako-backend`\. Call pull_request_status with logs: true and repository `mako-backend` to read why/)
    console.log("Pull request: the harness writes it by default, here or in a new session; Write it yourself is the override; no sparkles; a project folder's repository named to the agent")
    console.log(
      "Git UI: 13,000 files with bounded DOM, last-file staging, frame responsiveness, one Push control, pending/success/failure with counts, pull/merge/conflicts, project isolation, history skeletons, commit feedback and reduced motion passed; fixture transport only, no remote pushes"
    )
    window.setContentSize(1200, 800)
    await navigate(window, `${process.env.MAKO_GIT_CHECK_URL}scripts/live-workflow.html`)
    await until("Boolean(document.querySelector('.composer-input'))")
    await evaluate("import('/src/dev/live-workflow-check.tsx').then(m => m.store.set({git: {cwd:'/fixture/mono',root:'/fixture/mono/mako-backend',branch:'main',head:'abc123',ahead:0,behind:0,operation:'merge',files:[{path:'shared.ts',status:'conflicted',staged:false,insertions:null,deletions:null,binary:false}]}}))")
    await evaluate("window.dispatchEvent(new CustomEvent('mako:compose', {detail:{text:'Please inspect @git'}}))")
    await until("Array.from(document.querySelectorAll('[role=option]')).some(b => b.textContent.includes('Git conflicts'))")
    await capture("conflict-mention-menu.png")
    await evaluate("Array.from(document.querySelectorAll('[role=option]')).find(b => b.textContent.includes('Git conflicts')).click()")
    await until("Boolean(document.querySelector('[aria-label=\"Remove mako-backend-git-conflicts.md\"]'))")
    assert.ok(await evaluate("document.querySelector('.composer-input').value.startsWith('Please inspect ')") )
    assert.equal(await evaluate("document.querySelector('.composer-input').value.includes('mako:git-conflicts')"), false)
    await capture("conflict-attachment.png")
    await click('.composer-input')
    await evaluate(`(() => { const node = document.querySelector('.composer-input'); node.setSelectionRange(node.value.length, node.value.length); const data = new DataTransfer(); data.setData('text/plain', ${JSON.stringify(copied)}); data.setData('text/html', ${JSON.stringify(copiedHtml)}); node.dispatchEvent(new ClipboardEvent('paste', {bubbles:true,cancelable:true,clipboardData:data})); })()`)
    await until("Boolean(document.querySelector('[aria-label=\"Remove commit-git-conflicts.md\"]'))")
    assert.ok(await evaluate("document.querySelector('.composer-input').value.includes('Git conflicts · mako-backend')"))
    await capture("conflict-contexts-in-chat.png")
    await captureElement("conflict-context-chips.png", "[data-composer]")
    await evaluate("(async () => { const {store}=await import('/src/dev/live-workflow-check.tsx'); const status={...store.get().git,operation:undefined,files:[{path:'report.md',status:'untracked',staged:false,insertions:null,deletions:null,binary:false}]}; store.set({git:status}); window.mako.gitStatus=async()=>status; window.mako.gitRemote=async()=>({status,problem:{kind:'untracked',message:'A local file conflicts with incoming changes.',detail:'report.md would be overwritten'}}); await (await import('/src/dev/live-workflow-check.tsx')).runGitRemote('merge'); window.dispatchEvent(new CustomEvent('mako:compose',{detail:{text:'Inspect @git'}})); })()")
    await until("Array.from(document.querySelectorAll('[role=option]')).some(b => b.textContent.includes('Git conflicts') && b.textContent.includes('incoming changes'))")
    await capture('untracked-conflict-reference.png')
    await evaluate("Array.from(document.querySelectorAll('[role=option]')).find(b => b.textContent.includes('Git conflicts')).click()")
    await until("document.querySelector('.composer-input').value.includes('Git conflicts · mako-backend')")
    await evaluate("(async () => { const {store}=await import('/src/dev/live-workflow-check.tsx'); const status={...store.get().git,files:[{path:'local-edit.ts',status:'modified',staged:false,insertions:null,deletions:null,binary:false}]}; store.set({git:status}); window.mako.gitStatus=async()=>status; window.mako.gitRemote=async()=>({status,problem:{kind:'dirty',message:'Local edits overlap incoming changes.',detail:'local-edit.ts would be overwritten'}}); await (await import('/src/dev/live-workflow-check.tsx')).runGitRemote('merge'); window.dispatchEvent(new CustomEvent('mako:compose',{detail:{text:'Inspect @git'}})); })()")
    await until("Array.from(document.querySelectorAll('[role=option]')).some(b => b.textContent.includes('Git conflicts') && b.textContent.includes('incoming changes'))")
    assert.ok(await evaluate("import('/src/dev/live-workflow-check.tsx').then(async m => (await m.gitConflictAttachment().file.text()).includes('local-edit.ts'))"))
    console.log("Conflict context: copying preserves drafts; nested repository remains explicit; @ menu inserts a removable attachment without sending")
    const pull = { number: 42, title: "Keep drafts across reloads", body: "## Summary\n- Drafts survive", state: "open", draft: false, url: "https://github.com/fixture/project/pull/42", head: "main", base: "release", additions: 12, deletions: 3, files: 2, mergeable: "clean", reviewDecision: "none", checks: [{ name: "build", state: "failed" }, { name: "lint", state: "passed" }], reviews: [] }
    await evaluate(`import('/src/dev/live-workflow-check.tsx').then(m => m.githubStore.set({ root: '/fixture/mono/mako-backend', statusRoot: '/fixture/mono/mako-backend', branch: 'main', loading: false, pull: ${JSON.stringify(pull)}, status: { installed: true, authenticated: true, repo: 'fixture/project', defaultBranch: 'main' } }))`)
    await evaluate("(async () => { const {store}=await import('/src/dev/live-workflow-check.tsx'); store.set({git:{...store.get().git,root:'/fixture/mono/mako-backend',branch:'main',operation:undefined,files:[]}}); window.dispatchEvent(new CustomEvent('mako:compose',{detail:{text:'Why does @42'}})); })()")
    await until("Array.from(document.querySelectorAll('[role=option]')).some(b => b.textContent.includes('Pull request #42'))")
    await capture("pull-request-mention-menu.png")
    await evaluate("Array.from(document.querySelectorAll('[role=option]')).find(b => b.textContent.includes('Pull request #42')).click()")
    await until("Boolean(document.querySelector('[aria-label=\"Remove mako-backend-pull-42.md\"]'))")
    assert.equal(await evaluate("document.querySelector('.composer-input').value.includes('mako:pull-request')"), false)
    await until("document.querySelector('[data-composer]').textContent.includes('open · main → release · 1 failing')")
    assert.match(await evaluate("document.querySelector('[data-composer]').textContent"), /open · main → release · 1 failing/)
    await captureElement("pull-request-attachment.png", "[data-composer]")
    console.log("Pull request context: the @ menu attaches the branch's pull request as a snapshot, with its state and failing checks")
    if (process.env.MAKO_GIT_REAL_URL && process.env.MAKO_GIT_REAL_CWD) {
      await navigate(window, process.env.MAKO_GIT_REAL_URL)
      await until("Boolean(document.querySelector('.composer-input'))")
      const started = Date.now()
      await evaluate(
        `import('/src/dev/live-workflow-check.tsx').then(({actions}) => actions.openWorkspace(${JSON.stringify(process.env.MAKO_GIT_REAL_CWD)}))`
      )
      if (
        await evaluate(
          "Boolean(document.querySelector('[aria-label=\"Show the right sidebar\"]'))"
        )
      )
        await click('[aria-label="Show the right sidebar"]')
      // The sidebar slides in: its tabs are pressed where they come to rest.
      await until("!document.querySelector('.companion-panel')?.parentElement?.getAnimations().length")
      await click('[data-surface-id="changes"]')
      await until("Boolean(document.querySelector('[data-change-list]'))")
      const metrics = await evaluate(
        "({rows:Number(document.querySelector('[data-change-list]').dataset.rowCount), mounted:document.querySelectorAll('[data-change-row]').length})"
      )
      assert.ok(metrics.mounted < 100)
      console.log(
        JSON.stringify({ realProjectMs: Date.now() - started, ...metrics })
      )
      await capture("real-project-changes.png")
      await evaluate(
        "document.querySelector('[data-change-list]').scrollTop = document.querySelector('[data-change-list]').scrollHeight"
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.ok(
        await evaluate(
          "document.querySelectorAll('[data-change-row]').length < 100"
        )
      )
      await capture("real-project-last-files.png")
      const repositories = await evaluate("import('/src/dev/live-workflow-check.tsx').then(m => m.store.get().git?.repositories ?? [])")
      for (const repository of [...repositories].reverse()) {
        const selector = `button[aria-label=${JSON.stringify(repository.label)}]`
        await click(selector)
        await until(`import('/src/dev/live-workflow-check.tsx').then(m => m.store.get().git?.root === ${JSON.stringify(repository.root)} && Boolean(document.querySelector('[data-change-list]')))`)
        const selected = await evaluate("import('/src/dev/live-workflow-check.tsx').then(m => ({cwd:m.store.get().git?.cwd,root:m.store.get().git?.root,files:m.store.get().git?.files.length}))")
        assert.equal(selected.root, repository.root)
        assert.equal(selected.cwd, process.env.MAKO_GIT_REAL_CWD)
        assert.equal(await evaluate("document.querySelectorAll('[data-commit-box]').length"), 1)
        assert.equal(await evaluate("document.body.textContent.includes('Choose a repository in the current workspace')"), false)
        await capture(`real-repository-${repository.label}.png`)
        console.log(JSON.stringify({realRepository: repository.label, ...selected}))
      }
      console.log(
        "Real project inspected read-only: no staging, committing or pushing"
      )
    }
  } finally {
    clearTimeout(timer)
    app.quit()
  }
}
