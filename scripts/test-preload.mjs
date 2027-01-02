import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { PROTOCOL_VERSION, problem } from "@mako/protocol"
import { gatewayHostCalls, sendWithRepeats } from "@mako/host/contracts/gateway-host-calls"
import { startWebHost } from "@mako/host/transport/server"
import { invokeRuntimeEncoded } from "@mako/host/transport/connection"
import { invokeWithRecovery } from "@mako/host/contracts/host-call-recovery"
import { recoveryHold, CLOUD_CALL_UNCONFIRMED_MESSAGE, CLOUD_RECONNECTING_MESSAGE, HostCallTimeoutError, OwnerUnavailableError, RuntimeDisconnectedError, interruptedAnswer, interruptionWords, hostInterruption } from "@mako/host/contracts/host-connection"
import { spawn } from "node:child_process"
import { writeFile, rm } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { testScratch } from "./lib/test-scratch.mjs"

if (!process.versions.electron) {
  const root = testScratch("mako-preload-test-")
  const file = fileURLToPath(import.meta.url)
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "mako-preload-test", main: file })
  )
  const child = spawn(resolve("node_modules/.bin/electron"), [root], {
    stdio: "inherit",
    env: { ...process.env, MAKO_PRELOAD_TEST_ROOT: root },
  })
  const code = await new Promise((resolve) =>
    child.once("exit", (code) => resolve(code ?? 1))
  )
  await rm(root, { recursive: true, force: true })
  process.exitCode = code
} else {
  void runElectron()
}

async function runElectron() {
  const { app, BrowserWindow, ipcMain } = await import("electron")
  app.setPath("userData", process.env.MAKO_PRELOAD_TEST_ROOT)
  await app.whenReady()
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: join(repo, "dist-electron/preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  const errors = []
  window.webContents.on("preload-error", (_event, _path, error) =>
    errors.push(error.message)
  )
  // As the desktop's main process does: the arguments as the window passed them, the answer as its encoding.
  const received = []
  ipcMain.handle("mako:thread-page", (_event, ...args) => {
    received.push(args)
    return JSON.stringify({ path: args[0], limit: args[2] })
  })
  // A real socket timing out in desktop main, then Electron's serialization and the sandboxed preload.
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\mako-preload-${randomUUID()}` : join(process.env.MAKO_PRELOAD_TEST_ROOT, "host.sock")
  const calls = []
  let refusal
  let gateway
  const held = Promise.withResolvers()
  const methods = ["mako:git-status", "mako:live-cancel", "mako:live-cancel-request"]
  const guarded = []
  const host = await startWebHost(socket, async (channel, args) => {
    calls.push(channel)
    if (gateway) return sendWithRepeats(channel, gateway.call(channel, args), { conversationId: "conversation" })
    if (refusal) throw refusal
    if (channel === "mako:live-cancel-request") {
      guarded.push(args)
      return JSON.stringify(args[1] === "current" ? true : args[1] === null ? "true" : false)
    }
    return calls.length === 1 ? held.promise : JSON.stringify({ branch: "current" })
  }, async () => new Response(""), undefined, { protocol: 1, instanceId: randomUUID(), pid: process.pid, version: "fixture", methods })
  for (const method of methods)
    ipcMain.handle(method, (_event, ...args) => invokeWithRecovery(method, attempt =>
      invokeRuntimeEncoded(socket, randomUUID(), method, args, attempt, { timeoutMs: 100 }),
      { dropped: () => assert.fail("a remote refusal is not a local disconnect") }).catch(interruptedAnswer))
  try {
    await window.loadURL("data:text/html,<title>Mako preload check</title>")
    assert.deepEqual(errors, [])
    const timeout = await window.webContents.executeJavaScript("window.mako.gitStatus().catch(error => error.message)")
    assert.equal(timeout, new HostCallTimeoutError(false).message)
    assert.deepEqual(calls, ["mako:git-status"])
    held.resolve(JSON.stringify({ branch: "late" }))
    const recovered = await window.webContents.executeJavaScript("window.mako.gitStatus()")
    assert.deepEqual(recovered, { branch: "current" })
    assert.equal(calls.length, 2)
    for (const unconfirmed of [false, true]) {
      for (const interruption of ["cloud", "device"]) {
        refusal = interruption === "cloud"
          ? new RuntimeDisconnectedError(unconfirmed, "conversation", unconfirmed ? CLOUD_CALL_UNCONFIRMED_MESSAGE : CLOUD_RECONNECTING_MESSAGE)
          : new OwnerUnavailableError(unconfirmed, "conversation")
        const message = await window.webContents.executeJavaScript("window.mako.liveCancel('conversation').catch(error => error.message)")
        assert.equal(message, interruptionWords({ interruption, unconfirmed }))
        assert.deepEqual(hostInterruption(new Error(message)), { interruption, unconfirmed })
        assert.doesNotMatch(message, /Error:|shared host/)
      }
    }
    assert.equal(calls.length, 6, "one dispatch per Stop, even when the reply was lost")
    refusal = undefined
    const cancel = "window.mako.liveCancelRequest('conversation', 'current')"
    assert.equal(await window.webContents.executeJavaScript(cancel), true)
    assert.equal(await window.webContents.executeJavaScript("window.mako.liveCancelRequest('conversation', 'stale')"), false)
    assert.equal(await window.webContents.executeJavaScript("window.mako.liveCancelRequest('conversation', null)"), false, "only literal true confirms Stop")
    assert.equal(await window.webContents.executeJavaScript("window.mako.liveCancelRequest('conversation')"), false)
    assert.deepEqual(guarded, [["conversation", "current"], ["conversation", "stale"], ["conversation", null]])
    assert.deepEqual(calls.slice(6), Array(3).fill("mako:live-cancel-request"))
    const detail = "Check which turn is running and try Stop again."
    for (const [channel, call] of [["mako:live-cancel", "window.mako.liveCancel('conversation')"], ["mako:live-cancel-request", cancel]]) {
      const before = calls.length
      const attempts = []
      for (const outcome of ["not-applied", "unknown"]) {
        for (const [kind, status] of [["failed", 409], ["owner-unavailable", 409], ["owner-unavailable", 503]]) {
          gateway = gatewayHostCalls({ call: async operation => {
            attempts.push(operation.attempt)
            return { v: PROTOCOL_VERSION, id: operation.id, ok: false,
              problem: problem(kind, kind === "failed" ? "Couldn't reach the current turn" : "Arbitrary text",
                operation.correlationId, outcome, kind === "failed" ? { status, detail } : { status }) }
          } }, { threadId: "thread", actor: { kind: "client", client: "desktop", deviceId: "fixture" } })
          const error = await window.webContents.executeJavaScript(call + ".catch(error => ({...error, message:error.message}))")
          if (kind === "owner-unavailable" && status === 409) {
            assert.equal(recoveryHold({ error })?.unconfirmed, outcome === "unknown", JSON.stringify(error))
            assert.doesNotMatch(error.message, /OwnerUnavailable|Arbitrary text|reconnect/)
          } else {
            assert.equal(recoveryHold({ error }), undefined)
            assert.equal(error.message, outcome === "unknown" ? CLOUD_CALL_UNCONFIRMED_MESSAGE : status === 503 ? CLOUD_RECONNECTING_MESSAGE : detail)
            assert.equal(hostInterruption(new Error(error.message))?.unconfirmed ?? false, outcome === "unknown")
          }
        }
      }
      assert.deepEqual(attempts, Array(6).fill(1))
      assert.deepEqual(calls.slice(before), Array(6).fill(channel), "one dispatch, never a fallback")
    }
    const read = expression => window.webContents.executeJavaScript(expression)
    assert.deepEqual(await read("Object.keys(mako.encodedReads).sort()"), ["boot", "gitStatus", "listFiles"])
    const answers = [{ path: "café/🧵", changed: true }]
    let answer = JSON.stringify(answers)
    ipcMain.handle("mako:list-files", (_event, ...args) => {
      assert.deepEqual(args, [])
      if (answer instanceof Error) throw answer
      return answer
    })
    assert.deepEqual(await read("mako.listFiles()"), answers)
    assert.equal(await read("mako.encodedReads.listFiles('mako:boot')"), answer)
    for (answer of [new Error("read failed"), { interruption: "held", unconfirmed: true }, { interruption: "device", unconfirmed: false }]) {
      const refusalOf = method => read(method + "().catch(error => ({...error, message:error.message}))")
      const direct = await refusalOf("mako.listFiles")
      if (answer instanceof Error) assert.equal(direct.message, answer.message)
      else if (answer.interruption === "held") assert.equal(direct.unconfirmed, true)
      else assert.equal(direct.message, interruptionWords(answer))
      assert.deepEqual(await refusalOf("mako.encodedReads.listFiles"), direct)
    }
    await host.close()
    console.log("Electron read timeout after IPC:", timeout)
    const value = await window.webContents.executeJavaScript(
      "window.mako.pageThread('/exact-thread', undefined, 12)"
    )
    assert.deepEqual(received, [["/exact-thread", undefined, 12]])
    assert.deepEqual(value, { path: "/exact-thread", limit: 12 })
    await window.webContents.executeJavaScript(
      "window.mako.onEvent(event => document.title = event.message); void 0"
    )
    window.webContents.send("mako:event", JSON.stringify({
      type: "notice",
      level: "info",
      message: "Host event received",
    }))
    const deadline = Date.now() + 3000
    while (
      (await window.webContents.executeJavaScript("document.title")) !==
        "Host event received" &&
      Date.now() < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(
      await window.webContents.executeJavaScript("document.title"),
      "Host event received"
    )
    console.log(
      "Electron preload: the bundled bridge loads in a sandboxed renderer, optional arguments survive IPC, and host events reach the isolated renderer"
    )
    app.exit(0)
  } catch (error) {
    console.error(error)
    app.exit(1)
  }
}
