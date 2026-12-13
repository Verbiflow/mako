import { rm } from "node:fs/promises"
import { dirname } from "node:path"
import { createServer, Server, Socket } from "node:net"
import { requireProof, restrictPipes } from "@mako/lazy/private-pipe"
import { createControlSession } from "./control-session.js"
import { serveHandedControlSession } from "./control-session-server.js"
import { controlSessionBuild, type SessionDescriptor } from "./control-session-protocol.js"
import { browserControlClient } from "./browser-control-client.js"
import { deviceControlClient } from "./device-control-client.js"
import { randomUUID } from "node:crypto"
import {
  DesktopSessionMessageSchema,
  type DesktopSessionConfig,
  type NativeAnswer,
} from "./desktop-session-config.js"
import { linuxDesktop } from "./platform.js"

let ownedDirectory: string | undefined
let transport: ReturnType<typeof serveHandedControlSession> | undefined
let stopping: Promise<void> | undefined
/** What this worker asked the host for at its task's first computer use, by id (`native-wanted`). */
const nativeAsked = new Map<string, (answer: NativeAnswer) => void>()

/** The host's answer to a session that had no driver as its agent first used the computer: a grant, or why not. */
function askHostForNative(): Promise<NativeAnswer> {
  if (!process.connected) return Promise.resolve({ refused: "This task's Local Control session lost its host; no action was dispatched." })
  const id = randomUUID()
  return new Promise((resolve) => {
    nativeAsked.set(id, resolve)
    process.send?.({ kind: "native-wanted", id }, (error: Error | null) => {
      if (!error) return
      nativeAsked.delete(id)
      resolve({ refused: "This task's Local Control session couldn't reach its host; no action was dispatched." })
    })
  })
}

function bind(config: DesktopSessionConfig, descriptor: SessionDescriptor, directory: string, listener: Server) {
  ownedDirectory = dirname(directory)
  const environment = config.browser
    ? {
        MAKO_CONTROL_URL: config.browser.url,
        MAKO_CONTROL_TOKEN: config.browser.token,
      }
    : {}
  // The driver is reached through the host's broker, which owns the one
  // connection to the daemon; this process starts no driver process.
  const session = createControlSession(
    config.native,
    config.taskId,
    undefined,
    {
      artifacts: config.artifacts,
      browserCall: config.browser
        ? browserControlClient(environment)
        : undefined,
      // The person's other devices, through the same endpoint and grant: this worker's own environment has neither.
      deviceCall: config.browser && !config.browser.browserOnly
        ? deviceControlClient(environment)
        : undefined,
      previewEnvironment: config.browser?.browserOnly ? {} : environment,
      // On a person's Linux desktop the video helper records the task's windows.
      recordingDesktop: linuxDesktop(),
      // A cloud machine's task started with no desktop: the host starts one at its first computer use.
      ...(config.nativeOnDemand && { wantBackend: askHostForNative }),
    }
  )
  transport = serveHandedControlSession(session, {
    descriptor,
    listener,
    journal: config.journal,
    task: config.taskId,
    onStop: () => {
      void stop()
    },
  })
  if (!stopping && process.connected) process.send?.({ kind: "ready" })
}

function stop(): Promise<void> {
  return (stopping ??= (async () => {
    const deadline = setTimeout(() => process.exit(1), 15_000)
    try {
      await transport?.close()
    } finally {
      if (ownedDirectory)
        await rm(ownedDirectory, { recursive: true, force: true })
      clearTimeout(deadline)
      if (process.connected) process.disconnect()
    }
  })())
}

process.on("message", (raw, handle) => {
  const message = DesktopSessionMessageSchema.safeParse(raw)
  if (!message.success) {
    void stop()
    return
  }
  const { data } = message
  if (data.kind === "stop") {
    void stop()
    return
  }
  if (data.kind === "connection") {
    if (handle instanceof Socket) transport?.accept(handle)
    return
  }
  if (data.kind === "native-answer") {
    nativeAsked.get(data.id)?.(data.answer)
    nativeAsked.delete(data.id)
    return
  }
  if (transport || stopping) return
  if (data.relay) {
    // Windows: no listener can be handed here, so this worker listens on a pipe of its own that only the host, which
    // drew its secret, connects to, relaying each connection it accepted.
    const relay = data.relay
    const own = createServer({ pauseOnConnect: true })
    requireProof(own, () => relay.proof)
    own.once("error", () => {
      if (process.connected) process.send?.({ kind: "failed" }, () => {})
      process.exitCode = 1
      void stop()
    })
    own.listen(relay.pipe, () => {
      if (stopping) {
        own.close()
        return
      }
      void restrictPipes([relay.pipe])
      try {
        bind(data.config, data.descriptor, data.directory, own)
      } catch {
        own.close()
        if (process.connected) process.send?.({ kind: "failed" }, () => {})
        process.exitCode = 1
        void stop()
      }
    })
    return
  }
  if (!(handle instanceof Server)) return
  try {
    bind(data.config, data.descriptor, data.directory, handle)
  } catch {
    handle.close()
    if (process.connected) process.send?.({ kind: "failed" }, () => {})
    process.exitCode = 1
    void stop()
  }
})
process.once("disconnect", () => {
  void stop()
})
process.once("SIGTERM", () => {
  void stop()
})
process.once("SIGINT", () => {
  void stop()
})
void controlSessionBuild().then(
  (build) => { if (!stopping && process.connected) process.send?.({ kind: "loaded", build }) },
  () => {
    process.exitCode = 1
    void stop()
  }
)
