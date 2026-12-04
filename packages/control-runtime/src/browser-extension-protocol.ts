import { z } from "zod"

/** Wire compatibility, independent of release and registration file versions. */
export const BROWSER_EXTENSION_PROTOCOL = 1

/** The extension's answer for a session it no longer holds, as after Chrome detached its debugger; the host ends that binding. */
export const EXTENSION_SESSION_GONE = "The exact tab session is no longer owned by this client"

export const ExtensionFieldsSchema = z.lazy(() => z.record(z.string(), z.json()))
const fields = ExtensionFieldsSchema
export const ExtensionCommandSchema = z.lazy(() => z.object({
  id: z.number().int().positive(),
  method: z.string().max(200),
  params: fields.default({}),
  sessionId: z.string().max(200).optional(),
}))
export const ExtensionHostMessageSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("incompatible"), message: z.string().max(400) }),
  z.object({
    kind: z.literal("ready"),
    protocol: z.number().int().optional(),
    profileName: z.string().max(100).optional(),
  }),
  z.object({
    kind: z.literal("request"),
    client: z.string(),
    command: ExtensionCommandSchema,
  }),
  z.object({ kind: z.literal("disconnect"), client: z.string() }),
]))
export const ExtensionMessageSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("profile-name"),
    profileName: z.string().trim().min(1).max(100),
  }),
  z.object({
    kind: z.literal("hello"),
    protocol: z.number().int().optional(),
    extensionVersion: z.string().max(40).optional(),
    profileId: z.string().uuid(),
    profileName: z.string().trim().min(1).max(100).optional(),
    label: z.string().min(1).max(80),
    family: z.literal("chromium"),
    product: z.string().min(1).max(80),
  }),
  z.object({
    kind: z.literal("response"),
    client: z.string(),
    id: z.number().int(),
    result: fields,
  }),
  z.object({
    kind: z.literal("error"),
    client: z.string(),
    id: z.number().int(),
    message: z.string().max(4000),
  }),
  z.object({
    kind: z.literal("event"),
    client: z.string(),
    sessionId: z.string().optional(),
    method: z.string().max(200),
    params: fields,
  }),
]))
export const ExtensionRegistrationSchema = z.lazy(() => z.object({
  version: z.literal(1),
  extensionVersion: z.string().max(40).optional(),
  applicationPath: z.string().max(4096).optional(),
  profileDirectory: z.string().max(4096).optional(),
  profileName: z.string().min(1).max(100).optional(),
  product: z.string().min(1).max(80).optional(),
  id: z.string().max(100),
  name: z.string().max(100),
  endpoint: z.string().url(),
  pid: z.number().int().positive(),
}))
export type ExtensionCommand = z.infer<typeof ExtensionCommandSchema>
export type ExtensionMessage = z.infer<typeof ExtensionMessageSchema>
export type ExtensionHostMessage = z.infer<typeof ExtensionHostMessageSchema>

/** Native Messaging frames have a four-byte little-endian length prefix. */
export class NativeMessageDecoder {
  private readonly header = new Uint8Array(4)
  private headerSize = 0
  private body: Uint8Array | null = null
  private bodySize = 0
  private readonly limit: number
  constructor(limit: number) {
    this.limit = limit
  }
  push(chunk: Uint8Array): string[] {
    const frames: string[] = []
    let offset = 0
    while (offset < chunk.byteLength) {
      if (!this.body) {
        const count = Math.min(4 - this.headerSize, chunk.byteLength - offset)
        this.header.set(chunk.subarray(offset, offset + count), this.headerSize)
        this.headerSize += count
        offset += count
        if (this.headerSize < 4) continue
        const size = new DataView(this.header.buffer).getUint32(0, true)
        if (size < 1 || size > this.limit)
          throw new Error("Native message exceeds its size limit")
        this.body = new Uint8Array(size)
        this.bodySize = 0
      }
      const count = Math.min(
        this.body.byteLength - this.bodySize,
        chunk.byteLength - offset
      )
      this.body.set(chunk.subarray(offset, offset + count), this.bodySize)
      this.bodySize += count
      offset += count
      if (this.bodySize === this.body.byteLength) {
        frames.push(new TextDecoder("utf-8", { fatal: true }).decode(this.body))
        this.body = null
        this.headerSize = 0
      }
    }
    return frames
  }
}

/**
 * The native host's own commands, never passed to the browser: send a tab's screencast frames (`Page.screencastFrame`
 * of the CDP session `sessionId`) to the host's frame server as well, as `stream`, and stop. A browser reached any
 * other way refuses them as unknown methods, which is how the host tells a transport that can't.
 */
export const TAP_SCREENCAST = "Mako.tapScreencast"
export const UNTAP_SCREENCAST = "Mako.untapScreencast"
export const ScreencastTapSchema = z.lazy(() => z.object({
  sessionId: z.string().min(1).max(200),
  socket: z.string().min(1).max(1024),
  stream: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
}).strict())
export const ScreencastUntapSchema = z.lazy(() => z.object({
  sessionId: z.string().min(1).max(200),
  stream: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
}).strict())
