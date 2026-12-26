import { withoutAccounts } from "./lib/account-variables.mjs"
import assert from "node:assert/strict"
import { realpath, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { frames, navigate, press } from "./lib/test-window.mjs"
import { uiVite } from "./lib/ui-vite.mjs"

if (!process.versions.electron) {
  const root = testScratch("mako-saved-worktree-")
  const server = await uiVite({
    cacheDir: join(root, "cache"),
    server: {
      host: "127.0.0.1", strictPort: true, port: Number(process.env.PORT) || 0,
      fs: { allow: [process.cwd(), await realpath("node_modules/@fontsource-variable/geist")] },
    },
  })
  try {
    await server.listen()
    await writeFile(join(root, "package.json"), JSON.stringify({ name: "saved-worktree", main: fileURLToPath(import.meta.url) }))
    const env = { ...withoutAccounts(process.env), HOME: root, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: server.resolvedUrls.local[0] }
    delete env.ELECTRON_RUN_AS_NODE
    process.exitCode = await runElectronCheck("Saved worktree", [root], { env, ms: 90_000 })
  } finally {
    await server.close()
  }
} else {
  void check()
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  app.setPath("userData", join(process.env.MAKO_UI_TEST_ROOT, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ width: 1200, height: 860, show: false, webPreferences: { backgroundThrottling: false } })
  const page = window.webContents
  page.debugger.attach("1.3")
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (condition) => {
    for (const end = Date.now() + 15_000; Date.now() < end;) {
      if (await evaluate(condition)) return
      await evaluate("new Promise(done => requestAnimationFrame(() => done(true)))")
    }
    throw new Error(`Not found: ${condition}`)
  }
  const saved = '[data-device-off="saved"]'
  const shows = text => until(`document.querySelector('${saved}')?.textContent.includes(${JSON.stringify(text)})`)
  const calls = () => evaluate("window.reads")
  try {
    await navigate(window, process.env.MAKO_UI_TEST_URL + "?mock&cloud=signed-in")
    await until('!!document.querySelector("[data-rail-top]")')
    await evaluate(`(async () => {
      const { applyLiveSnapshot } = await import('/src/state/live-recovery.ts')
      const { acp, acpStore } = await import('/src/state/acp.ts')
      const { personNow } = await import('/src/state/screen-origin.ts')
      const { cloudAccountStore } = await import('/src/state/cloud-account.ts')
      const { stage } = await import('/src/state/stage.ts')
      const { invalidateSavedWorktree } = await import('/src/state/saved-worktree.ts')
      const id = '99999999-9999-4999-8999-999999999999'
      const source = { account: cloudAccountStore.get().account.state.account.id, session: id, thread: id, conversation: id, generation: 1, device: 'owner' }
      const at = Date.now() - 60_000
      const head = '456ab712f'.padEnd(40, 'a')
      window.reads = []
      window.liveReads = []
      for (const name of ["setCwd", "filesFolders", "readFile", "gitStatus", "gitDiff", "gitDiffAll", "liveFilesFolders", "readLiveFile"]) {
        const original = window.mako[name]
        window.mako[name] = (...args) => { window.liveReads.push(name); return original(...args) }
      }
      window.revoke = () => { window.mako.savedWorktree = async () => { window.reads.push("recheck"); return null }; invalidateSavedWorktree() }
      window.mako.savedWorktree = async request => {
        const file = request.file
        window.reads.push(file ? file.path + '/' + file.layer : 'catalog')
        if (!file) return { kind: 'catalog', revision: 'fixture', expires: Date.now() + 300_000, members: [
          { slot: 'engine', head, base: head, withheld: 0, files: [
            { path: 'src/routes.ts', staged: true, unstaged: true },
            { path: 'test/routes.ts', untracked: true },
            { path: 'src/old.ts', deleted: true, unstaged: true },
          ] },
          { slot: 'docs', head, withheld: 1, files: [{ path: 'guide.md' }] },
        ] }
        if (file.revision !== 'fixture' || file.slot !== 'engine') return null
        if (file.path === 'README.md') return { kind: 'file', from: 'base', mode: '100644', text: '# Routes\\n\\nRun the route tests before publishing.' }
        if (file.path !== 'src/routes.ts') return null
        const limit = { head: 2, index: 4, work: 8 }[file.layer]
        return { kind: 'file', from: 'snapshot', mode: '100644', text: 'export const routeLimit = ' + limit + '\\n' }
      }
      window.place = (offline, readRefusal) => {
        const state = acpStore.get(), live = state.conversations[id]
        acpStore.set({ conversations: { ...state.conversations, [id]: { ...live, readRefusal, copy: offline ? { at } : undefined, quietSince: offline ? at : undefined } } })
      }
      applyLiveSnapshot({
        session: { id, harness: 'codex', cwd: '/fixture/routes', title: 'Review routing changes', status: 'ready', connection: 'disconnected', modes: [], currentMode: null, configOptions: [] },
        threadId: id, sessionId: id, elsewhere: 'Studio', elsewhereKind: 'runtime',
        rail: { project: { folder: '/fixture/project' }, worktree: { branch: 'feature/routes' }, source },
        copy: { at }, quietSince: at, revision: 1, createdAt: at, blocks: [
          { type: 'user', text: 'What changed in the route limit?' },
          { type: 'text', text: 'The staged change raises the limit from 2 to 4. The working tree has a further edit to 8.' },
        ], requests: [], permissions: [], base: null,
      })
      acp.activate(personNow(), id)
      stage.open('files')
      return true
    })()`)
    await shows("Only saved differences")
    await evaluate("window.dispatchEvent(new Event('focus'))")
    assert.deepEqual(await calls(), ["catalog"])
    await press(page, saved + ' input')
    await page.insertText("README.md")
    await press(page, saved + " button", { text: "Open" })
    await shows("Run the route tests")
    await shows("Verified Git base")
    assert.equal(await evaluate(`document.querySelectorAll('${saved} [aria-pressed]').length`), 0)
    await press(page, '[data-surface-id="changes"]')
    await shows("Staged · Unstaged")
    assert.equal(await evaluate(`document.querySelector('${saved}').textContent.includes("guide.md")`), false)
    await shows("omitted")
    await press(page, saved + " button", { text: "src/routes.ts" })
    await shows("routeLimit = 8")
    await press(page, saved + " button", { text: "Index" })
    await shows("routeLimit = 4")
    await press(page, saved + " button", { text: "HEAD" })
    await shows("routeLimit = 2")
    const expected = ["catalog", "README.md/work", "src/routes.ts/work", "src/routes.ts/index", "src/routes.ts/head"]
    assert.deepEqual(await calls(), expected)
    assert.deepEqual(await evaluate("window.liveReads"), [])
    await evaluate("window.revoke()")
    await until(`!document.querySelector('${saved}')`)
    expected.push("recheck")
    assert.deepEqual(await calls(), expected)
    await evaluate("window.place(true, 'grant-revoked')")
    await until('!!document.querySelector("[data-access-closed]")')
    await evaluate("window.place(false)")
    await until('!document.querySelector("[data-access-closed], [data-device-off]")')
    await until("window.liveReads.includes('gitStatus')")
    await frames(page)
    assert.deepEqual(await evaluate("window.liveReads.filter(name => name === 'setCwd' || name === 'gitStatus')"), ["setCwd", "gitStatus"])
    assert.deepEqual(await calls(), expected)
    console.log("Saved worktree reads", expected.join(", "), "and no additional reads on refusal or reconnect.")
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
}
