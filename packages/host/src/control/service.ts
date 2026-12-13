import { randomBytes } from "node:crypto"
import { createServer, type IncomingMessage } from "node:http"
import { z } from "zod"
import { configuredListenPort } from "../base/listen-port.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import type { ControlPreviews } from "./previews.js"
import type { NativePointers } from "./native-pointers.js"
import type { NativeDrives } from "./native-drives.js"
import {
  ComputerObservationSchema,
  NativePointRequestSchema,
  NativeDriveRequestSchema,
  ControlImageSchema,
  BrowserTargetSchema,
  BrowserCommandSchema,
  BrowserFault,
} from "@mako/control-runtime/contracts"
import { BrowserService } from "@mako/control-runtime/browser"

export interface ControlCredentials {
  url: string
  token: string
}
interface Scope {
  conversationId: string
  bindingId: string
  previewSession: symbol
  remote?: () => void
  expiresAt: number
}
async function body(
  request: IncomingMessage,
  limit = 256 * 1024
): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > limit) throw new Error("Control request is too large")
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/** The person's other devices, for a Thread's control session (`RemoteControl`). */
export interface DeviceRoutes {
  devices(): Promise<JsonValue>
  device(conversationId: string, name: string, command: JsonObject, signal: AbortSignal): Promise<JsonValue>
}

const PreviewVisitSchema = z.lazy(() => z.string().uuid().optional())
const DeviceBodySchema = z.lazy(() => z.object({ device: z.string().min(1).max(200), command: z.record(z.string(), z.json()) }))

export async function startControlService(
  browser: BrowserService,
  authorize: (conversationId: string, bindingId: string) => void,
  previews?: ControlPreviews,
  devices?: DeviceRoutes,
  /** The agent's pointer in apps' windows, which a native action waits for while someone watches. */
  nativePointers?: NativePointers,
  /** The windows agents drive on the person's screen, and whether the person let them go on. */
  nativeDrives?: NativeDrives
) {
  const scopes = new Map<string, Scope>()
  const latestControlToken = new Map<string, string>()
  const inFlight = new Map<string, Set<AbortController>>()
  const refreshLatest = (bindingId: string): boolean => {
    const remaining = [...scopes]
      .reverse()
      .find(([, scope]) => scope.bindingId === bindingId)
    if (remaining) {
      latestControlToken.set(bindingId, remaining[0])
      return true
    }
    latestControlToken.delete(bindingId)
    return false
  }
  const assertScope = (token: string, scope: Scope): void => {
    if (scopes.get(token) !== scope || scope.expiresAt < Date.now())
      throw new Error(
        "This Mako control grant is no longer active. Resume the task in Mako."
      )
    if (scope.remote) scope.remote()
    else authorize(scope.conversationId, scope.bindingId)
  }
  const server = createServer((request, response) => {
    const abort = new AbortController()
    response.once("close", () => abort.abort())
    let requestToken: string | undefined
    void (async () => {
      if (
        request.method !== "POST" ||
        ![
          "/browser",
          "/browser/release-owner",
          "/computer-observation",
          "/computer-pointer",
          "/computer-drive",
          "/devices",
          "/device",
        ].includes(request.url ?? "") ||
        request.headers.origin
      ) {
        response.writeHead(403).end()
        return
      }
      const token = request.headers.authorization?.replace(/^Bearer /, "")
      const scope = token ? scopes.get(token) : undefined
      if (!token || !scope || scope.expiresAt < Date.now()) {
        response.writeHead(401).end()
        return
      }
      if (scope.remote && request.url !== "/browser" && request.url !== "/browser/release-owner") {
        response.writeHead(403).end()
        return
      }
      requestToken = token
      const running = inFlight.get(token) ?? new Set<AbortController>()
      running.add(abort)
      inFlight.set(token, running)
      assertScope(token, scope)
      if (request.url === "/browser/release-owner") {
        const isLatest =
          latestControlToken.get(scope.bindingId) === token
        scopes.delete(token)
        const hasReplacement = refreshLatest(scope.bindingId)
        const value = isLatest && !hasReplacement
          ? await browser.releaseOwner(scope.bindingId)
          : { released: 0, closed: 0 }
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, value }))
        return
      }
      if (request.url === "/devices" || request.url === "/device") {
        if (!devices) throw new Error("Your other devices are reached once this device is signed in to your account.")
        const text = await body(request, 24 * 1024 * 1024)
        assertScope(token, scope)
        const value = request.url === "/devices"
          ? await devices.devices()
          : await (async () => {
            const asked = DeviceBodySchema.parse(JSON.parse(text))
            return devices.device(scope.conversationId, asked.device, asked.command, abort.signal)
          })()
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value }))
        return
      }
      if (request.url === "/computer-pointer") {
        const point = NativePointRequestSchema.parse(JSON.parse(await body(request, 16 * 1024)))
        assertScope(token, scope)
        const value = nativePointers
          ? await nativePointers.point(scope.conversationId, point, () => assertScope(token, scope))
          : { heldMs: 0 }
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value }))
        return
      }
      if (request.url === "/computer-drive") {
        const drive = NativeDriveRequestSchema.parse(JSON.parse(await body(request, 4 * 1024)))
        assertScope(token, scope)
        const value = !nativeDrives
          ? { state: "active" }
          : request.headers["x-mako-drive"] === "check"
            ? nativeDrives.check(scope.conversationId)
            : nativeDrives.drive(scope.conversationId, drive, () => assertScope(token, scope))
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, value }))
        return
      }
      if (request.url === "/computer-observation") {
        const visit = PreviewVisitSchema.parse(request.headers["x-mako-preview-visit"])
        const observation = ComputerObservationSchema.parse(
          JSON.parse(await body(request, 9 * 1024 * 1024))
        )
        assertScope(token, scope)
        previews?.observe(
          {
            conversationId: scope.conversationId,
            kind: "computer",
            operation: observation.operation,
            target: observation.target,
            status: observation.status,
          },
          observation.image,
          observation.window ? { window: observation.window, owner: scope.bindingId, session: scope.previewSession, visit } : false
        )
        if (observation.window)
          previews?.computerTarget(
            scope.conversationId,
            observation.window,
            () => assertScope(token, scope), scope.bindingId, scope.previewSession, visit
          )
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: true, value: null }))
        return
      }
      const command = BrowserCommandSchema.parse(
        JSON.parse(await body(request))
      )
      assertScope(token, scope)
      const target =
        "target" in command
          ? `${command.target.browser}:${command.target.tab}`
          : "browser" in command
            ? command.browser ?? "Preferred browser"
            : "Browser"
      const tracksActivity = !scope.remote && ![
        "status",
        "tabs",
        "events",
        "connect",
        "attach",
        "release",
      ].includes(command.action)
      const sourceId = tracksActivity ? previews?.observe({
        conversationId: scope.conversationId,
        kind: "browser",
        operation: command.action,
        target,
        status: "running",
      }, undefined, "target" in command ? { tab: command.target, owner: scope.bindingId, session: scope.previewSession } : false) : undefined
      // An earlier command can finish after the agent has left and even returned to that tab.
      const current = () => sourceId && previews?.isCurrent(scope.conversationId, sourceId)
      const value = await browser
        .execute(scope.bindingId, command, abort.signal, () => {
          assertScope(token, scope)
        })
        .catch((error) => {
          if (current())
            previews?.observe({
              conversationId: scope.conversationId,
              kind: "browser",
              operation: command.action,
              target,
              status: "error",
            })
          throw error
        })
      if (command.action === "release") previews?.closed(scope.conversationId, command.target)
      if (current()) {
        const bound =
          "target" in command
            ? command.target
            : BrowserTargetSchema.safeParse(value).data
        previews?.observe(
          {
            conversationId: scope.conversationId,
            kind: "browser",
            operation: command.action,
            target: bound ? `${bound.browser}:${bound.tab}` : target,
            status: "observed",
          },
          command.action === "screenshot"
            ? ControlImageSchema.safeParse(value).data
            : undefined,
          bound ? { tab: bound, owner: scope.bindingId, session: scope.previewSession } : false
        )
        if (command.action === "close" && "target" in command)
          previews?.closed(scope.conversationId, command.target)
        else if (bound)
          previews?.browserTarget(scope.conversationId, bound, () =>
            assertScope(token, scope), scope.bindingId, scope.previewSession
          )
      }
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ok: true, value }))
    })()
      .catch((error) => {
        if (response.destroyed) return
        const fault =
          error instanceof BrowserFault
            ? error.detail
            : {
                code: "invalid-request",
                message:
                  error instanceof Error
                    ? error.message
                    : "Control request failed",
                outcome: "not-dispatched",
              }
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ ok: false, fault }))
      })
      .finally(() => {
        if (!requestToken) return
        const running = inFlight.get(requestToken)
        running?.delete(abort)
        if (!running?.size) inFlight.delete(requestToken)
      })
  })
  server.requestTimeout = 70_000
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(configuredListenPort("MAKO_RUNTIME_CONTROL_PORT"), "127.0.0.1", resolve)
  })
  const { port } = z.object({ port: z.number() }).parse(server.address())
  function issue(conversationId: string, bindingId: string, remote?: () => void): ControlCredentials {
    for (const [token, scope] of scopes)
      if (scope.expiresAt < Date.now()) {
        scopes.delete(token)
        if (latestControlToken.get(scope.bindingId) === token)
          refreshLatest(scope.bindingId)
      }
    const token = randomBytes(32).toString("base64url")
    scopes.set(token, {
      conversationId,
      bindingId,
      remote,
      previewSession: Symbol(),
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    })
    latestControlToken.set(bindingId, token)
    return { url: `http://127.0.0.1:${port}/browser`, token }
  }
  return {
    mint(conversationId: string, bindingId: string) {
      return issue(conversationId, bindingId)
    },
    /** The receiving worker may use this browser only. It cannot relay another device call. */
    remoteBrowser(bindingId: string, check: () => void) {
      check()
      return { ...issue(bindingId, bindingId, check), browserOnly: true as const }
    },
    async revoke(conversationId: string, bindingId: string): Promise<void> {
      let removedLatest = false
      for (const [token, scope] of scopes) {
        if (
          scope.conversationId !== conversationId ||
          scope.bindingId !== bindingId
        )
          continue
        scopes.delete(token)
        for (const controller of inFlight.get(token) ?? [])
          controller.abort()
        inFlight.delete(token)
        if (latestControlToken.get(bindingId) === token)
          removedLatest = true
      }
      const hasReplacement = refreshLatest(bindingId)
      if (removedLatest && !hasReplacement) {
        previews?.revoked(conversationId, bindingId)
        nativePointers?.leave(conversationId)
        nativeDrives?.leave(conversationId)
        await browser.releaseOwner(bindingId)
      }
    },
    close() {
      for (const controllers of inFlight.values())
        for (const controller of controllers) controller.abort()
      inFlight.clear()
      scopes.clear()
      latestControlToken.clear()
      server.closeAllConnections()
      server.close()
      previews?.close()
      nativePointers?.close()
      nativeDrives?.close()
      browser.close()
    },
  }
}
