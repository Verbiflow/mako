import {
  BROWSER_EXTENSION_PROTOCOL,
  ExtensionCommandSchema,
  ScreencastTapSchema,
  ScreencastUntapSchema,
  TAP_SCREENCAST,
  UNTAP_SCREENCAST,
  ExtensionRegistrationSchema,
  ExtensionMessageSchema,
  NativeMessageDecoder,
  type ExtensionHostMessage,
  type ExtensionMessage,
} from "@mako/control-runtime/extension"
import { nativeBrowserApplication } from "./browser-application.js"
import {
  singleBrowserProfile,
  browserProfileName,
} from "@mako/control-runtime/desktop"
import { z } from "zod"
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http"
import { FRAME_KEY_HEADER, encodeFrameRecord } from "@mako/control-runtime/preview-contracts"
import { randomBytes, randomUUID } from "node:crypto"
import { mkdir, chmod, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { WebSocketServer, type WebSocket } from "ws"

interface BrowserClient {
  socket: WebSocket
  pending: Set<number>
  /** The CDP sessions whose screencast frames also go to the host's frame server, by session. */
  taps: Map<string, ScreencastTap>
}

interface ScreencastTap {
  stream: string
  request: ClientRequest
}

/** Frames waiting in a tap's socket past this are dropped: a viewer wants the newest, not a queue. */
const TAP_BACKLOG = 1024 * 1024

const ScreencastFrameSchema = z.object({
  data: z.string().max(12_000_000),
  metadata: z.object({ timestamp: z.number().finite().optional() }).loose(),
}).loose()

/** The frame server's stream for a CDP session, open until the host stops it, the server ends it, or its client goes. */
function openTap(taps: Map<string, ScreencastTap>, sessionId: string, sink: { socket: string; stream: string; key: string }) {
  taps.get(sessionId)?.request.destroy()
  const request = httpRequest({
    socketPath: sink.socket,
    method: "POST",
    path: `/in/${sink.stream}`,
    headers: { [FRAME_KEY_HEADER]: sink.key, "content-type": "application/octet-stream" },
  })
  const tap = { stream: sink.stream, request }
  const ended = () => {
    if (taps.get(sessionId) === tap) taps.delete(sessionId)
  }
  request.once("error", ended)
  request.once("close", ended)
  request.once("response", (response) => {
    response.resume()
    request.destroy()
  })
  request.flushHeaders()
  taps.set(sessionId, tap)
}

/** A screencast frame of a tapped session, to its stream; dropped while the stream holds a backlog. */
function tapFrame(tap: ScreencastTap, frame: z.infer<typeof ScreencastFrameSchema>) {
  if (tap.request.writableLength > TAP_BACKLOG || tap.request.destroyed) return
  const capturedAt = frame.metadata.timestamp === undefined ? Date.now() : frame.metadata.timestamp * 1000
  const jpeg = Buffer.from(frame.data, "base64")
  try {
    tap.request.write(encodeFrameRecord(capturedAt, jpeg))
  } catch {
    tap.request.destroy()
  }
}

/** Chrome launches this through Native Messaging. It never opens a Chrome debugging socket. */
export async function startBrowserNativeHost(
  root: string,
  input: Readable,
  output: Writable
) {
  const clients = new Map<string, BrowserClient>()
  const decoder = new NativeMessageDecoder(32 * 1024 * 1024)
  let server: WebSocketServer | undefined
  let registration: string | undefined
  let endpoint: string | undefined
  let stopping = false
  let greeted = false
  let updateProfile: ((name: string) => Promise<void>) | undefined
  let profileUpdates: Promise<void> = Promise.resolve()
  let resolveHello: (
    hello: Extract<ExtensionMessage, { kind: "hello" }>
  ) => void = () => {}
  let rejectHello: (error: Error) => void = () => {}
  const hello = new Promise<Extract<ExtensionMessage, { kind: "hello" }>>(
    (resolve, reject) => {
      resolveHello = resolve
      rejectHello = reject
    }
  )
  const greetingTimeout = setTimeout(
    () =>
      rejectHello(new Error("Browser extension did not identify its profile")),
    5000
  )

  function send(message: ExtensionHostMessage): void {
    if (stopping) return
    const body = Buffer.from(JSON.stringify(message))
    if (
      body.byteLength > 1024 * 1024 ||
      output.writableLength > 2 * 1024 * 1024
    ) {
      void close()
      return
    }
    const header = Buffer.alloc(4)
    header.writeUInt32LE(body.byteLength)
    output.write(header)
    output.write(body)
  }

  async function close(): Promise<void> {
    if (stopping) return
    stopping = true
    clearTimeout(greetingTimeout)
    rejectHello(new Error("Browser extension disconnected"))
    for (const client of clients.values()) client.socket.terminate()
    clients.clear()
    server?.close()
    await profileUpdates
    if (registration) {
      const value = await readFile(registration, "utf8").catch(() => "")
      if (endpoint && value.includes(endpoint))
        await rm(registration, { force: true })
    }
  }

  input.on("data", (chunk: Buffer) => {
    try {
      for (const frame of decoder.push(chunk)) {
        const message = ExtensionMessageSchema.parse(JSON.parse(frame))
        if (message.kind === "hello") {
          if (greeted) throw new Error("Duplicate browser registration")
          if (message.protocol !== BROWSER_EXTENSION_PROTOCOL) {
            send({
              kind: "incompatible",
              message:
                "Mako and its browser extension need matching updates. Update both, then reconnect; no browser actions were accepted.",
            })
            throw new Error("Incompatible browser extension protocol")
          }
          greeted = true
          resolveHello(message)
          continue
        }
        if (!greeted) throw new Error("Missing browser registration")
        if (message.kind === "profile-name") {
          profileUpdates = profileUpdates
            .then(async () => {
              if (!stopping) await updateProfile?.(message.profileName)
            })
            .catch(() => {
              void close()
            })
          continue
        }
        const client = clients.get(message.client)
        if (!client) continue
        if (client.socket.bufferedAmount > 32 * 1024 * 1024) {
          client.socket.terminate()
          continue
        }
        if (message.kind === "event") {
          if (message.method === "Page.screencastFrame" && message.sessionId !== undefined) {
            const tap = client.taps.get(message.sessionId)
            const frame = tap && ScreencastFrameSchema.safeParse(message.params)
            if (tap && frame?.success) tapFrame(tap, frame.data)
          }
          client.socket.send(
            JSON.stringify({
              sessionId: message.sessionId,
              method: message.method,
              params: message.params,
            })
          )
        } else if (client.pending.delete(message.id)) {
          client.socket.send(
            JSON.stringify(
              message.kind === "response"
                ? { id: message.id, result: message.result }
                : {
                    id: message.id,
                    error: { code: -32000, message: message.message },
                  }
            )
          )
        }
      }
    } catch {
      void close()
    }
  })
  input.once("end", () => void close())
  input.once("error", () => void close())
  output.once("error", () => void close())

  try {
    const profile = await hello
    clearTimeout(greetingTimeout)
    await mkdir(root, { recursive: true, mode: 0o700 })
    await chmod(root, 0o700)
    if (stopping) throw new Error("Browser extension disconnected")
    const secret = randomBytes(32).toString("base64url")
    server = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
      verifyClient: ({ req }: { req: IncomingMessage }) =>
        !req.headers.origin &&
        req.url === `/mako-browser/${secret}` &&
        clients.size < 16,
    })
    server.on("connection", (socket) => {
      const client = randomUUID()
      const pending = new Set<number>()
      const taps = new Map<string, ScreencastTap>()
      clients.set(client, { socket, pending, taps })
      socket.on("message", (data) => {
        try {
          const command = ExtensionCommandSchema.parse(
            JSON.parse(data.toString())
          )
          // This host's own commands: answered here, never passed to the browser.
          if (command.method === TAP_SCREENCAST || command.method === UNTAP_SCREENCAST) {
            if (command.method === TAP_SCREENCAST) {
              const sink = ScreencastTapSchema.parse(command.params)
              openTap(taps, sink.sessionId, sink)
            } else {
              const untap = ScreencastUntapSchema.parse(command.params)
              const tap = taps.get(untap.sessionId)
              if (tap?.stream === untap.stream) {
                taps.delete(untap.sessionId)
                tap.request.end()
              }
            }
            socket.send(JSON.stringify({ id: command.id, result: {} }))
            return
          }
          if (pending.size >= 128 || pending.has(command.id))
            throw new Error("Browser client request limit exceeded")
          pending.add(command.id)
          send({ kind: "request", client, command })
        } catch {
          socket.terminate()
        }
      })
      socket.on("error", () => socket.terminate())
      socket.once("close", () => {
        for (const tap of taps.values()) tap.request.destroy()
        taps.clear()
        clients.delete(client)
        send({ kind: "disconnect", client })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server?.once("listening", resolve)
      server?.once("error", reject)
    })
    const address = z
      .object({ port: z.number().int().positive() })
      .parse(server.address())
    endpoint = `ws://127.0.0.1:${address.port}/mako-browser/${secret}`
    const id = `${profile.family}:${profile.profileId}`
    const product = z
      .string()
      .min(1)
      .max(80)
      .safeParse(process.env.MAKO_BROWSER_PRODUCT)
    const browserProduct = product.success ? product.data : profile.product
    const profileDirectory = process.env.MAKO_BROWSER_ROOT
      ? await singleBrowserProfile(process.env.MAKO_BROWSER_ROOT)
      : undefined
    const profileName =
      profile.profileName ??
      (profileDirectory
        ? await browserProfileName(profileDirectory)
        : undefined)
    const name = (
      profileName ? `${browserProduct} · ${profileName}` : browserProduct
    ).slice(0, 100)
    registration = join(root, `${profile.family}-${profile.profileId}.json`)
    const temporary = `${registration}.${process.pid}.tmp`
    await writeFile(
      temporary,
      JSON.stringify({
        version: 1,
        extensionVersion: profile.extensionVersion,
        applicationPath: await nativeBrowserApplication(),
        product: browserProduct,
        profileDirectory: profile.profileName ? undefined : profileDirectory,
        profileName,
        id,
        name,
        endpoint,
        pid: process.pid,
      }),
      { mode: 0o600, flag: "wx" }
    )
    await rename(temporary, registration)
    if (stopping) throw new Error("Browser extension disconnected")
    const registrationPath = registration
    updateProfile = async (profileName) => {
      const metadata = ExtensionRegistrationSchema.parse(
        JSON.parse(await readFile(registrationPath, "utf8"))
      )
      const temporary = `${registrationPath}.${randomUUID()}.tmp`
      try {
        await writeFile(
          temporary,
          JSON.stringify({
            ...metadata,
            profileName,
            profileDirectory: undefined,
            name: `${browserProduct} · ${profileName}`.slice(0, 100),
          }),
          { mode: 0o600, flag: "wx" }
        )
        await rename(temporary, registrationPath)
        send({
          kind: "ready",
          protocol: BROWSER_EXTENSION_PROTOCOL,
          profileName,
        })
      } finally {
        await rm(temporary, { force: true })
      }
    }
    send({ kind: "ready", protocol: BROWSER_EXTENSION_PROTOCOL, profileName })
    return { close, registration }
  } catch (error) {
    await close()
    throw error
  }
}
