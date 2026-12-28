import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import { mkdir, writeFile } from "node:fs/promises"
import { registerHooks } from "node:module"
import { join } from "node:path"
import { after, test } from "node:test"
import { testScratch } from "./lib/test-scratch.mjs"

// Only the desktop imports see these doubles. No real grants, OS windows or network.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "electron" || (name === "node:child_process" && context.parentURL?.includes("permission-card-electron"))) {
      return { shortCircuit: true, url: import.meta.url }
    }
    return next(name, context)
  },
})

after(() => hooks.deregister())

export const protocol = {}
export const net = { fetch: async () => new Response("file loader") }

test("only emitted JavaScript GETs bypass the file loader", async () => {
  const { deskFileHandler } = await import("../electron/desk-protocol.ts")
  const root = testScratch("desk-scripts-")
  await mkdir(join(root, "assets"))
  const name = "assets/main-abcdefgh.js"
  await writeFile(join(root, name), "export default '✓'")
  await writeFile(join(root, "desk-scripts.json"), JSON.stringify([name]))
  const serve = deskFileHandler(root)
  const url = "mako-app://desk/" + name
  const script = await serve(new Request(url + "?v=1"))
  assert.equal(await script.text(), "export default '✓'")
  assert.equal(script.headers.get("content-type"), "text/javascript")
  assert.equal(await (await serve(new Request(url, { headers: { Range: "bytes=1-" } }))).text(), "file loader")
  assert.equal(await (await serve(new Request(url, { method: "HEAD" }))).text(), "file loader")
  assert.equal(await (await serve(new Request(url.replace("main", "extra")))).text(), "file loader")
  assert.equal((await serve(new Request(url.replace("desk", "other")))).status, 404)
  assert.ok((await serve(new Request("mako-app://desk/index.html"))).headers.has("Document-Policy"))
})

export const ipcMain = new EventEmitter()
export const app = {}, nativeImage = {}, shell = {}, systemPreferences = {}
export const screen = { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1400, height: 900 } }) }
export function execFile(_file, _args, _options, done) {
  done(null, JSON.stringify([{ pid: 7, layer: 0, x: 300, y: 100, width: 715, height: 640 }]))
}

const events = new EventEmitter()
export class BrowserWindow extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {},
    executeJavaScript: async () => {},
  })
  loaded = Promise.withResolvers()
  shown = 0
  setAlwaysOnTop() {}
  setVisibleOnAllWorkspaces() {}
  setBounds() {}
  isDestroyed() { return false }
  isVisible() { return this.shown > 0 }
  showInactive() { this.shown++ }
  destroy() { this.emit("closed") }
  loadFile() {
    events.emit("load", this)
    return this.loaded.promise
  }
}

test("closing during load retires the old card even when the same grant reopens", async (t) => {
  const { PermissionGuide } = await import("../electron/permission-card-electron.ts")

  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] })
  const poll = t.mock.method(globalThis, "setInterval")
  const guide = new PermissionGuide({
    directory: ".", executable: "test", appName: "Test",
    read: () => ({ accessibility: false, screenRecording: "denied" }),
    reset: async () => {}, openUrl: async () => {}, log() {},
  })
  const first = once(events, "load")
  const pending = guide.guide()
  const [old] = await first
  guide.stop()
  const second = once(events, "load")
  const reopened = guide.guide()
  const [current] = await second
  old.loaded.resolve()
  await pending
  assert.deepEqual([old.shown, poll.mock.callCount()], [0, 0])
  t.mock.timers.tick(200)
  current.loaded.resolve()
  await reopened
  assert.deepEqual([current.shown, poll.mock.callCount()], [1, 1])
  guide.stop()
  assert.equal(ipcMain.eventNames().length, 0)
})
