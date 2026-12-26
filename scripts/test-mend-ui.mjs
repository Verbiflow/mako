import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { electronExit, guardElectronCheck } from "./lib/electron-check.mjs"
import { testScratch } from "./lib/test-scratch.mjs"
import { atSize, capturedPage, navigate, withMotion } from "./lib/test-window.mjs"

/**
 * A failure says what happened in plain words beside the one action that mends it, and never the raw cause or the
 * diff's removed hue (docs/design.md, State). On the mock bridge (`?mock`), with the bridge's calls made to fail: a
 * search that didn't come back offers Search again and one with a broken pattern Search as plain text; a file that's
 * gone offers Close tab and one that wasn't read Read again; a folder that isn't a repository offers to start one;
 * Settings' Skills, MCP servers and Storage offer Read again or Try again, and each of those works once the call does.
 * `--url <base>` uses a running Vite server instead of starting one.
 */

const RAW = "EVIDENTLY-RAW-CAUSE"

if (process.versions.electron) {
  void check().catch(async (error) => {
    console.error(error)
    const { app } = await import("electron")
    app.exit(1)
  })
} else {
  const given = process.argv.indexOf("--url")
  const root = testScratch("mako-mend-ui-")
  let server
  let base = given > 0 ? process.argv[given + 1] : undefined
  if (!base) {
    const { uiVite } = await import("./lib/ui-vite.mjs")
    server = await uiVite({ cacheDir: join(root, "cache"), server: { host: "127.0.0.1", port: 0, hmr: false, watch: { ignored: ["**"] } } })
    await server.listen()
    base = server.resolvedUrls.local[0]
  }
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-mend-ui", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_UI_TEST_ROOT: root, MAKO_UI_TEST_URL: base }
  delete env.ELECTRON_RUN_AS_NODE
  try {
    const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: "inherit", env })
    process.exitCode = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done(electronExit("The failure words UI check", code, signal)))
    })
  } finally {
    await server?.close()
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  const root = process.env.MAKO_UI_TEST_ROOT
  const base = process.env.MAKO_UI_TEST_URL.replace(/\/$/, "")
  app.setPath("userData", join(root, "profile"))
  withMotion(app)
  await app.whenReady()
  const window = atSize(new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { backgroundThrottling: false } }), 1440, 900)
  const page = window.webContents
  const guard = guardElectronCheck({ app, page, name: "The failure words UI check", ms: 240_000 })
  const evaluate = (code) => page.executeJavaScript(code)
  const until = async (code, label = code) => {
    guard.at(label)
    const deadline = Date.now() + 30_000
    while (!(await evaluate(code).catch(() => false))) {
      if (Date.now() > deadline) {
        await writeFile(join(root, "failure.png"), (await capturedPage(page)).toPNG())
        throw new Error(`Timed out waiting for ${label}`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  const load = async () => {
    await navigate(window, `${base}/?mock`)
    await until("Boolean(document.querySelector('[data-composer] textarea'))", "the desk")
  }
  /** Every bridge call whose name matches `pattern` fails with the raw cause, until `heal` puts it back. */
  const fail = (pattern) => evaluate(`(() => {
    window.__kept = window.__kept ?? {}
    for (const key of Object.keys(window.mako)) if (${pattern}.test(key)) {
      window.__kept[key] = window.__kept[key] ?? window.mako[key]
      window.mako[key] = async () => { throw new Error("Error invoking remote method 'mako:x': ${RAW}") }
    }
    return true
  })()`)
  const heal = () => evaluate("(() => { for (const [key, value] of Object.entries(window.__kept ?? {})) window.mako[key] = value; window.__kept = {}; return true })()")
  const text = (pattern, label) => until(`${pattern}.test(document.body.innerText)`, label)
  const button = (name) => `[...document.querySelectorAll('button')].find((node) => node.textContent.trim() === ${JSON.stringify(name)})`
  const press = async (name) => {
    await until(`Boolean(${button(name)})`, `a "${name}" button`)
    await evaluate(`${button(name)}.click(); true`)
  }
  /** Nothing says the raw cause, and nothing failed is drawn in the diff's removed hue. */
  const quiet = async (where) => {
    assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(RAW)})`), false, `${where}: the raw cause stays in the log`)
    const removed = await evaluate("[...document.querySelectorAll('[class*=\"text-removed\"]')].filter((node) => !node.closest('diffs-container, [data-diff], pre') && !/^[−-]\\d/.test(node.textContent.trim())).map((node) => node.textContent.trim().slice(0, 60))")
    assert.deepEqual(removed, [], `${where}: no words in the diff's removed hue`)
  }
  const settings = (section) => evaluate(`window.dispatchEvent(new CustomEvent("mako:settings", { detail: ${JSON.stringify(section)} })); true`)

  // Search: a search that didn't come back, then one whose pattern isn't a regular expression yet.
  await load()
  await fail("/^search$/")
  await evaluate("import('/src/state/search.ts').then((m) => { m.search.open('retry logic'); return true })")
  await text(/The search didn't finish/, "the search's failure")
  await quiet("a failed search")
  await heal()
  await evaluate(`window.mako.search = async (query) => ({ query, files: [{ path: "src/retry.ts", lines: [{ line: 3, text: "retry logic" }], more: 0 }], threads: [], total: 1, truncated: false, elapsed: 4 }); true`)
  await press("Search again")
  await text(/src\/retry\.ts|retry\.ts/, "the search's results once it comes back")
  await evaluate(`window.mako.search = async (query, options) => options?.regex ? ({ query, files: [], threads: [], total: 0, truncated: false, elapsed: 0, error: "Invalid regular expression: /retry(/: Unterminated group" }) : ({ query, files: [{ path: "src/plain.ts", lines: [{ line: 1, text: "retry(" }], more: 0 }], threads: [], total: 1, truncated: false, elapsed: 2 }); true`)
  await evaluate("import('/src/state/search.ts').then((m) => { m.search.setQuery('retry('); m.search.toggle('regex'); return true })")
  await text(/Not a regular expression yet/, "the pattern's answer")
  await press("Search as plain text")
  await text(/plain\.ts/, "a plain-text search")
  await evaluate("import('/src/state/search.ts').then((m) => { m.search.close(); return true })")

  // Files: one gone from disk closes; one that wasn't read reads again.
  await evaluate(`window.mako.readFile = async (path) => { if (path.includes("gone")) throw new Error("ENOENT: no such file or directory, open '" + path + "'"); throw new Error("${RAW}") }; true`)
  await evaluate("Promise.all([import('/src/state/viewer.ts'), import('/src/state/screen-origin.ts')]).then(([m, o]) => { void m.viewer.open(o.personNow(), 'src/gone.ts'); return true })")
  await text(/gone\.ts isn't on disk anymore/, "the gone file's words")
  await quiet("a file that's gone")
  await press("Close tab")
  await until("!/gone\\.ts isn't on disk/.test(document.body.innerText)", "the gone file's tab closed")
  await evaluate("Promise.all([import('/src/state/viewer.ts'), import('/src/state/screen-origin.ts')]).then(([m, o]) => { void m.viewer.open(o.personNow(), 'src/locked.ts'); return true })")
  await text(/locked\.ts couldn't be read/, "the unread file's words")
  await quiet("a file that wasn't read")
  await evaluate(`window.mako.readFile = async (path) => ({ path, contents: "export const locked = false\\n", size: 28, binary: false, truncated: false }); true`)
  await press("Read again")
  await until("!/locked\\.ts couldn't be read/.test(document.body.innerText)", "the file read again")

  // Changes: a folder that isn't a repository offers to start one, and starting one asks the host for it.
  await load()
  await evaluate("window.__inits = 0; window.mako.gitInit = async () => { window.__inits += 1 }; true")
  await evaluate("import('/src/state/session.ts').then((m) => { const git = m.store.get().git; m.store.set({ git: { ...git, root: null, branch: null, files: [], repositories: undefined } }); return true })")
  await text(/This folder isn't a Git repository/, "the folder that isn't a repository")
  await press("Start a Git repository")
  await until("window.__inits === 1", "git init asked of the host")

  // Settings: Skills and each agent's hooks, Integrations' MCP servers, and Storage, each failing then read again.
  for (const [section, calls, words] of [
    ["skills", "/^(discoverSkills|nativeAuthoringCatalog)$/", /Skills weren't read/],
    ["integrations", "/^(integrations|discoverMcp)$/", /MCP servers weren't read|Connections weren't read/],
    ["storage", "/^(storage|planStorage)$/", /weren't measured|wasn't looked at/],
  ]) {
    await load()
    await fail(calls)
    await settings(section)
    await text(words, `${section}'s failure`)
    await quiet(`Settings › ${section}`)
    assert.ok(await evaluate("document.querySelector('[data-mend] button') !== null"), `${section}: the failure carries its action`)
    await heal()
    await evaluate("(() => { for (const node of document.querySelectorAll('[data-mend] button')) node.click(); return true })()")
    await until(`!${words}.test(document.body.innerText)`, `${section} read again`)
  }

  guard.done()
  console.log("Failures say what happened with the one action that mends it, and never the raw cause")
  app.exit(0)
}
