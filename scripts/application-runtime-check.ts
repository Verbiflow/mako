import { Git } from "@mako/git"
import assert from "node:assert/strict"
import { z } from "zod"
import { app } from "electron"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { LiveConversations } from "@mako/host/conversations/live-conversations"
import { NativeRequests } from "@mako/host/conversations/native-requests"
import { declareApplicationMethods, Updates } from "@mako/host/application"
import { processHostEnvironment } from "@mako/host/base/host-environment"
import { CrashReports } from "@mako/host/base/crash"
import { HostMethods } from "@mako/host/transport/methods"
import { Admission } from "@mako/host/base/admission"
import { HostJobs } from "@mako/host/base/host-jobs"
import { unwatchedWork } from "@mako/host/base/event-loop"
import { startWebHost } from "@mako/host/transport/server"
import {
  invokeRuntime,
  subscribeRuntime,
} from "@mako/host/transport/connection"
import {
  LifecycleStateSchema,
  type LifecycleAction,
} from "@mako/host/contracts/app-lifecycle"
import type { LiveSessionState } from "@mako/host/contracts/providers-acp"
import type { ProviderLiveDriver } from "@mako/host/harnesses/live-driver"
import { NO_NATIVE_EXCLUSION } from "@mako/host/contracts/execution-context"
import { NO_NATIVE_PROMPT_IDENTITY } from "@mako/host/contracts/native-prompt-identity"
import { fixtureResume, noCapabilities } from "./fixtures/driver-capabilities.ts"

const gitRunner = new Git()

async function checkRuntime() {
  app.setPath("userData", join(app.getAppPath(), "profile"))
  await app.whenReady()
  const root = app.getPath("userData")
  const states = new Map<string, LiveSessionState>()
  const releases = new Map<string, () => void>()
  const sent: string[] = []
  const completed: LifecycleAction[] = []
  const driver: ProviderLiveDriver = {
    ...noCapabilities,
    resume: fixtureResume(),
    approvalEvidence: { kind: "submission-only", reason: "Injected driver fixture" },
    launchEnvironment: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeIdentity: { kind: "unavailable", reason: "Injected driver fixture" },
    nativeExclusion: NO_NATIVE_EXCLUSION,
    nativePromptIdentity: NO_NATIVE_PROMPT_IDENTITY,
    planning: { via: "setting", option: "plan", proposal: "Injected driver fixture", feedback: { kind: "next-message", reason: "Injected driver fixture" } },
    backgroundStop: { kind: "ends-with-turn", evidence: "Injected driver fixture" },
    turnRecovery: { kind: "manual", reason: "Injected driver fixture" },
    provider: "fixture",
    available: () => true,
    async start(cwd, options) {
      const state: LiveSessionState = {
        id: options.conversationId,
        nativeId: options.conversationId,
        harness: "fixture",
        cwd,
        status: "ready",
        connection: "connected",
        modes: [],
        currentMode: null,
        configOptions: [],
      }
      states.set(state.id, state)
      return state
    },
    async prompt(id, text) {
      const state = states.get(id)
      assert.ok(state)
      sent.push(text)
      live.observe({
        type: "live-session",
        session: { ...state, status: "running" },
      })
      await new Promise<void>((resolve) => releases.set(id, resolve))
    },
    async cancel(id) {
      releases.get(id)?.()
    },
    close(id) {
      releases.get(id)?.()
    },
    async permission() {},
    async setMode() {},
  }
  const admission = new Admission()
  const live = new LiveConversations({
    root: join(root, "conversations"),
    appPath: root,
    driver: () => driver,
    history: async () => null,
    emit: () => {},
    admission,
  })
  const native = new NativeRequests(join(root, "native"), {
    read: async () => null,
    running: () => false,
    execute: async () => {},
    changed: () => {},
    failed: (message) => {
      throw new Error(message)
    },
    admission,
  })
  const methods = new HostMethods({ fixtureDesk: false, route: async () => ({ handled: false }), presentHistory: (value) => value, breadcrumb: () => {}, declaring: async () => {}, work: unwatchedWork })
  const socket = join(app.getAppPath(), "host.sock")
  const jobs = new HostJobs()
  const subscribed = jobs.demand("a client is subscribed")
  const host = await startWebHost(
    socket,
    (channel, args, client, history, correlationId) => methods.invoke(channel, args, client, history, correlationId),
    async () => new Response(null, { status: 404 }),
    undefined, undefined, undefined, undefined, undefined,
    jobs,
    subscribed
  )
  const updates = new Updates({ git: gitRunner,
    environment: processHostEnvironment(),
    emit: () => {},
    desktop: { state: () => undefined, check: () => Promise.reject(new Error("No desktop updater here")), install: async () => {} },
  })
  const application = declareApplicationMethods(methods, {
    live,
    native,
    nativeRuns: { lifecycleWork: () => [], abort: () => {} },
    wake: { notify: () => {}, check: async () => {}, stop: () => {} },
    leaving: async () => {},
    jobs,
    subscribed,
    admission,
    updates,
    windows: host.windows,
    olderLeft: host.olderLeft,
    windowStarted: host.windowStarted,
    emit: host.event,
    finish: (action) => {
      completed.push(action)
    },
    crashes: new CrashReports({ directory: join(root, "crashes"), version: app.getVersion() }),
    logPath: join(root, "logs", "host.log"),
  })
  const one = randomUUID()
  const two = randomUUID()
  const notifications = new Map<string, string>()
  /** Every request each client heard, on any of its streams, in order. */
  const heard = new Map<string, { requestId: string; action: string }[]>()
  const unsubscribers: (() => void)[] = []
  /** A window stream for `client`; `marks` counts the notices it read, each sent after anything the host owed it. */
  const listen = (client: string) => {
    const stream = { ready: false, marks: 0, off: () => {} }
    stream.off = subscribeRuntime(
      socket,
      client,
      (packet) => {
        if (packet.channel === "ready") stream.ready = true
        if (packet.channel !== "event") return
        if (packet.type === "notice") stream.marks++
        if (packet.type !== "app-shutdown") return
        const parsed = z
          .object({ type: z.literal("app-shutdown"), requestId: z.string(), action: z.string() })
          .safeParse(JSON.parse(packet.payload))
        if (!parsed.success) return
        notifications.set(client, parsed.data.requestId)
        heard.set(client, [...(heard.get(client) ?? []), { requestId: parsed.data.requestId, action: parsed.data.action }])
      },
      () => {},
      { role: "window" }
    )
    unsubscribers.push(stream.off)
    return stream
  }
  /** Waits for a notice sent to `stream`'s client after it opened: whatever the host owed that stream came before it. */
  const settled = async (client: string, stream: { ready: boolean; marks: number }) => {
    await wait(() => stream.ready)
    const before = stream.marks
    host.event({ type: "notice", level: "info", message: "mark" }, `web:${client}`)
    await wait(() => stream.marks > before)
  }
  listen(one)
  const twoStream = listen(two)
  const wait = async (test: () => boolean, what = "Runtime condition") => {
    const until = Date.now() + 5000
    while (!test()) {
      if (Date.now() > until)
        throw new Error(`${what} did not settle`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  try {
    await wait(() => host.windows().length === 2)
    const id = randomUUID()
    await live.start("fixture", root, { conversationId: id })
    live.submit(id, randomUUID(), "first")
    await wait(() => releases.has(id))
    const queued = randomUUID()
    live.submit(id, queued, "queued")
    const snapshot = LifecycleStateSchema.parse(
      await invokeRuntime(socket, one, "mako:lifecycle-state", [])
    )
    assert.equal(snapshot.work.length, 1)
    await invokeRuntime(socket, one, "mako:lifecycle-command", [
      { kind: "wait", action: "restart" },
    ])
    assert.deepEqual(completed, [])
    const second = LifecycleStateSchema.parse(
      await invokeRuntime(socket, two, "mako:lifecycle-state", [])
    )
    assert.equal(second.operation.kind, "waiting")
    await invokeRuntime(socket, two, "mako:lifecycle-command", [
      { kind: "cancel" },
    ])
    const closing = invokeRuntime(socket, one, "mako:lifecycle-command", [
      { kind: "stop", action: "restart", revision: snapshot.revision },
    ])
    await wait(() => notifications.size === 2)
    // Said again for the action the host is taking: Electron main takes it as its own, and a restart isn't a quit.
    const restarting = { requestId: notifications.get(two), action: "restart" }
    const twoHeard = heard.get(two)?.length ?? 0
    listen(two)
    await wait(() => (heard.get(two)?.length ?? 0) > twoHeard, "a window reconnecting during a restart hearing it")
    assert.deepEqual(heard.get(two)?.slice(twoHeard, twoHeard + 1), [restarting], "a window that reconnects during a restart hears a restart")
    assert.throws(
      () => live.submit(id, randomUUID(), "must not send"),
      /preparing to close/
    )
    assert.equal(
      live.snapshot(id)?.requests.find((request) => request.id === queued)
        ?.status,
      "held"
    )
    assert.deepEqual(sent, ["first"])
    const late = randomUUID()
    const lateStream = listen(late)
    await wait(() => host.windows().length === 3)
    // A window that opened after the request isn't one the quit waits on: asked, it would save and close itself.
    await settled(late, lateStream)
    assert.equal(heard.get(late), undefined, "a window that opened during the quit isn't asked")
    await invokeRuntime(socket, one, "mako:shutdown-ack", [
      notifications.get(one),
    ])
    assert.deepEqual(completed, [])
    await invokeRuntime(socket, two, "mako:shutdown-ack", [
      notifications.get(two),
    ])
    const refused = LifecycleStateSchema.parse(await closing)
    assert.equal(refused.operation.kind, "error")
    assert.deepEqual(completed, [])
    lateStream.off()
    await wait(() => host.windows().length === 2)
    // A window whose stream is open but whose desk is still loading, when the quit asks.
    const loading = randomUUID()
    listen(loading)
    await wait(() => host.windows().length === 3)
    notifications.clear()
    const retry = invokeRuntime(socket, one, "mako:lifecycle-command", [
      { kind: "wait", action: "quit" },
    ])
    await wait(() => notifications.size === 3, "every listed window hearing the quit")
    // A desk listens only from its boot, which may come after the request: a window still loading, or one reloaded
    // while its stream stayed (Electron main keeps it). Booting, a listed window hears the live request again.
    const boots = async (client: string) => {
      const before = heard.get(client)?.length ?? 0
      await invokeRuntime(socket, client, "mako:boot", []).catch(() => undefined)
      await wait(() => (heard.get(client)?.length ?? 0) > before, "a booting window hearing the request again")
      return heard.get(client)?.slice(before)
    }
    const loadingAsked = { requestId: notifications.get(loading), action: "quit" }
    assert.deepEqual(await boots(loading), [loadingAsked], "a window still loading when the quit asked hears it when it boots")
    await invokeRuntime(socket, loading, "mako:shutdown-ack", [loadingAsked.requestId])
    assert.deepEqual(await boots(one), [{ requestId: notifications.get(one), action: "quit" }], "a window reloaded during the quit hears it when it boots")
    // A listed window that opens a stream while the quit waits hears this request again there, and only it does.
    const asked = { requestId: notifications.get(one), action: "quit" }
    const heardBefore = { one: heard.get(one)?.length ?? 0, two: heard.get(two)?.length ?? 0 }
    // It goes to the client, so its older stream, still open here, hears it too.
    const reconnected = listen(one)
    await wait(() => (heard.get(one)?.length ?? 0) > heardBefore.one)
    await settled(one, reconnected)
    const again = heard.get(one)?.slice(heardBefore.one) ?? []
    assert.ok(again.length > 0 && again.every((said) => isDeepStrictEqual(said, asked)), `a window that reconnects hears the live request, for the same action: ${JSON.stringify(again)}`)
    await settled(two, twoStream)
    assert.equal(heard.get(two)?.length, heardBefore.two, "no other window hears it again")
    await invokeRuntime(socket, one, "mako:shutdown-ack", [
      notifications.get(one),
    ])
    await invokeRuntime(socket, two, "mako:shutdown-ack", [
      notifications.get(two),
    ])
    await retry
    assert.deepEqual(completed, ["quit"])
    // Nor does a desk that boots after it.
    const bootedAfter = heard.get(two)?.length
    await invokeRuntime(socket, two, "mako:boot", []).catch(() => undefined)
    await settled(two, twoStream)
    assert.equal(heard.get(two)?.length, bootedAfter, "a desk that boots after the quit isn't asked")
    // Once the quit has ended nothing asks again: a window that hears a finished request can't answer it.
    const heardAfter = heard.get(two)?.length
    const after = listen(two)
    await settled(two, after)
    assert.equal(heard.get(two)?.length, heardAfter, "a window that opens a stream after the quit isn't asked")
    // A word for a request that isn't the current one is refused: a desk that took it would close while the host stays.
    await assert.rejects(
      invokeRuntime(socket, one, "mako:shutdown-ack", [randomUUID()]),
      /no longer active/
    )
    console.log(
      "Real Electron host and private-socket clients: shared deferred operation, cross-window cancellation, exact-run stop, held queue, blocked new sends, all-window shutdown acknowledgements, a request said again, for its action, only to a listed window that reconnects or boots while it waits (one still loading, one reloaded), and a stale word refused passed"
    )
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  } finally {
    unsubscribers.forEach((off) => off())
    application.dispose()
    host.close()
    await live.stop()
    native.stop()
    app.exit(process.exitCode === undefined ? 0 : Number(process.exitCode))
  }
}
void checkRuntime().catch((error) => {
  console.error(error)
  app.exit(1)
})
