import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { join, resolve } from "node:path"
import { parseArgs, promisify } from "node:util"
import { testScratch } from "./lib/test-scratch.mjs"

/**
 * The whole desk on the mock bridge (`scripts/desk-performance.html`, the page `npm run audit:desk` loads), built for
 * production, in a WKWebView: Safari's engine, and Tauri's on macOS. WebKit has no `requestIdleCallback` and no
 * `scheduler.postTask`; called bare, they threw on the first frame and the desk drew "Something in the interface
 * broke" instead of a Thread (`src/lib/idle.ts`). macOS only: elsewhere there's no WKWebView, and it says so and passes.
 *
 * `--shot <file>` also writes a PNG of what WebKit drew.
 *
 *   node scripts/test-desk-webkit.mjs [--shot <file>]
 */
const run = promisify(execFile)
const { values } = parseArgs({ options: { shot: { type: "string" } } })
if (process.platform !== "darwin") {
  console.log("test-desk-webkit: skipped, WKWebView is macOS only")
  process.exit(0)
}

const root = testScratch("mako-desk-webkit-")
const shell = join(root, "webkit-desk-shell")
await run("swiftc", ["-O", "-o", shell, resolve("scripts/lib/webkit-desk-shell.swift")])

const { build, preview } = await import("vite")
const config = {
  cacheDir: join(root, "cache"),
  build: { outDir: join(root, "dist"), rolldownOptions: { input: resolve("scripts/desk-performance.html") } },
  preview: { host: "127.0.0.1", port: 0 },
  logLevel: "warn",
}
await build(config)
const server = await preview(config)
try {
  const url = new URL("scripts/desk-performance.html?mock&plugins=working", server.resolvedUrls.local[0]).href
  const { stdout } = await run(shell, [url, "60", ...(values.shot ? [resolve(values.shot)] : [])], { timeout: 90_000 })
  const state = JSON.parse(stdout.trim().split("\n").at(-1))
  console.log(`WebKit: requestIdleCallback ${state.idleCallback}, scheduler.postTask ${state.postTask}`)
  assert.equal(state.broke, false, `the desk drew its error screen in WebKit: ${state.errors.join("; ")}`)
  assert.equal(state.turn, true, `the desk drew no Thread in WebKit within a minute: ${state.errors.join("; ")}`)
  assert.deepEqual(state.errors, [], "and nothing threw on the way")
  console.log("test-desk-webkit: the desk drew a Thread in WKWebView")
} finally {
  await new Promise((done) => server.httpServer.close(done))
}
