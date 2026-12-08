import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"
import { navigate } from "./lib/test-window.mjs"

/**
 * What a failed UI check says in CI's log, from the shared window harness (`scripts/lib/test-window.mjs`): a script
 * that throws in the page names itself, what the page threw with its stack there, and the check's line that ran it,
 * where Electron says only "Script failed to execute"; a rejected one keeps its message; and an Electron that exits
 * failing says each page's console, errors and warnings with where they were said. orch-ui failed #2075 on
 * 2026-12-08 with Electron's line alone.
 */
if (process.versions.electron) {
  const { app } = await import("electron")
  void check().catch((error) => {
    console.error(error)
    app.exit(1)
  })
} else {
  const root = testScratch("mako-ui-failure-evidence-")
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "mako-ui-failure-evidence", main: fileURLToPath(import.meta.url) }))
  const env = { ...process.env, MAKO_FAILURE_EVIDENCE_ROOT: root }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(resolve("node_modules/.bin/electron"), [root], { stdio: ["ignore", "pipe", "pipe"], env })
  let out = ""
  let said = ""
  child.stdout.on("data", (chunk) => (out += chunk))
  child.stderr.on("data", (chunk) => (said += chunk))
  const code = await new Promise((done, fail) => {
    child.once("error", fail)
    child.once("exit", (exit) => done(exit ?? 1))
  })
  try {
    assert.match(out, /^value 2$/m, `a script that works answers as before:\n${out}\n${said}`)
    assert.match(out, /^rejected: async boom$/m, "a rejected promise keeps its message")
    assert.equal(code, 1, `the check fails as it did:\n${said}`)
    assert.match(said, /Script failed to execute/, "Electron's line comes first, so a check that matches it still does")
    assert.match(said, /the page threw: Uncaught TypeError: Cannot read properties of undefined \(reading 'kind'\)/, "what the page threw")
    assert.match(said, /its stack in the page:\n\s+TypeError[^\n]*\n\s+at [^\n]*children/, "with its stack there, through the page's own function")
    assert.match(said, /the script:\n\s+window\.scene\.children\(\)\.length/, "the script that threw")
    assert.match(said, /at stepThatThrows \(file:[^)]*test-ui-failure-evidence\.mjs/, "the check's line that ran it")
    assert.match(said, /The page's console at data:text\/html[^\n]*, its last \d+ lines:/, "the page's console, said as the Electron exits failing")
    assert.match(said, /\[warning\][^\n]* the scene is loaded/, "its warnings")
    assert.match(said, /\[error\][^\n]* Uncaught TypeError/, "and its errors, with where each was said")
    assert.doesNotMatch(said, /Electron Security Warning/, "and not Electron's advice on a dev page")
    assert.equal(said.match(/said on every load/g)?.length, 1, "a line said again is kept once")
    assert.match(said, /said on every load \(×3\)/, "counted where it was last said")
    console.log("UI failure evidence: a thrown script says itself, the page's error and stack and the check's line; a failed check says its pages' consoles")
  } catch (error) {
    console.error(`what the failing check said:\n${said}`)
    throw error
  }
}

async function check() {
  const { app, BrowserWindow } = await import("electron")
  app.setPath("userData", join(process.env.MAKO_FAILURE_EVIDENCE_ROOT, "profile"))
  await app.whenReady()
  const window = new BrowserWindow({ show: false })
  const page = window.webContents
  const html = "<script>window.scene = { children: () => [{ title: 'a' }].map((agent) => agent.state.kind) }; console.warn('the scene is loaded'); for (let i = 0; i < 3; i++) console.warn('said on every load')</script>"
  await navigate(window, `data:text/html,${encodeURIComponent(html)}`)
  const evaluate = (code) => page.executeJavaScript(code)
  console.log(`value ${await evaluate("1 + 1")}`)
  console.log(`rejected: ${await evaluate("Promise.reject(new Error('async boom'))").catch((error) => error.message.split("\n")[0])}`)
  async function stepThatThrows() {
    return evaluate("window.scene.children().length")
  }
  await stepThatThrows()
}
