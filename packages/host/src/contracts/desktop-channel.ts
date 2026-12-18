import { z } from "zod"
import { ControlImageSchema, PersonInputSchema } from "@mako/control-runtime/preview-contracts"
import { UpdateStateSchema } from "./automations-usage-updates.js"
import { ControlVideoBoxSchema } from "./control-video.js"
import { LiveVideoFrameEventSchema, LiveVideoFrameSchema, LiveVideoOpenSchema, LiveVideoOpenedSchema, LiveVideoSessionSchema } from "./live-video.js"

/**
 * How long a shutdown is held for its handoff: the desktop app delays the shutdown while the host answers
 * (`machineLeaving`), and the host's own stop waits for what's still under way as long again at most. Here, on the
 * channel between the two, rather than beside the handoffs (`cloud-threads.ts`): the desktop's main process reads it
 * without loading the cloud's contracts.
 */
export const SHUTDOWN_HOLD_MS = 10_000

/**
 * What a host asks the desktop app on `POST /desktop`, its private socket's
 * one duplex route: the work only Electron's main process can do, which a
 * host under Node can't. The desktop streams its frames in the request body;
 * the host streams its asks in the response. Browser gateways never forward
 * the route (`web-dev-proxy.mjs`), and the cloud gateway calls the host in
 * process, so only an Electron process on this machine reaches it.
 */
export const DESKTOP_PATH = "/desktop"

/**
 * Who answers on the channel, sent as a request header because the host
 * admits or refuses a desktop before reading anything it sends.
 *
 *   - `desktop`: the app a person opened.
 *   - `agent-views`: an Electron process the host started, with no Dock icon
 *     and no window of its own, only to make the desk windows agents drive
 *     while no desktop is open (`agent-views.ts`). It gives the channel up to
 *     a desktop that opens.
 */
export const DESKTOP_ROLE_HEADER = "x-mako-desktop-role"
export const DesktopRoleSchema = z.enum(["desktop", "agent-views"])
export type DesktopRole = z.infer<typeof DesktopRoleSchema>

/** Set by the host that starts Mako's desktop executable as the agent views app. */
export const AGENT_VIEWS_ENV = "MAKO_AGENT_VIEWS"

/** The largest line either side sends: a page's screenshot or eighty window thumbnails. */
export const DESKTOP_LINE_LIMIT = 64 * 1024 * 1024

const JsonObjectSchema = z.lazy(() => z.record(z.string(), z.json()))
const PageIdSchema = z.string().min(1).max(100)

const PermissionsSchema = z.lazy(() => z.object({
  supported: z.boolean(),
  persistentAcrossUpdates: z.boolean(),
  accessibility: z.boolean(),
  screenRecording: z.enum(["not-determined", "denied", "restricted", "granted", "unknown"]),
}))

const NoParams = z.lazy(() => z.object({}).strict())

/** What the native prompt for a device grant says: who asks, from where, what for, and the Apex it may stand for. */
export const DeviceGrantPromptSchema = z.lazy(() => z.object({
  device: z.string().max(200),
  label: z.string().max(200),
  from: z.enum(["cloud", "device"]),
  place: z.string().max(200),
  needs: z.string().max(200),
  apex: z.string().max(200).optional(),
  verified: z.boolean(),
}).strict())
export type DeviceGrantPrompt = z.infer<typeof DeviceGrantPromptSchema>

/**
 * The agent's pointer on the person's screen (`agent-pointer-electron.ts`): one move of a Thread's pointer, `x` and
 * `y` in the window's points and `screen` the window's frame, or the pointer leaving as the Thread's turn ends.
 */
export const ScreenPointerSchema = z.lazy(() => {
  const rect = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() })
  const id = z.string().max(1024)
  return z.union([
    z.object({ conversationId: id, at: z.number(), x: z.number(), y: z.number(), pressed: z.boolean(), glideMs: z.number().min(0).max(10_000), width: z.number().positive(), height: z.number().positive(), screen: rect }).strict(),
    z.object({ conversationId: id, leave: z.literal(true) }).strict(),
  ])
})
export type ScreenPointer = z.infer<typeof ScreenPointerSchema>

/**
 * An app window an agent drives on the person's screen (`agent-drive-electron.ts`): the desktop draws a glow around it
 * and a bar with Stop, and Resume while `paused`. `acted` says an input is about to land, for the glow's brief lift.
 * Or the drive leaving: the Thread's turn ended, the person pressed Stop, or the agent has sent no input for a while.
 */
export const ScreenDriveSchema = z.lazy(() => {
  const id = z.string().max(1024)
  return z.union([
    z.object({ conversationId: id, pid: z.number().int().positive(), windowId: z.number().int().positive(), state: z.enum(["active", "paused"]), acted: z.boolean() }).strict(),
    z.object({ conversationId: id, leave: z.literal(true) }).strict(),
  ])
})
export type ScreenDrive = z.infer<typeof ScreenDriveSchema>

/**
 * What the person did about a drive, from the desktop: took over with their own input (a press or a scroll in the
 * window, a key while its app is in front, Escape anywhere), or pressed Stop or Resume on its bar.
 */
export const DesktopDriveFrameSchema = z.union([
  z.object({ kind: z.literal("drive"), conversationId: z.string().max(1024), event: z.literal("person"), input: PersonInputSchema }).strict(),
  z.object({ kind: z.literal("drive"), conversationId: z.string().max(1024), event: z.enum(["stop", "resume"]) }).strict(),
])
export type DesktopDriveFrame = z.infer<typeof DesktopDriveFrameSchema>

export const DESKTOP_METHODS = [
  "computer-permissions",
  "computer-permissions-request",
  "window-thumbnails",
  "window-source",
  "window-icon",
  "desk-page-create",
  "desk-page-send",
  "desk-page-destroy",
  "update-check",
  "update-install",
  "live-video-open",
  "live-video-frame",
  "live-video-key",
  "live-video-rate",
  "live-video-resize",
  "live-video-close",
  "device-grant-request",
  "agent-pointer",
  "agent-drive",
] as const
export type DesktopMethod = (typeof DESKTOP_METHODS)[number]

/** What the agent views app answers: the desk windows, nothing about the person's Mac. */
export const DESK_PAGE_METHODS = ["desk-page-create", "desk-page-send", "desk-page-destroy"] as const satisfies readonly DesktopMethod[]

/** Each method's parameters and answer. */
export const DESKTOP_CALLS = {
  /** macOS's privacy settings for Mako, as the desktop's Electron reads them. */
  "computer-permissions": { params: NoParams, result: PermissionsSchema },
  /** Ask macOS for the next missing grant, in front of the desktop's window. */
  "computer-permissions-request": { params: NoParams, result: PermissionsSchema },
  /** Every window's thumbnail and app icon, for the app shot picker. */
  "window-thumbnails": {
    params: NoParams,
    result: z.array(z.object({
      windowId: z.number().int(),
      name: z.string().max(1000),
      thumbnail: ControlImageSchema.optional(),
      icon: ControlImageSchema.optional(),
    })).max(2000),
  },
  /** The capture source for one window's live preview. */
  "window-source": { params: z.object({ windowId: z.number().int().positive() }).strict(), result: z.string().max(200).nullable() },
  /** One window's app icon, for an Appshot's chip, without drawing every window. */
  "window-icon": { params: z.object({ windowId: z.number().int().positive() }).strict(), result: ControlImageSchema.nullable() },
  /** A hidden desk window for agents to drive, made by the desktop. */
  "desk-page-create": {
    params: z.object({ previewId: z.string().min(1).max(200) }).strict(),
    result: z.object({ page: PageIdSchema, url: z.string(), title: z.string() }),
  },
  /** One Chrome DevTools Protocol command to that window. */
  "desk-page-send": {
    params: z.object({ page: PageIdSchema, method: z.string().min(1).max(200), params: JsonObjectSchema }).strict(),
    result: JsonObjectSchema,
  },
  "desk-page-destroy": { params: z.object({ page: PageIdSchema }).strict(), result: z.null() },
  /** Look for an update now; the answer is where the updater is once the check started. */
  "update-check": { params: NoParams, result: UpdateStateSchema },
  /**
   * Install the downloaded update. The desktop answers first, then quits into
   * the installer and comes back on the new version; the host has already
   * stopped its work and is leaving.
   */
  "update-install": { params: NoParams, result: z.null() },
  /** Start one live video encode; answered once its encoder is configured or its capture runs. */
  "live-video-open": { params: LiveVideoOpenSchema, result: LiveVideoOpenedSchema },
  /** One picture of a `frames` session; answered once it's in the encoder, or held for it. */
  "live-video-frame": { params: LiveVideoFrameSchema, result: z.null() },
  /** The session's next unit, or the picture it shows now if nothing changes, comes as a key unit. */
  "live-video-key": { params: z.object({ session: LiveVideoSessionSchema }).strict(), result: z.null() },
  /** The bits a second the session's viewers take now: its encoder keeps under it from its next unit. */
  "live-video-rate": { params: z.object({ session: LiveVideoSessionSchema, bitrate: z.number().int().min(50_000).max(50_000_000) }).strict(), result: z.null() },
  "live-video-resize": { params: z.object({ session: LiveVideoSessionSchema, box: ControlVideoBoxSchema.nullable() }).strict(), result: z.null() },
  "live-video-close": { params: z.object({ session: LiveVideoSessionSchema }).strict(), result: z.null() },
  /**
   * The person's one answer to a Thread elsewhere's first use of this device (`DeviceTrustHost`), as a native dialog
   * in front of every window: for this Thread, for its Apex and its Fins for 30 days (`apex` when it has one), or no.
   * `dismissed` when the dialog went without an answer.
   */
  "device-grant-request": { params: DeviceGrantPromptSchema, result: z.enum(["thread", "apex", "deny", "dismissed"]) },
  /** A move of the agent's pointer, answered with whether the person's screen draws it; or its leaving. */
  "agent-pointer": { params: ScreenPointerSchema, result: z.boolean() },
  /** An app window an agent drives, answered with whether the person's screen shows it; or the drive leaving. */
  "agent-drive": { params: ScreenDriveSchema, result: z.boolean() },
} as const satisfies Record<DesktopMethod, { params: z.ZodType; result: z.ZodType }>

export type DesktopParams<Method extends DesktopMethod> = z.infer<(typeof DESKTOP_CALLS)[Method]["params"]>
export type DesktopResult<Method extends DesktopMethod> = z.infer<(typeof DESKTOP_CALLS)[Method]["result"]>

/** Host to desktop. */
export const DesktopAskSchema = z.lazy(() => z.object({
  kind: z.literal("ask"),
  id: z.number().int().positive(),
  method: z.enum(DESKTOP_METHODS),
  params: z.json(),
}))
export type DesktopAsk = z.infer<typeof DesktopAskSchema>

/**
 * Desktop to host: who answers, each answer, what the desk windows it made
 * say on their own, where its updater is, sent after the hello and on
 * every change, what the person did about a window an agent drives, and the
 * units of the live video it encodes.
 */
export const DesktopFrameSchema = z.lazy(() => z.union([
  z.object({ kind: z.literal("hello"), pid: z.number().int(), methods: z.array(z.string().max(100)).max(64) }),
  z.object({ kind: z.literal("reply"), id: z.number().int().positive(), ok: z.literal(true), value: z.json() }),
  z.object({ kind: z.literal("reply"), id: z.number().int().positive(), ok: z.literal(false), error: z.string().max(4000) }),
  z.object({ kind: z.literal("page"), page: PageIdSchema, message: z.object({ method: z.string().max(200), params: JsonObjectSchema }) }),
  z.object({ kind: z.literal("page"), page: PageIdSchema, state: z.object({ url: z.string(), title: z.string() }) }),
  z.object({ kind: z.literal("page"), page: PageIdSchema, destroyed: z.literal(true) }),
  z.object({ kind: z.literal("update"), state: UpdateStateSchema }),
  ...DesktopDriveFrameSchema.options,
  ...LiveVideoFrameEventSchema.options,
]))
export type DesktopFrame = z.infer<typeof DesktopFrameSchema>

/** A line as one side reads it from the other, or nothing when it isn't one. */
export function readDesktopLine<Schema extends z.ZodType>(schema: Schema, line: string): z.infer<Schema> | undefined {
  try {
    return schema.parse(JSON.parse(line))
  } catch {
    return undefined
  }
}
