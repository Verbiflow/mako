import { CuLease } from "./cu-lease.js"
import { controlReplDocumentation, deviceHelp, recordingMotionHelp } from "./control-agent-docs.js"
import type { JsonObject, JsonValue } from "./json.js"
import {
  nativeCapture,
  nativeCapturePoint,
  type NativeCaptureGeometry,
} from "./native-capture.js"
import { ControlOperationSchema, NativeScreenshotOptionsSchema, operationLabel } from "@mako/control/control"
import { AppshotTargetSchema } from "./contracts/appshots.js"
import { captureAppshot, type AppshotRead } from "./native-appshot.js"
import { verifyForegroundInput } from "./computer-input-target.js"
import { ComputerObservationClient } from "./computer-observation-client.js"
import { NativePointerAnnouncer, NativePointerGeometry, nativePointVisible, VISIBILITY_LIMIT_MS } from "./native-pointer.js"
import { driveRefusal, NativeDriveGate, PERSON_FAULTS } from "./native-drive.js"
import type { NativeDriveRequest } from "./contracts/native-drive.js"
import { ListedWindowsSchema, placeChange, placeRefusalMessage, windowPlace, type WindowPlace } from "./window-place.js"
import { resolveDriverPaths } from "./computer-paths.js"
import {
  ControlProgramRequestSchema,
  ControlProgramRuntime,
  INLINE_IMAGE_COUNT,
  INLINE_TEXT_BUDGET,
  PROGRAM_TIME_LIMIT_MS,
  controlArtifactsDirectory,
  type ControlProgramOutput,
  type ControlProgramExecution,
} from "@mako/control/program"
import {
  actionReceipt,
  ElementSchema,
  BACKGROUND_INPUT_LADDER,
  elementLines,
  nativeRole,
  KEYBOARD_TOOLS,
  KEY_ROUTE_ADVICE,
  MAKO_ACTIONS,
  deliveredForeground,
  indexSnapshot,
  keyRouteAdvice,
  makoFlagNames,
  normalizeDriverSchema,
  programProperties,
  refusalFor,
  renderReference,
  signatureOf,
  summaryOf,
  toolResultData,
  toolResultError,
  withWindowKinds,
  windowCapabilities,
  withoutEscalationNudge,
  withoutMenuBar,
  type DriverTool,
  type SnapshotIndex,
} from "@mako/control/computer"
import {
  scopeControlNodes,
  NativeFocusChangeSchema,
  type NativeFocusChange,
  NativeSettlingSchema,
  type NativeSettling,
  ControlDispatchRequestSchema,
  ControlRawRequestSchema,
  ControlEventsRequestSchema,
  ControlObserveRequestSchema,
  ControlTargetSchema,
  ControlFault,
  controlInput,
  controlFaultData,
  ControlTargetsRequestSchema,
  controlLineRef,
  ControlObservationSchema,
  pageElementLines,
  planControlOperation,
  type ControlOperation,
  type ControlTarget,
  type PageTarget,
  type WindowControlTarget,
} from "@mako/control/control"
import { pageOutlineLines } from "@mako/control/browser"
import { browserActions, type BrowserCall } from "./browser-tools-runtime.js"
import { ProtocolReference } from "./browser-protocol-help.js"
import { CONTROL_HELP_TOPICS } from "./control-session-protocol.js"
import { browserControlClient } from "./browser-control-client.js"
import { deviceControlClient, type DeviceCall } from "./device-control-client.js"
import {
  type BrowserCommand,
  BrowserCommandSchema,
  browserCommandEffect,
  BrowserStateSchema,
  BrowserTargetSchema,
} from "./contracts/browser-control.js"
import {
  ComputerDriverExitedError,
  connectMcpComputerDriver,
  type ComputerDriverClient,
  type ComputerDriverConnector,
  type ComputerDriverProcess,
  type DriverSuperseded,
} from "./computer-driver-client.js"
import { connectBrokeredDriver, DriverNotDispatchedError, type BrokeredDriverEndpoint } from "./driver-broker-client.js"
import { execFile } from "./processes.js"

import { realpath } from "node:fs/promises"
import { createServer } from "node:net"
import { basename } from "node:path"
import {
  ControlImageSchema,
  type ControlImage,
} from "./contracts/control-preview.js"
import { HELPER_RECORDING_MAX_FPS, NativeRecordings, nativeRecordingRate } from "./native-recording.js"
import { RecordingOptionsSchema } from "@mako/control/control"
import { randomUUID } from "node:crypto"
import { readFile, stat, writeFile } from "node:fs/promises"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { desktopAskHint, linuxDesktop, nodePlatform, type LinuxDesktop } from "./platform.js"

export { BACKGROUND_INPUT_LADDER }

const DEFAULT_MAX_ELEMENTS = 300

const instructions = `Mako computer control is one program tool over a host-owned native driver. the internal driver test executor runs trusted async JavaScript in a local worker; its description carries the whole API, so write the first program from it. Await every call and return only what you need to decide the next step.

How to work: windows(pid) to pick the document window; view(target) to read it as one line per element; act('click', {element_token}, {postcondition: lines => lines.some(...)}) for a step whose intended result must be proved, since the compact delta and a provider-neutral receipt come back together; omit postcondition when a changed/unchanged observation is enough to decide. fill(element_token, text) writes a field without a keyboard and proves it by read-back; submit(element_token) performs Enter without a keyboard; route(intent, target) selects the strongest proven route for exact, text, control, page, pointer, keyboard, menu or visual work, while routes(target) returns the complete capability set. Chain steps in one program when each follows from the last without your judgement, with expect() guarding assumptions and until() waiting for the screen; return when the next action needs model judgement. When the intent has a command, script({language, source}) runs AppleScript or JXA and shell({command}) runs a command line, both without touching focus; a Finder listing is one line there and eleven windows of accessibility on the GUI route. A window is about 800 tokens as view() lines and about 12,000 as get_window_state JSON: read with view, and use get_window_state when you need frames, actions or the screenshot. \`state\` persists between programs of this session (the helpers keep state.target and state.last there); \`console.log(value)\` adds a text block; \`emitImage(result)\` adds the image a result carries (get_window_state with its screenshot, zoom) with its snapshot receipt; \`artifacts.save(name, value)\` writes a value or image to a file and returns its path. Your session identity is supplied automatically and cannot collide with another task; never pass session.

Long tasks: \`checkpoint({objective?, location?, remember?, completed?, pending?})\` keeps the bounded working set a later cell needs and \`recall()\` reads it. Store constraints, discoveries and evidence receipts there; put raw trees, screenshots and long prose in artifacts instead. Grounding: an element_token alone addresses an action, because Mako remembers which pid and window produced each snapshot; every read (view, act, until, get_window_state) takes a new snapshot and invalidates the earlier tokens for that window. Never carry a token by role or label: duplicate or reordered controls can make that target unsafe. fill() returns view, the exact newest lines from its read-back, so take the next token from written.view before another action. Screenshot coordinates are window-local pixels of that window's latest capture (element frames are screen points: subtract window_bounds and multiply by screenshot_scale); get_window_state's screenshot returns a view token; pass it as view on click, double_click, right_click, scroll, drag or move_cursor and Mako refuses the action, sending nothing, once the window has moved, been resized, left the screen or had a sheet or dialog of its app open over it (window-changed: take a new screenshot); without view the coordinates are sent as given. for a small target zoom a region and pass from_zoom:true with coordinates read off the zoom image. Reobserve after acting: transport success is not proof the UI changed, and a timeout or cancellation does not prove an action did not run. A stale token or a missing window means rediscover, never another window.

Background input, in order (details in the driver reference routes): 1 accessibility — fill, set_value and element_token clicks (action press/pick/confirm/open), for anything an observed element exposes; this is how a backgrounded Electron or Chromium field is written, since set_value replaces text where a keyboard would select-all and retype. 2 page route — launch_app({bundle_id, page_route: true}) starts an Electron or Chromium app in the background with a private DevTools port and registers it as browser 'app:<bundle_id>'; the browser object is available in every computer program (browser.tabs({browser}), browser.select, browser.click, browser.type, browser.press, browser.observe, browser.screenshot), with keyboard, pointer, DOM reads and screenshots that never touch focus. 3 command — script and shell. 4 window pointer with x,y. 5 pid keyboard (type_text, press_key, hotkey): native Cocoa fields only and never a Cmd chord — Mako refuses a background Cmd chord before it is posted because the installed keyboard path has not passed background Command delivery acceptance (force: true posts it anyway); a Chromium or Electron renderer that is not frontmost drops every posted key; the driver cannot read keys back, so send them through act() and let the delta say whether they landed, and treat mako_routes.status 'unconfirmed' as a reason to read, not to retry. 6 invoke_menu for a menu item or its shortcut: the driver fronts the application for the call and restores the previous frontmost app itself, so it requires foreground: true and reports fronted.ms. 7 delivery_mode:'foreground' with foreground: true: Mako verifies that the exact application and window are already frontmost and refuses otherwise; bring_to_front requires foreground: true too. Mako never fronts on its own, and a result never asks you to: the user is working in another application. Electron and Chromium windows ignore background scrolling on macOS; use their page route. Do not repeat text based on delivered_chars alone: the driver can report zero when the field received everything.

Results: every action resolves to the driver's structured data, and a refused action throws with the driver's message (Mako's own refusals — a fronting call without foreground: true, a background Cmd chord — throw before the driver is asked); images ride on result.content. A call that fronted carries fronted: {pid, ms}, and Session status counts them for the task. list_windows rows carry kind: document, helper or unknown, and helper strips are not windows. get_window_state omits the application's menu bar and the duplicate tree_markdown (include_menu_bar:true and include_markdown:true restore them) and defaults max_elements to ${DEFAULT_MAX_ELEMENTS}. A returned or logged value at or past ${Math.round(INLINE_TEXT_BUDGET / 1000)} KB, and every image after the ${INLINE_IMAGE_COUNT}th in one program, is written whole to a file and the result carries a receipt with the path, size, hash and an outline of the value's shape; nothing is cut. Programs stop after ${PROGRAM_TIME_LIMIT_MS / 1000} seconds; on timeout, cancellation or an error the worker and \`state\` reset while the driver session, snapshots and Mako's checks remain. Scripts are trusted local code, not an OS sandbox; every action still passes Mako's session, snapshot, path, foreground and preview checks.

Output and input file paths (screenshot_out_file, output_dir, destination_root, files) may be absolute, ~-rooted or relative to the working directory; Mako resolves symlinked parents such as /tmp before the driver inspects them. macOS permissions, Chrome debugging consent and provider tool approval are distinct.`
/** A screenshot's view token, as a coordinate action passes it back. */
const ViewTokenSchema = z.string()
const toolInputSchema = z.lazy(() => z.object({
  properties: z.record(z.string(), z.json()).optional(),
  required: z.array(z.string()).optional(),
}))
// Loose on purpose: the driver's own annotations and metadata pass through.
const toolResultSchema = z.lazy(() => z.looseObject({
  content: z
    .array(
      z.looseObject({
        type: z.string(),
        text: z.string().optional(),
        data: z.string().optional(),
        mimeType: z.string().optional(),
      })
    )
    .optional(),
  isError: z.boolean().optional(),
  structuredContent: z.record(z.string(), z.json()).optional(),
}))
const captureFileSchema = z.lazy(() => z.object({
  screenshot_file_path: z.string().min(1),
  screenshot_mime_type: z.enum(["image/png", "image/jpeg"]).optional(),
}))
const tokenSchema = z.string().regex(/^(s[0-9a-f]{8}):\d+$/)
const snapshotIdSchema = z.string().regex(/^s[0-9a-f]{8}$/)
const positiveInteger = z.number().int().positive()
const MAX_PREVIEW_FILE_BYTES = 6 * 1024 * 1024
export const COMPUTER_TOOL_INPUTS = {
  status: z.object({}).strict(),
  exec: ControlProgramRequestSchema,
  help: z
    .object({
      tool: z
        .string()
        .optional()
        .describe(
          "A computer action name. Returns its full input and output schema, description and Mako's notes."
        ),
    })
    .strict(),
}
export const controlHelpInputSchema = z.lazy(() => z
  .object({
    syntax: z.enum(["script", "repl"]).optional(),
    topic: z
      .enum(CONTROL_HELP_TOPICS)
      .optional()
      .describe("Return only the relevant API section."),
    tool: z
      .string()
      .optional()
      .describe("Native driver action whose live schema is needed."),
    domain: z
      .string()
      .optional()
      .describe("Chrome DevTools Protocol domain to inspect for tab.cdp."),
    method: z
      .string()
      .optional()
      .describe("Command in domain whose exact protocol schema to return."),
  })
  .refine((value) => value.method === undefined || value.domain !== undefined, {
    message: "method requires domain",
  })
  .strict())
const computerArgumentsSchema = z.lazy(() => z.record(z.string(), z.json()))
type ComputerArguments = z.infer<typeof computerArgumentsSchema>
const programImageSchema = z.lazy(() => z.object({
  data: z.string().max(24 * 1024 * 1024),
  mimeType: z.enum(["image/png", "image/jpeg"]),
}))
const programImageReceiptSchema = z.lazy(() => z.object({
  view: z.string().optional(),
  target: z.json().optional(),
  coordinates: z.json().optional(),
  snapshot_id: z.string().optional(),
  pid: z.number().int().positive().optional(),
  window_id: z.number().int().positive().optional(),
  screenshot_scale: z.number().positive().optional(),
}))
/** Driver actions that take window-local screenshot coordinates; with a screenshot's `view`, Mako checks the window
 * is still where that screenshot saw it before sending (`window-place.ts`). */
const COORDINATE_TOOLS: ReadonlySet<string> = new Set(["click", "double_click", "right_click", "scroll", "drag", "move_cursor"])
const FRONTING_NOTE_ACTIONS: ReadonlySet<string> = new Set([
  "invoke_menu",
  "bring_to_front",
])
/** Driver reads that dispatch no app input. Unknown tools are conservatively
 * treated as mutations; never infer safety from a tool's spelling. */
const NATIVE_READ_TOOLS: ReadonlySet<string> = new Set([
  "list_apps",
  "list_windows",
  "get_config",
  "get_window_state",
  "get_accessibility_tree",
  "screenshot",
  "zoom",
])
/**
 * Driver calls that send an app no input, besides the reads: the session's own setup, the driver's cursor and
 * recordings. Every other call that names an app asks the host first, so a person's pause holds it back.
 */
const NATIVE_UNDRIVEN_TOOLS: ReadonlySet<string> = new Set([
  "start_session",
  "escalate_session",
  "end_session",
  "set_agent_cursor_enabled",
  "set_agent_cursor_motion",
  "set_agent_cursor_theme",
  "get_agent_cursor_state",
  "start_recording",
  "stop_recording",
  "check_permissions",
  "set_config",
])
const driveArgsSchema = z.lazy(() => z.looseObject({
  pid: z.number().int().positive(),
  window_id: z.number().int().positive().optional(),
}))
/** The app and window a driver call sends input to, or nothing for a read, the session's own calls or no app. */
export function nativeDriveTarget(tool: string, args: Readonly<Record<string, JsonValue>>): NativeDriveRequest | undefined {
  if (NATIVE_READ_TOOLS.has(tool) || NATIVE_UNDRIVEN_TOOLS.has(tool)) return
  const parsed = driveArgsSchema.safeParse(args)
  if (!parsed.success) return
  return { pid: parsed.data.pid, ...(parsed.data.window_id !== undefined && { windowId: parsed.data.window_id }), tool }
}
// Read only the fields that distinguish actions from observations. The dispatch path validates the full payload.
const namedCallSchema = z.lazy(() => z.object({ name: z.string() }))
const pageEffectSchema = z.lazy(() => {
  const actions = browserActions()
  return z.object({
    name: z.custom<BrowserCommand["action"]>(name => actions.some(action => action === name)),
    args: z.object({ operation: z.string(), respond: z.string(), auto: z.string() }).partial().optional(),
  })
})
const deviceOperationSchema = z.lazy(() => z.object({
  action: z.string(), preview: z.boolean().optional(), cancel: z.boolean().optional(),
  name: z.string().optional(), operation: z.unknown().optional(), args: z.unknown().optional(), target: z.unknown().optional(),
}))
const remoteCommandSchema = z.lazy(() => z.object({ device: z.string().min(1), command: deviceOperationSchema }))
const deviceEffects = new Map([
  ["exec", "command"], ["exec-write", "job input"], ["exec-stop", "job stop"],
  ["mcp-call", "MCP call"], ["pull", "pull"], ["push", "push"], ["files", "file copy"],
  ["forward", "forward"], ["unforward", "close forward"], ["cookies", "site copy"],
  ["credential", "credential copy"], ["forget", "remove copy"],
])
/** How a failed cell's error names a control call that may have changed
 * something: "activate e12", "navigate", "press_key". Reads are unnamed. */
function controlEffect(command: JsonObject): string | undefined {
  if (command.action === "device") {
    const inner = deviceOperationSchema.safeParse(command.command).data
    if (!inner) return
    if (inner.action === "scratch") return inner.preview === false ? "device scratch copy" : undefined
    if (inner.action === "transfer") return inner.cancel ? "device transfer cancellation" : undefined
    if (inner.action === "dispatch") return "device UI"
    const effect = deviceEffects.get(inner.action)
    if (effect) return `device ${effect}`
    return uiEffect(inner) ? "device UI" : undefined
  }
  return uiEffect(command)
}
function uiEffect(command: JsonObject | z.infer<typeof deviceOperationSchema>): string | undefined {
  switch (command.action) {
    case "dispatch": {
      const operation = ControlOperationSchema.safeParse(command.operation)
      return operation.success ? operationLabel(operation.data) : "dispatch"
    }
    case "page": {
      const page = pageEffectSchema.safeParse(command).data
      if (!page) return "page"
      const { name, args } = page
      const effect = browserCommandEffect({ action: name, ...args })
      return effect === "mutate" || effect === "release" ? name : undefined
    }
    case "native": {
      const { name } = namedCallSchema.parse(command)
      return NATIVE_READ_TOOLS.has(name) ? undefined : name
    }
    case "connect":
      return "connectBrowser"
    case "recording":
      return command.operation === "status" ? undefined : `record ${String(command.operation)}`
    default:
      return undefined
  }
}
/** The sending worker can lose a reply the receiving worker delivered.
 * Keep that uncertainty separate from local refs, even for matching window IDs. */
function remoteTarget(command: z.infer<typeof deviceOperationSchema>) {
  if (command.action === "page" || command.action === "native") {
    const args = computerArgumentsSchema.safeParse(command.args).data
    if (command.action === "native")
      return ControlTargetSchema.safeParse({ kind: "window", pid: args?.pid, window_id: args?.window_id }).data
    const page = BrowserTargetSchema.safeParse(args?.target).data
    return page && { kind: "page" as const, ...page }
  }
  return ControlTargetSchema.safeParse(command.target).data
}

/** How a running cell's steps name any control call, reads too: "activate e12", "screenshot", "record start". */
function controlStep(command: JsonObject): string {
  const effect = controlEffect(command)
  if (effect) return effect
  switch (command.action) {
    case "page":
    case "native":
      return namedCallSchema.safeParse(command).data?.name ?? String(command.action)
    default:
      return String(command.action)
  }
}
/** Keys the driver repeats in every window-state result that agents rarely need. */
const VERBOSE_WINDOW_STATE_KEYS = ["tree_markdown", "_note"]
/**
 * The SDK types a tool's schemas structurally, with members that may be
 * `undefined`; the reference renderer reads plain JSON. One round trip.
 */
function asDriverTool(tool: Tool): DriverTool {
  const json = (value: Tool["inputSchema"] | Tool["outputSchema"]) =>
    z.json().parse(JSON.parse(JSON.stringify(value)))
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: json(tool.inputSchema),
    outputSchema:
      tool.outputSchema === undefined ? undefined : json(tool.outputSchema),
  }
}

/**
 * Where a session's native driver is: the host's broker (`DriverBroker`),
 * which every Mako task goes through, or a driver process of the session's
 * own, for a standalone runtime or a test.
 */
export type ComputerBackend = ComputerDriverProcess | BrokeredDriverEndpoint

export interface ControlSessionOptions {
  artifacts?: string
  previewEnvironment?: NodeJS.ProcessEnv
  surface?: "driver" | "control"
  browserCall?: BrowserCall
  /** The person's other devices, through the host that lent this session its control (`deviceControlClient`). */
  deviceCall?: DeviceCall
  /** A standalone job may end its private desktop when a tool request is cancelled. */
  onProgramCancelled?: () => void
  /**
   * The display this session's windows are on, where Mako's video helper records them: a person's Linux desktop
   * (`linuxDesktop()`, which a task's worker names) or a standalone job's own X server, which its supervisor started.
   * Whoever starts the session says so; none is read from the environment here, so a session over a scripted driver
   * (a test under `xvfb-run`) never starts a capture of a display that happens to be set.
   */
  recordingDesktop?: LinuxDesktop
  /**
   * A session that started with no driver asks at its agent's first computer use: a cloud machine's host starts its
   * desktop then and grants the driver, with one line for the transcript (`note`), or says why there's none
   * (`refused`), which the call is refused with. Asked again at the next use after a refusal.
   */
  wantBackend?: () => Promise<{ native: ComputerBackend; note?: string } | { refused: string }>
}

/** Read a capture the agent asked the driver to write to disk, for the preview only. */
async function previewFromFile(
  path: string,
  mimeType: "image/png" | "image/jpeg" | undefined
): Promise<ControlImage | undefined> {
  try {
    if ((await stat(path)).size > MAX_PREVIEW_FILE_BYTES) return undefined
    const data = (await readFile(path)).toString("base64")
    return ControlImageSchema.parse({
      data,
      mimeType:
        mimeType ?? (/\.jpe?g$/i.test(path) ? "image/jpeg" : "image/png"),
    })
  } catch {
    return undefined
  }
}

type StructuredContent = NonNullable<
  z.infer<typeof toolResultSchema>["structuredContent"]
>

function withoutKeys(
  value: StructuredContent,
  keys: readonly string[]
): StructuredContent {
  const next: StructuredContent = {}
  for (const [key, entry] of Object.entries(value))
    if (!keys.includes(key)) next[key] = entry
  return next
}

/** Rewrite a result's structured data and its text echo together. */
function withStructured(
  result: z.infer<typeof toolResultSchema>,
  rewrite: (value: StructuredContent) => StructuredContent
): z.infer<typeof toolResultSchema> {
  if (!result.structuredContent) return result
  const echo = JSON.stringify(result.structuredContent)
  const structuredContent = rewrite(result.structuredContent)
  return {
    ...result,
    structuredContent,
    content: (result.content ?? []).map((block) =>
      block.type === "text" && block.text === echo
        ? { type: "text", text: JSON.stringify(structuredContent) }
        : block
    ),
  }
}

function endedDriverSession(
  result: z.infer<typeof toolResultSchema>,
  session: string
): boolean {
  return (toolResultError(result) ?? "").includes(`${session}' has ended`)
}

/**
 * The driver answers a window-state call twice: a Markdown tree in the text
 * block and the structured elements (plus the same tree again) in
 * structuredContent, with the application's menu bar among the elements.
 * Providers hand whichever they prefer to the model, so both become one
 * compact JSON document of the window's own elements unless asked otherwise.
 */
function compactWindowState(
  result: z.infer<typeof toolResultSchema>,
  keep: { includeMarkdown: boolean; includeMenuBar: boolean }
): z.infer<typeof toolResultSchema> {
  if (!result.structuredContent || result.isError) return result
  const trimmed = keep.includeMarkdown
    ? result.structuredContent
    : withoutKeys(result.structuredContent, VERBOSE_WINDOW_STATE_KEYS)
  const structuredContent = keep.includeMenuBar
    ? trimmed
    : withoutMenuBar(trimmed)
  // Keep the driver's block order: the first text block becomes the JSON
  // document and any further text block is dropped.
  let replaced = false
  const content = (result.content ?? []).flatMap((block) => {
    if (block.type !== "text") return [block]
    if (replaced) return []
    replaced = true
    return [{ type: "text", text: JSON.stringify(structuredContent) }]
  })
  if (!replaced)
    content.unshift({ type: "text", text: JSON.stringify(structuredContent) })
  return { ...result, content, structuredContent }
}

/**
 * A keyboard result that the driver could not confirm carries Mako's
 * reading of it: dropped outright (`delivery_failed`) or merely unverified,
 * and in both cases the routes that can do the job.
 */
function withKeyRouteAdvice(
  result: z.infer<typeof toolResultSchema>
): z.infer<typeof toolResultSchema> {
  const advice = result.isError
    ? undefined
    : keyRouteAdvice(result.structuredContent)
  if (!advice) return result
  const structuredContent = {
    ...result.structuredContent,
    mako_routes: advice,
  }
  return {
    ...result,
    structuredContent,
    content: [
      ...(result.content ?? []).filter((block) => block.type !== "text"),
      { type: "text", text: JSON.stringify(structuredContent) },
    ],
  }
}

function computerProgramImage(
  value: z.infer<typeof z.json>
): ControlProgramOutput[] {
  const direct = programImageSchema.safeParse(value)
  if (direct.success) {
    const receipt = programImageReceiptSchema.parse(value)
    return [
      ...(Object.keys(receipt).length
        ? [{ type: "text" as const, text: JSON.stringify(receipt) }]
        : []),
      { type: "image", ...direct.data },
    ]
  }
  const result = toolResultSchema.safeParse(value)
  const image = result.success
    ? result.data.content
        ?.map((block) => programImageSchema.safeParse(block))
        .find((candidate) => candidate.success)
    : undefined
  if (!result.success || !image?.success)
    throw new Error(
      "emitImage expects an image content block or a computer tool result containing one"
    )
  // A program hands over either the driver's MCP result or, more often,
  // the data it resolved to, whose receipt fields sit at the top level.
  const receipt = programImageReceiptSchema.safeParse(
    result.data.structuredContent ?? result.data
  )
  return [
    ...(receipt.success && Object.keys(receipt.data).length > 0
      ? [{ type: "text" as const, text: JSON.stringify(receipt.data) }]
      : []),
    { type: "image", ...image.data },
  ]
}

function makoNotes(tool: Tool): string[] {
  const input = toolInputSchema.parse(tool.inputSchema)
  const notes: string[] = []
  if (tool.name === "get_window_state")
    notes.push(
      `Mako defaults max_elements to ${DEFAULT_MAX_ELEMENTS} and omits the menu bar and tree_markdown unless include_menu_bar or include_markdown is true. view(target) reads the same window as compact lines. Pass max_elements:1 for a screenshot-only capture. A result past the inline budget is written to a file and outlined, never cut.`
    )
  if (tool.name === "list_windows")
    notes.push(
      "Every row carries kind: document, helper or unknown. Untitled strips no taller or wider than a toolbar are helpers, not windows; windows(pid) returns the rest."
    )
  if (input.properties?.element_token)
    notes.push(
      "An element_token alone is enough: Mako supplies the pid and window_id of the snapshot that produced it."
    )
  if (input.properties?.delivery_mode)
    notes.push(
      "Input route: background by default and never fronts the window. delivery_mode:'foreground' requires foreground: true on the call; Mako then verifies that this exact application and window are already frontmost and refuses otherwise. It never escalates automatically."
    )
  if (tool.name === "launch_app")
    notes.push(
      "page_route: true (Mako) launches an Electron or Chromium bundle in the background with a private DevTools port and registers it as browser 'app:<bundle_id>' for the browser object; add app_path for an unregistered .app."
    )
  if (KEYBOARD_TOOLS.has(tool.name))
    notes.push(
      KEY_ROUTE_ADVICE.unconfirmed.reason,
      KEY_ROUTE_ADVICE.unconfirmed.routes,
      KEY_ROUTE_ADVICE.unverifiable.reason
    )
  if (FRONTING_NOTE_ACTIONS.has(tool.name))
    notes.push(
      "This call takes the user's screen (the driver fronts the application) and requires foreground: true; the result reports fronted: {pid, ms}."
    )
  return notes
}

const scriptInputSchema = z.lazy(() => z.object({
  language: z.enum(["applescript", "jxa"]).default("applescript"),
  source: z.string().min(1).max(200_000),
  timeout_ms: z.number().int().min(100).max(55_000).default(20_000),
}))
const shellInputSchema = z.lazy(() => z.object({
  command: z.string().min(1).max(200_000),
  cwd: z.string().min(1).optional(),
  timeout_ms: z.number().int().min(100).max(55_000).default(20_000),
}))
const pageRouteLaunchSchema = z.lazy(() => z.object({
  bundle_id: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  app_path: z.string().min(1).optional(),
  additional_arguments: z.array(z.string()).default([]),
  urls: z.array(z.string()).default([]),
}))
const versionSchema = z.lazy(() => z.object({ webSocketDebuggerUrl: z.string().url() }))
function processRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // A process owned by another user exists but refuses the probe.
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

const browserRowsSchema = z.lazy(() => z.array(
  z.looseObject({ id: z.string(), name: z.string(), kind: z.string().optional(), connection: BrowserStateSchema })
))

/** The exact public call a discovered browser's state allows next, or the
 * user action it waits for. Discovery itself never connects. */
function browserNext({ id, name, kind, connection }: z.infer<typeof browserRowsSchema>[number]): string {
  const browser = JSON.stringify(id)
  switch (connection.status) {
    case "connected":
      return kind === "desk"
        ? `await control.openTab({browser:${browser}})`
        : `await control.openTab({browser:${browser},url:"https://example.com"}), or await control.tabs(${browser}) then control.claimTab({browser:${browser},tab}) for an open tab`
    case "disconnected":
      return `await control.connectBrowser(${browser})`
    case "connecting":
      return `await control.connectBrowser(${browser}) waits for the connection already starting`
    case "awaiting-approval":
      return `The user must allow Mako in ${name}'s prompt; await control.connectBrowser(${browser}) finishes once they do`
    case "setup-required":
      return `The user must add the Mako Browser extension to ${name}; connecting refuses until then`
    case "unavailable":
      return `${connection.reason} Connecting refuses until then`
  }
}

const windowRowsSchema = z.lazy(() => z.looseObject({
  windows: z.array(
    z.looseObject({
      window_id: z.number().int().optional(),
      kind: z.string().optional(),
      is_on_screen: z.boolean().nullable().optional(),
    })
  ),
}))
const nativeElementSchema = ElementSchema.extend({
  value_exact: z.boolean().optional(),
  in_web_content: z.boolean().optional(),
  depth: z.number().int().nonnegative().default(0),
})
const nativeViewSchema = z.lazy(() => z.looseObject({
  snapshot_id: z.string(),
  elements: z.array(z.json()).default([]),
  total_element_count: z.number().int().nonnegative().optional(),
  menu_bar_elements_omitted: z.number().int().nonnegative().default(0),
}))
const pageViewSchema = z.lazy(() => z.looseObject({
  observation: z.string(),
  lineage: z.string().optional(),
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Zod schema composition API.
  nodes: ControlObservationSchema.shape.nodes.default([]),
  viewport: z.json().nullable().optional(),
  matched: z.number().int().optional(),
  offset: z.number().int().optional(),
  nextOffset: z.number().int().nullable().optional(),
  omitted: z.number().int().optional(),
}))
const pageInfoSchema = z.lazy(() => z.object({
  targetInfo: z.object({ title: z.string(), url: z.string() }),
}))
/** The driver's contract: a refused action carries no delivery. */
const nativeRefusalSchema = z.lazy(() => z.object({
  status: z.literal("refused"),
  refusal: z.object({ code: z.string().min(1), message: z.string(), reason: z.string().optional() }),
  delivery: z.never().optional(),
}))
const COMMAND_OUTPUT_LIMIT = 8 * 1024 * 1024
/** Longer than the driver's slowest keystroke spacing (200 ms). */
const ORPHAN_SETTLE_MS = 600
/** Inside one program yield (10 s), so the refusal arrives as a result. */
const ORPHAN_SETTLE_LIMIT_MS = 8_000
const PAGE_ROUTE_WAIT_MS = 15_000
const WINDOW_WAIT_MS = 10_000
const MAX_RUNNING_FRONTS = 64

interface CommandResult {
  stdout: string
  stderr: string
  exit_code: number | null
  ms: number
  timed_out: boolean
  truncated: boolean
}

/** One local command with bounded output; the program's spill handles the size. */
function runCommand(
  file: string,
  args: readonly string[],
  options: { cwd?: string; timeout: number; input?: string },
  signal: AbortSignal
): Promise<CommandResult> {
  const started = Date.now()
  const env: NodeJS.ProcessEnv = { ...process.env, MAKO_CONTROL_TOKEN: "" }
  // Installed workers run in Electron's Node mode. An Electron app launched by
  // a command (open -a Slack, npx electron) would inherit it and run as Node.
  delete env.ELECTRON_RUN_AS_NODE
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeout,
        maxBuffer: COMMAND_OUTPUT_LIMIT,
        signal,
        env,
      },
      (error, stdout, stderr) => {
        if (error && signal.aborted) {
          reject(error)
          return
        }
        const detail = z
          .object({
            code: z.union([z.string(), z.number()]).nullable().optional(),
            killed: z.boolean().optional(),
            signal: z.string().nullable().optional(),
          })
          .safeParse(error)
        const truncated =
          detail.success &&
          detail.data.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        const timedOut =
          detail.success &&
          detail.data.killed === true &&
          detail.data.signal === "SIGTERM" &&
          !truncated
        const exit =
          detail.success && z.number().int().safeParse(detail.data.code).success
            ? z.number().int().parse(detail.data.code)
            : error
              ? null
              : 0
        resolve({
          stdout: String(stdout),
          stderr: String(stderr),
          exit_code: exit,
          ms: Date.now() - started,
          timed_out: timedOut,
          truncated,
        })
      }
    )
    if (options.input !== undefined) {
      // A command that exits before reading its input fails the write; its own result says how it ended.
      child.stdin?.on("error", () => {})
      child.stdin?.end(options.input)
    }
  })
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const port = z.object({ port: z.number() }).parse(server.address()).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer)
        reject(
          signal.reason instanceof Error ? signal.reason : new Error("aborted")
        )
      },
      { once: true }
    )
  })

/** The DevTools browser endpoint of a Chromium process once it listens. */
async function awaitDevTools(
  port: number,
  signal: AbortSignal
): Promise<string | undefined> {
  const deadline = Date.now() + PAGE_ROUTE_WAIT_MS
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal,
      })
      if (response.ok) {
        const version = versionSchema.safeParse(await response.json())
        if (version.success) return version.data.webSocketDebuggerUrl
      }
    } catch {
      // Not listening yet.
    }
    await wait(150, signal)
  }
  return undefined
}

/** The pid that owns a listening loopback port. */
async function listenerPid(
  port: number,
  signal: AbortSignal
): Promise<number | undefined> {
  const result = await runCommand(
    "/usr/sbin/lsof",
    ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
    { timeout: 5_000 },
    signal
  )
  const pid = Number(result.stdout.trim().split(/\s+/)[0])
  return Number.isInteger(pid) && pid > 0 ? pid : undefined
}

const runningApplicationSchema = z.lazy(() => z.object({
  bundle_id: z.string().nullable(),
  bundle_path: z.string(),
}))

/** Bundle identity independently reported by AppKit for an exact live pid. */
async function runningApplication(
  pid: number,
  signal: AbortSignal
): Promise<z.infer<typeof runningApplicationSchema>> {
  const source = `ObjC.import("AppKit"); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${String(pid)}); if (!app) throw new Error("pid is not an NSRunningApplication"); const unwrap = value => value ? ObjC.unwrap(value) : null; JSON.stringify({bundle_id: unwrap(app.bundleIdentifier), bundle_path: unwrap(app.bundleURL.path)})`
  const result = await runCommand(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", source],
    { timeout: 5_000 },
    signal
  )
  if (result.exit_code !== 0)
    throw new Error(
      `Could not verify the application owning DevTools pid ${String(pid)}: ${result.stderr.trim() || "AppKit returned no identity"}.`
    )
  return runningApplicationSchema.parse(JSON.parse(result.stdout.trim()))
}

function routeIdentity(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "-")
  return cleaned.replace(/^-+|-+$/g, "") || "application"
}

export interface PageRoute {
  browser: string | null
  endpoint: string
  bundle_id: string
  name: string
  [key: string]: string | null
}

export function createControlSession(
  backend?: ComputerBackend | CuLease,
  taskId = process.env.MAKO_TASK_ID ?? randomUUID(),
  connectDriver: ComputerDriverConnector = connectMcpComputerDriver,
  options: ControlSessionOptions = {}
) {
  const unified = options.surface !== "driver"
  if (backend instanceof CuLease && !unified)
    throw new ControlFault("cu-unavailable", "CU requires a unified Control session.", "not-dispatched")
  const namespace = unified ? "control" : "computer"
  const observations = new ComputerObservationClient(options.previewEnvironment)
  const nativePointerGeometry = new NativePointerGeometry()
  const nativePointer = new NativePointerAnnouncer(options.previewEnvironment)
  const nativeDrive = new NativeDriveGate(backend instanceof CuLease ? { ...options.previewEnvironment } : options.previewEnvironment)
  const recordingDesktop = options.recordingDesktop
  const nativeRecordings = new NativeRecordings(recordingDesktop)
  const protocol = new ProtocolReference()
  const artifacts = options.artifacts ?? controlArtifactsDirectory(namespace, taskId)
  let client: ComputerDriverClient | undefined
  let closed = false
  let starting: Promise<Tool[]> | undefined
  /** The driver this session reaches: the one it started with, or the one its first computer use was granted. */
  let driverGrant = backend instanceof CuLease ? backend.claim(taskId, options.previewEnvironment) : backend
  /** What the session's next program output says first: that a desktop started for it. */
  let desktopNote: string | undefined
  let runtime: ControlProgramRuntime | undefined
  // The driver binds a session to the MCP transport that created it, so a
  // reconnect must mint a fresh id; the task id keeps it distinct from others.
  let session = `mako-${taskId}-${randomUUID().slice(0, 8)}`
  // The driver wants the pid and window that produced a snapshot, and
  // honours tokens from a window's newest snapshot only; remember each
  // Snapshot identity lets a token alone recover its exact pid and window.
  // Tokens are never remapped by role or label: a duplicate or reordered
  // control would make that guess unsafe.
  const snapshots = new Map<string, SnapshotIndex>()
  // Every call that took the screen, counted for the task; and the page
  // routes of the Electron or Chromium applications this task launched.
  let frontingEvents = 0
  const pageRoutes = new Map<number, PageRoute>()
  const controlViews = new Map<
    string,
    { observation: string; lines: string[] }
  >()
  const controlUncertain = new Set<string>()
  const remoteUncertain = new Set<string>()
  const controlMutations = new Map<string, number>()
  const controlReads = new Map<string, { interrupted: boolean }>()
  /** The call that last changed each target, named when its old refs are used. */
  const lastControlChange = new Map<string, string>()
  /** A window whose snapshot another consumer's read replaced (older drivers only), and whose read it was, until this session reads it again. */
  const supersededBy = new Map<string, string>()
  /** Every ref a tab's reads have printed, to tell an expired ref from one it never had. */
  const issuedPageRefs = new Map<string, Set<string>>()
  const beginControlMutation = (key: string, change: string) => {
    lastControlChange.set(key, change)
    invalidateControlTarget(key)
    const read = controlReads.get(key)
    if (read) read.interrupted = true
    controlMutations.set(key, (controlMutations.get(key) ?? 0) + 1)
    return () => {
      const remaining = (controlMutations.get(key) ?? 1) - 1
      if (remaining) controlMutations.set(key, remaining)
      else controlMutations.delete(key)
    }
  }
  // An unscoped native failure can affect a window we have never observed.
  // Exact-window evidence permits that window again; it cannot authorize
  // another unscoped input whose destination the host cannot establish.
  let unscopedNativeUncertain = false
  const nativeReconciled = new Set<string>()
  // Input whose driver process died can still be running in the driver's
  // daemon; one observation may catch it half done. Such a window reconciles
  // only once two reads ORPHAN_SETTLE_MS apart agree.
  const orphanedInput = new Map<string, { signature?: string; at: number }>()
  let orphanedUnscoped = false
  const uncertainProfiles = new Set<string>()
  const pageReconciled = new Set<string>()
  const profileKey = (target: PageTarget) =>
    JSON.stringify([target.browser, target.generation])
  const controlNeedsObservation = (target: ControlTarget) => {
    const key = controlTargetKey(target)
    return (
      controlUncertain.has(key) ||
      (target.kind === "window" &&
        unscopedNativeUncertain &&
        !nativeReconciled.has(key)) ||
      (target.kind === "page" &&
        uncertainProfiles.has(profileKey(target)) &&
        !pageReconciled.has(key))
    )
  }
  const reconcileControlTarget = (target: ControlTarget) => {
    const key = controlTargetKey(target)
    if (controlReads.get(key)?.interrupted || controlMutations.has(key)) {
      invalidateControlTarget(key)
      controlUncertain.add(key)
      throw new ControlFault(
        "observation-interrupted",
        "This read overlapped a mutation. Observe the exact target again after its pending action completes.",
        "unknown"
      )
    }
    controlUncertain.delete(key)
    if (target.kind === "page" && uncertainProfiles.has(profileKey(target))) {
      pageReconciled.add(key)
      if (pageReconciled.size > 256)
        pageReconciled.delete(pageReconciled.values().next().value!)
    }
    if (target.kind === "window" && unscopedNativeUncertain) {
      nativeReconciled.add(key)
      // Eviction only requires another observation; it never grants input.
      if (nativeReconciled.size > 256)
        nativeReconciled.delete(nativeReconciled.values().next().value!)
    }
  }
  const controlVisuals = new Map<
    string,
    { view: string; native?: NativeCaptureGeometry; place?: WindowPlace }
  >()
  const issuedViews = new Set<string>()
  /** The view tokens a raw `get_window_state` screenshot returned, with the window's place when it was taken. */
  const windowStateViews = new Map<string, { pid: number; windowId: number; place: WindowPlace }>()
  /** `token` is the driver's element token behind a native alias. */
  const controlRefs = new Map<
    string,
    { target: string; observation: string; webText?: boolean; token?: string }
  >()
  /** Native element tokens read as `s0000001a:12` on every line; agents see
   * `n12` instead. Aliases are never reused, so one from an earlier snapshot
   * is refused as stale rather than naming another element. */
  let nativeAliasCount = 0
  const nativeToken = (ref: string) => controlRefs.get(ref)?.token ?? ref
  const withNativeTokens = (operation: ControlOperation): ControlOperation => {
    if ("ref" in operation && operation.ref !== undefined) return { ...operation, ref: nativeToken(operation.ref) }
    if ("at" in operation && operation.at && "ref" in operation.at)
      return { ...operation, at: { ref: nativeToken(operation.at.ref) } }
    return operation
  }
  const controlEvents: Array<{
    cursor: number
    at: number
    target: string
    kind: string
    detail: ComputerArguments
  }> = []
  let controlEventCursor = 0
  const asyncNativeGuard = process.env.MAKO_CONTROL_ASYNC_GUARD === "1"
  const controlTargetKey = (target: ControlTarget) => JSON.stringify(target)
  const forgetObservation = (key: string) => {
    controlViews.delete(key)
    for (const [ref, binding] of controlRefs)
      if (binding.target === key) controlRefs.delete(ref)
  }
  const invalidateControlTarget = (key: string) => {
    forgetObservation(key)
    controlVisuals.delete(key)
  }
  /** A page ref names one DOM node for as long as its document lives, so
   * page refs from every read since the target's last action stay usable.
   * A native ref belongs to its snapshot only. */
  const rememberControlRefs = (
    target: ControlTarget,
    observation: string,
    refs: ReadonlyArray<string | { ref: string; token: string }>
  ) => {
    const key = controlTargetKey(target)
    supersededBy.delete(key)
    if (target.kind !== "page")
      for (const [ref, binding] of controlRefs)
        if (binding.target === key) controlRefs.delete(ref)
    const issued = issuedPageRefs.get(key) ?? new Set<string>()
    if (target.kind === "page") issuedPageRefs.set(key, issued.size > 20_000 ? new Set() : issued)
    for (const entry of refs) {
      const ref = entry instanceof Object ? entry.ref : entry
      if (target.kind === "page") issuedPageRefs.get(key)!.add(ref)
      controlRefs.delete(ref)
      controlRefs.set(ref, entry instanceof Object ? { target: key, observation, token: entry.token } : { target: key, observation })
    }
    while (controlViews.size > 64) {
      const oldest = controlViews.keys().next().value
      if (oldest === undefined) break
      invalidateControlTarget(oldest)
    }
    while (controlRefs.size > 20_000) {
      const oldest = controlRefs.keys().next().value
      if (oldest === undefined) break
      controlRefs.delete(oldest)
    }
  }
  const pushControlEvent = (
    target: ControlTarget,
    kind: string,
    detail: ComputerArguments
  ) => {
    if (kind === "topology") invalidateControlTarget(controlTargetKey(target))
    controlEventCursor++
    controlEvents.push({
      cursor: controlEventCursor,
      at: Date.now(),
      target: controlTargetKey(target),
      kind,
      detail,
    })
    if (controlEvents.length > 128) controlEvents.splice(0, 32)
  }
  const detachPageRoute = async (route: PageRoute): Promise<void> => {
    if (!browserCall || route.browser === null) return
    await browserCall(
      BrowserCommandSchema.parse({ action: "detach", id: route.browser }),
      AbortSignal.timeout(2_000)
    ).catch(() => {})
  }
  const removePageRoute = async (pid: number): Promise<void> => {
    const route = pageRoutes.get(pid)
    if (!route) return
    pageRoutes.delete(pid)
    await detachPageRoute(route)
  }
  const pageRouteValue = async (): Promise<Record<string, PageRoute>> => {
    if (browserCall) {
      try {
        const statuses = z
          .array(z.looseObject({ id: z.string() }))
          .parse(
            await browserCall(
              BrowserCommandSchema.parse({ action: "status" }),
              AbortSignal.timeout(2_000)
            )
          )
        const live = new Set(statuses.map((entry) => entry.id))
        for (const [pid, route] of pageRoutes)
          if (route.browser !== null && !live.has(route.browser))
            pageRoutes.delete(pid)
      } catch {
        // A browser-control outage does not prove that its attached app died.
      }
    }
    return Object.fromEntries(
      [...pageRoutes].map(([pid, route]) => [String(pid), route])
    )
  }
  const closePageRoutes = async (): Promise<void> => {
    await Promise.all([...pageRoutes.keys()].map(removePageRoute))
  }
  // The driver draws an animated "agent cursor" on the user's screen and
  // glides it to every target before acting, awaiting the glide. Measured
  // 2026-09-14 on driver 0.28.0 against Cocoa and Electron windows: a
  // click or set_value on a different element than the last one took
  // 2.5 s and a repeat on the same element 0.1–1.1 s, `move_cursor` alone
  // 1.5–2.5 s by distance; `enabled: false` hides the overlay but the
  // glide is still awaited. `glide_duration_ms: 1` (0 means the physics
  // default) ends the glide at once: 20 ms per move, ~1.0 s per click,
  // the rest being the driver's one-second poll for new windows. Mako
  // sets that once per session, before the first call that names the
  // session and again after a session start (which resets it), and hides
  // the overlay because background work should move nothing on the
  // user's desk; a program can show it again on purpose.
  let cursorQuietedFor: string | undefined
  const SESSION_START_TOOLS = new Set(["start_session", "escalate_session"])
  const QUIET_CURSOR_MOTION = { glide_duration_ms: 1, dwell_after_click_ms: 0 }
  const quietAgentCursor = async (signal: AbortSignal | undefined) => {
    const connection = client
    if (!connection) return
    cursorQuietedFor = session
    for (const [name, rest] of [
      ["set_agent_cursor_motion", QUIET_CURSOR_MOTION],
      ["set_agent_cursor_enabled", { enabled: false }],
    ] as const) {
      try {
        await connection.callTool(
          name,
          { session, ...rest },
          {
            signal,
            timeout: 10_000,
          }
        )
      } catch {
        // A driver without the cursor, or one that refuses: the action
        // itself decides whether this session works.
      }
    }
  }
  // The driver ends a named session after five idle minutes and refuses
  // calls that name it before running the tool, so one retry under a fresh
  // session is safe. Every call that names Mako's session comes through here.
  const callInSession = async (
    connection: ComputerDriverClient,
    name: string,
    args: JsonObject,
    options: { signal?: AbortSignal; timeout: number },
    hasCursor: boolean,
    beforeRenewal?: () => Promise<void>
  ) => {
    const reply = await connection.callTool(name, { ...args, session }, options)
    if (!endedDriverSession(toolResultSchema.parse(reply), session)) return reply
    session = `mako-${taskId}-${randomUUID().slice(0, 8)}`
    if (hasCursor) await quietAgentCursor(options.signal)
    await beforeRenewal?.()
    return connection.callTool(name, { ...args, session }, options)
  }
  const AGENT_CURSOR_TOOLS = new Set([
    "set_agent_cursor_enabled",
    "set_agent_cursor_motion",
    "set_agent_cursor_theme",
    "get_agent_cursor_state",
  ])
  // The host's browser control, when a Mako task lent it: page routes are
  // registered there and programs get the browser object through it.
  const browserCall =
    options.browserCall ??
    (process.env.MAKO_CONTROL_URL && process.env.MAKO_CONTROL_TOKEN
      ? browserControlClient()
      : undefined)
  const deviceCall =
    options.deviceCall ??
    (process.env.MAKO_CONTROL_URL && process.env.MAKO_CONTROL_TOKEN
      ? deviceControlClient()
      : undefined)
  // A driver's tokens die with its process: this voids native evidence, not
  // browser evidence or unresolved effects. A lost driver is not proof an
  // action failed.
  const retireNativeEvidence = () => {
    snapshots.clear()
    for (const key of new Set([
      ...controlViews.keys(),
      ...controlVisuals.keys(),
    ]))
      if (ControlTargetSchema.parse(JSON.parse(key)).kind === "window")
        invalidateControlTarget(key)
  }
  // An older driver keeps one snapshot per window for every caller, so
  // another consumer's read of a window (the person's Appshot, another task)
  // retires this session's tokens there. The broker says so; the refs go now,
  // and a ref used later is refused before dispatch, naming whose read it
  // was. A driver with transport-scoped snapshots keeps this lease's own, and
  // no notice comes.
  const supersede = (event: DriverSuperseded) => {
    for (const [id, snapshot] of snapshots)
      if (snapshot.pid === event.pid && snapshot.window_id === event.window_id) snapshots.delete(id)
    const reason = event.by === "appshots" ? "an Appshot read this window since" : "another task read this window since"
    const keys = new Set([...controlViews.keys(), ...controlVisuals.keys(), ...[...controlRefs.values()].map((binding) => binding.target)])
    for (const key of keys) {
      const target = ControlTargetSchema.parse(JSON.parse(key))
      if (target.kind !== "window" || target.pid !== event.pid || target.window_id !== event.window_id) continue
      invalidateControlTarget(key)
      supersededBy.set(key, reason)
    }
  }
  const tools = () => {
    starting ??= (async () => {
      if (closed) throw new Error("Computer control connection is closed")
      if (!driverGrant && options.wantBackend) {
        const answer = await options.wantBackend()
        if ("refused" in answer) throw new ControlFault("desktop-unavailable", `${answer.refused} Nothing was dispatched.`, "not-dispatched")
        driverGrant = answer.native
        desktopNote = answer.note
      }
      const driver = driverGrant
      if (!driver) return []
      let connection: ComputerDriverClient
      try {
        connection = driver instanceof CuLease ? driver : "broker" in driver ? await connectBrokeredDriver(driver) : await connectDriver(driver)
      } catch (error) {
        throw new ControlFault(
          "driver-unavailable",
          `The native driver could not start (${error instanceof Error ? error.message : String(error)}). Nothing was dispatched; the next call starts it again.`,
          "not-dispatched"
        )
      }
      if (closed) {
        await connection.close()
        throw new Error("Computer control connection closed during startup")
      }
      client = connection
      session = `mako-${taskId}-${randomUUID().slice(0, 8)}`
      retireNativeEvidence()
      connection.onSuperseded?.((event) => {
        if (client === connection) supersede(event)
      })
      connection.onClose(() => {
        if (client !== connection) return
        nativeRecordings.connectionEnded()
        starting = undefined
        // Refs checked before the next call reconnects must already be void.
        retireNativeEvidence()
        // Driver-surface programs expose this driver's tool list, which a new
        // driver may change. Control programs do not, and a running program
        // must see the native call's own fault rather than be cancelled.
        if (unified) return
        void runtime?.close()
        runtime = undefined
      })
      try {
        return await connection.listTools()
      } catch (error) {
        await connection.close()
        throw error
      }
    })().catch((error) => {
      starting = undefined
      throw error
    })
    return starting
  }
  const status = async (): Promise<ComputerArguments> =>
    unified
      ? {
          available: Boolean(driverGrant || options.wantBackend || browserCall),
          version: 2,
          // A cloud machine's session configures its driver at the first computer use, when its desktop starts.
          native: { configured: Boolean(driverGrant || options.wantBackend), ...(!driverGrant && options.wantBackend && { starts: "at first use" }), catalog: "mako-control api --tool ACTION" },
          browser: { configured: Boolean(browserCall) },
          program: "mako-control exec",
          help: "mako-control api",
          input:
            "background by default; foreground requires explicit preflight",
          artifacts,
        }
      : {
          available: Boolean(driverGrant),
          driverTools: (await tools()).length,
          program: "mako-control exec",
          helpers: [
            "view",
            "act",
            "until",
            "expect",
            "token",
            "windows",
            "fill",
            "submit",
            "routes",
            "route",
          ],
          makoActions: MAKO_ACTIONS.map((tool) => tool.name),
          browser: browserCall
            ? "browser.<action> available in programs"
            : "unavailable outside a Mako task",
          agentCursor:
            "quiet for every Mako session: glide_duration_ms 1, no dwell, hidden (the driver's awaited cursor glide cost 1.5 s of every action on a new element and moved on the user's screen); computer.set_agent_cursor_enabled({enabled: true}) shows it",
          help: "mako-control api",
          inputRoutes: {
            default: "background",
            order: BACKGROUND_INPUT_LADDER.map((rung) => rung.route),
            foreground: "explicit-preflight",
            preflight: [
              "foreground-flag",
              "active-application",
              "front-window",
            ],
            automaticEscalation: false,
            backgroundCmdChords: "refused before dispatch unless force: true",
          },
          frontingEvents,
          pageRoutes: await pageRouteValue(),
          artifacts,
        }
  const help = async (args: z.infer<typeof COMPUTER_TOOL_INPUTS.help>) => {
    const available = await tools()
    const all = [...MAKO_ACTIONS, ...available.map(asDriverTool)]
    if (args.tool !== undefined) {
      const tool = all.find((candidate) => candidate.name === args.tool)
      if (!tool)
        throw new Error(
          `Unknown computer action "${args.tool}". Actions: ${all.map((candidate) => candidate.name).join(", ")}.`
        )
      const { properties, required } = programProperties(tool)
      const driverTool = available.find(
        (candidate) => candidate.name === tool.name
      )
      const detail: ComputerArguments = {
        action: tool.name,
        signature: signatureOf(tool),
        description: tool.description ?? "",
        notes: driverTool ? makoNotes(driverTool) : [],
        inputSchema: {
          type: "object",
          properties,
          required,
        },
      }
      if (tool.outputSchema !== undefined)
        detail.outputSchema = normalizeDriverSchema(tool.outputSchema)
      if (driverTool?.annotations !== undefined)
        detail.annotations = z.json().parse(driverTool.annotations)
      return detail
    }
    return {
      actions: all.map((tool) => ({
        action: tool.name,
        signature: signatureOf(tool),
        summary: summaryOf(tool),
      })),
      routes: BACKGROUND_INPUT_LADDER,
      reference: renderReference(available.map(asDriverTool)),
      program:
        "Every action is computer.<action>({...}) inside the internal driver test executor, beside the helpers view, act, until, expect, token, windows, fill, submit, routes and route and the browser object; call help({tool}) for one action's full schema.",
    }
  }
  const rememberSnapshot = (
    structuredContent: z.infer<typeof toolResultSchema>["structuredContent"]
  ) => {
    if (structuredContent === undefined) return
    const snapshot = indexSnapshot(structuredContent)
    if (!snapshot) return
    if (snapshots.size >= 64) {
      const oldest = snapshots.keys().next().value
      if (oldest !== undefined) snapshots.delete(oldest)
    }
    snapshots.set(snapshot.snapshot_id, snapshot)
  }
  /** Where a window is now, for a screenshot's view token (`window-place.ts`): one read of its app's windows. */
  const currentPlace = async (pid: number, windowId: number, signal: AbortSignal): Promise<WindowPlace | undefined> => {
    await tools()
    const connection = client
    if (!connection) return undefined
    const reply = await connection.callTool("list_windows", { pid }, { signal, timeout: 5_000 })
    // An answer that doesn't list the app's windows can't vouch for the place, so it reads as a window gone.
    const listed = ListedWindowsSchema.safeParse(reply.structuredContent)
    return listed.success ? windowPlace(listed.data, pid, windowId) : undefined
  }
  /** Refuses a coordinate action, before any input, when its screenshot's window has moved, resized or been covered. */
  const assertPlace = async (taken: WindowPlace, pid: number, windowId: number, signal: AbortSignal) => {
    let now: WindowPlace | undefined
    try {
      now = await currentPlace(pid, windowId, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw new ControlFault(
        "window-unverified",
        `Mako couldn't read where this window is now (${error instanceof Error ? error.message : String(error)}), so it sent nothing rather than click where the screenshot was. Take a new screenshot and use its view token.`,
        "not-dispatched"
      )
    }
    const change = placeChange(taken, now)
    if (change) throw new ControlFault("window-changed", placeRefusalMessage(change), "not-dispatched")
  }
  type DriverInvocation = { beforeDispatch?: (args: ComputerArguments) => void; viewOwner?: "sdk" | "driver" }
  // Input on its way to each app, until it reaches the driver. The driver honours tokens from a window's newest
  // snapshot only, and an input waits on checks before it is sent (Stop, focus, the pointer's glide), so a read
  // issued after it, such as act's read while the driver answers, must not overtake it and make its token stale.
  const undispatched = new Map<number, Set<Promise<void>>>()
  const appOf = (args: ComputerArguments) => {
    const token = tokenSchema.safeParse(args.element_token).data
    const snapshotId = token ? token.split(":")[0]! : snapshotIdSchema.safeParse(args.snapshot_id).data
    return positiveInteger.safeParse(args.pid).data ?? (snapshotId ? snapshots.get(snapshotId)?.pid : undefined)
  }
  const driverInvoker = (sdkPlace?: () => Promise<void>) => {
    const invoke = driverCall(sdkPlace)
    return async (name: string, inputArguments: ComputerArguments, signal: AbortSignal, invocation: DriverInvocation = {}) => {
      const app = appOf(inputArguments)
      if (app === undefined) return invoke(name, inputArguments, signal, invocation)
      if (NATIVE_READ_TOOLS.has(name)) {
        await Promise.all(undispatched.get(app) ?? [])
        return invoke(name, inputArguments, signal, invocation)
      }
      let sent!: () => void
      const dispatch = new Promise<void>((resolve) => { sent = resolve })
      const pending = undispatched.get(app) ?? new Set()
      undispatched.set(app, pending.add(dispatch))
      try {
        return await invoke(name, inputArguments, signal, {
          ...invocation,
          beforeDispatch: (args) => {
            sent()
            invocation.beforeDispatch?.(args)
          },
        })
      } finally {
        sent()
        pending.delete(dispatch)
        if (!pending.size && undispatched.get(app) === pending) undispatched.delete(app)
      }
    }
  }
  // The SDK resolves a view before starting the mutation, which retires it. Keep its check local
  // to that invocation so the same screenshot can be checked again after pointer motion.
  const driverCall = (sdkPlace?: () => Promise<void>) => async (
    name: string,
    inputArguments: ComputerArguments,
    signal: AbortSignal,
    invocation: DriverInvocation = {}
  ) => {
    const available = await tools()
    signal.throwIfAborted()
    const connection = client
    if (!connection)
      throw new Error("Computer control connection is unavailable")
    const tool = available.find((candidate) => candidate.name === name)
    if (!tool)
      throw new Error(
        `Unknown computer action "${name}". Actions: ${available.map((candidate) => candidate.name).join(", ")}.`
      )
    const input = toolInputSchema.parse(tool.inputSchema)
    if (driverGrant instanceof CuLease) driverGrant.admit(name, inputArguments)
    const args = await resolveDriverPaths(inputArguments)
    if (tool.name === "get_window_state" && args.max_depth !== undefined && !input.properties?.max_depth)
      throw new ControlFault(
        "unsupported-operation",
        "This native driver does not advertise depth-limited reads. Update the driver or omit maxDepth; no observation was dispatched.",
        "not-dispatched"
      )
    if (tool.name === "click" && args.button === "middle" && !input.properties?.button)
      throw new ControlFault(
        "unsupported-operation",
        "This native driver does not advertise middle-click support; nothing was dispatched.",
        "not-dispatched"
      )
    if (
      (tool.name === "press_key" || tool.name === "hotkey") &&
      args.element_token !== undefined &&
      !input.properties?.element_token
    )
      throw new ControlFault(
        "unsupported-operation",
        "This native driver cannot address a keyboard action to a field; nothing was dispatched.",
        "not-dispatched"
      )
    delete args.session
    if (input.properties?.session) args.session = session
    const hasCursor = available.some(
      (candidate) => candidate.name === "set_agent_cursor_enabled"
    )
    if (
      hasCursor &&
      input.properties?.session &&
      cursorQuietedFor !== session &&
      !AGENT_CURSOR_TOOLS.has(tool.name) &&
      !SESSION_START_TOOLS.has(tool.name)
    )
      await quietAgentCursor(signal)
    // Mako's refusals come before the driver is asked: a fronting call
    // without its declaration, a background Cmd chord.
    const refusal = refusalFor(tool.name, computerArgumentsSchema.parse(args))
    if (refusal) throw new Error(refusal.message)
    const includeMarkdown = args.include_markdown === true
    const includeMenuBar = args.include_menu_bar === true
    for (const flag of makoFlagNames(tool.name)) delete args[flag]
    if (tool.name === "get_window_state" && args.max_elements === undefined)
      args.max_elements = DEFAULT_MAX_ELEMENTS
    const token = tokenSchema.safeParse(args.element_token)
    const snapshotId = token.success
      ? token.data.split(":")[0]
      : snapshotIdSchema.safeParse(args.snapshot_id).data
    const remembered = snapshotId ? snapshots.get(snapshotId) : undefined
    if (remembered) {
      if (input.properties?.pid && !positiveInteger.safeParse(args.pid).success)
        args.pid = remembered.pid
      if (
        input.properties?.window_id &&
        !positiveInteger.safeParse(args.window_id).success
      )
        args.window_id = remembered.window_id
    }
    let checkPlace = sdkPlace
    // Coordinates read off a screenshot are refused once its window moved, resized or got a sheet over it.
    if (COORDINATE_TOOLS.has(tool.name) && args.view !== undefined) {
      const given = args.view
      const view = ViewTokenSchema.safeParse(given).data
      delete args.view
      const shot = view ? windowStateViews.get(view) : undefined
      if (!shot)
        throw new ControlFault(
          "missing-view",
          `${JSON.stringify(String(view ?? given).slice(0, 40))} is not a view token from this session's get_window_state screenshot; pass the view of the screenshot these coordinates came from, or leave view out. Nothing was sent.`,
          "not-dispatched"
        )
      if (shot.pid !== args.pid || (args.window_id !== undefined && shot.windowId !== args.window_id))
        throw new ControlFault("stale-view", "That view token is from another window's screenshot; pass the view of this window's own. Nothing was sent.", "not-dispatched")
      checkPlace = () => assertPlace(shot.place, shot.pid, shot.windowId, signal)
      await checkPlace()
    }
    // The person sees which window Mako drives and may take it back: a paused or stopped Thread sends nothing more.
    const driverArgs = computerArgumentsSchema.parse(args)
    const driven = nativeDriveTarget(tool.name, driverArgs)
    if (driven) {
      const refused = driveRefusal(await nativeDrive.before(driven, signal))
      if (refused) throw refused
    }
    const capturedWindow = AppshotTargetSchema.safeParse({
      pid: args.pid,
      windowId: args.window_id,
    }).data
    const target = `Window ${String(args.window_id ?? "selected")} · app ${String(args.pid ?? "selected")}`
    const visit = observations.submit({
      operation: tool.name,
      target,
      status: "running",
      window: capturedWindow,
    })
    // While someone watches, the pointer glides to where this lands before it is sent (`native-pointer.ts`).
    const pointed = nativePointerGeometry.plan(tool.name, driverArgs)
    if (pointed) {
      // Drawn on the person's screen only where they can see it land: never over another window in front. Only asked
      // where a screen may show it, and never for long.
      const onScreen = nativePointer.screen
        ? await connection
            .callTool("list_windows", { on_screen_only: true }, { signal, timeout: VISIBILITY_LIMIT_MS })
            .then((reply) => reply.structuredContent, () => undefined)
        : undefined
      await nativePointer.before({ ...pointed, visible: nativePointVisible(onScreen, pointed) }, signal)
      signal.throwIfAborted()
    }
    // Nothing may wait for a pointer glide or a session renewal on the strength
    // of the earlier focus or Stop answer. Ask about Stop last.
    const checkInput = async () => {
      await checkPlace?.()
      if (args.delivery_mode === "foreground" && input.properties?.pid) {
        try {
          await verifyForegroundInput(connection, args, signal)
        } catch (error) {
          throw new ControlFault(
            "foreground-unavailable",
            error instanceof Error
              ? error.message
              : "Target focus could not be verified.",
            "not-dispatched"
          )
        }
      }
      if (driven) {
        const refused = driveRefusal(await nativeDrive.before(driven, signal, "check"))
        if (refused) throw refused
      }
      signal.throwIfAborted()
      if (closed || connection !== client)
        throw new ControlFault("session-closed", "The driver changed. Observe the exact window again. Nothing was sent.", "not-dispatched")
      if (snapshotId && remembered && (snapshots.get(snapshotId) !== remembered ||
          (driven && (driven.pid !== remembered.pid || (driven.windowId !== undefined && driven.windowId !== remembered.window_id)))))
        throw new ControlFault(
          "stale-reference",
          "The snapshot changed or belongs to a different window. Observe this window again. Nothing was sent.",
          "not-dispatched"
        )
    }
    if (driven || pointed || checkPlace) await checkInput()
    signal.throwIfAborted()
    const startedAt = Date.now()
    invocation.beforeDispatch?.(driverArgs)
    let reply: Awaited<ReturnType<ComputerDriverClient["callTool"]>>
    try {
      reply = driverArgs.session === session
        ? await callInSession(connection, tool.name, driverArgs, { signal, timeout: 60_000 }, hasCursor, checkInput)
        : await connection.callTool(tool.name, driverArgs, { signal, timeout: 60_000 })
    } catch (error) {
      if (error instanceof DriverNotDispatchedError)
        throw new ControlFault("driver-unavailable", error.message, "not-dispatched")
      if (!(error instanceof ComputerDriverExitedError) || closed) throw error
      throw NATIVE_READ_TOOLS.has(tool.name)
        ? new ControlFault(
            "driver-exited",
            "The native driver stopped during this read. No view was returned and nothing was dispatched; Mako restarts the driver on the next call, so observe again.",
            "rejected"
          )
        : new ControlFault(
            "driver-exited",
            "The native driver stopped while this action was in flight. It may have partly happened (for example, only some keys typed, or a key pressed without its release). Mako restarts the driver on the next call and never retries the action: observe the target before continuing.",
            "unknown"
          )
    }
    const raw = toolResultSchema.parse(reply)
    if (tool.name === "get_window_state") {
      rememberSnapshot(raw.structuredContent)
      nativePointerGeometry.remember(raw.structuredContent)
    }
    // A session start resets the session's cursor; quiet it again.
    if (hasCursor && SESSION_START_TOOLS.has(tool.name) && !raw.isError)
      await quietAgentCursor(signal)
    const projected =
      tool.name === "get_window_state"
        ? compactWindowState(raw, { includeMarkdown, includeMenuBar })
        : tool.name === "list_windows"
          ? withStructured(raw, withWindowKinds)
          : KEYBOARD_TOOLS.has(tool.name)
            ? withKeyRouteAdvice(raw)
            : raw
    // A call that took the screen says so and is counted; the driver's own
    // nudge towards the foreground never reaches the model.
    const fronted =
      !projected.isError &&
      deliveredForeground(tool.name, projected.structuredContent)
    if (fronted && frontingEvents < Number.MAX_SAFE_INTEGER) frontingEvents++
    const pid = positiveInteger.safeParse(args.pid).data
    const result = withStructured(projected, (value) => {
      const stripped = withoutEscalationNudge(value)
      if (!fronted) return stripped
      const receipt: StructuredContent = { ms: Date.now() - startedAt }
      if (pid !== undefined) receipt.pid = pid
      return { ...stripped, fronted: receipt }
    })
    const inline = result.content?.find((block) => block.type === "image")
    const file = captureFileSchema.safeParse(result.structuredContent).data
    // SDK screenshots and Appshots issue their own view after processing the picture. Only a raw
    // get_window_state needs a place read and a token here.
    if (invocation.viewOwner !== "sdk" && tool.name === "get_window_state" && !result.isError && (inline || file) && result.structuredContent) {
      const windowId = positiveInteger.safeParse(args.window_id).data
      const place = pid !== undefined && windowId !== undefined ? await currentPlace(pid, windowId, signal).catch(() => undefined) : undefined
      if (pid !== undefined && windowId !== undefined && place) {
        const view = randomUUID()
        windowStateViews.set(view, { pid, windowId, place })
        while (windowStateViews.size > 256) windowStateViews.delete(windowStateViews.keys().next().value!)
        result.structuredContent = { ...result.structuredContent, view }
      }
    }
    const image =
      ControlImageSchema.safeParse(inline).data ??
      (file
        ? await previewFromFile(
            file.screenshot_file_path,
            file.screenshot_mime_type
          )
        : undefined)
    observations.submit({
      operation: tool.name,
      target,
      status: result.isError ? "error" : "observed",
      image,
      window: capturedWindow,
    }, visit)
    return result
  }
  const invokeTool = driverInvoker()
  /**
   * An Electron or Chromium application launched with a private DevTools
   * port and registered with Mako's browser control, so its pages are
   * driven in the background through the browser object. The driver's own
   * launch_app refuses the flag on principle (an unproven user profile);
   * Mako launches the bundle itself the way it launches the driver, with
   * `open -g -n`, so the application never activates.
   */
  const launchWithPageRoute = async (
    rawArguments: ComputerArguments,
    signal: AbortSignal,
    beforeDispatch?: () => void
  ) => {
    const request = pageRouteLaunchSchema.parse(rawArguments)
    const bundleId = request.bundle_id
    if (!bundleId && !request.app_path)
      throw new Error(
        "launch_app with page_route: true needs bundle_id (or app_path to a .app bundle); a name is not exact enough to launch with a debugging port."
      )
    const port = await freePort()
    const label =
      request.app_path !== undefined
        ? basename(request.app_path, ".app")
        : (request.name ?? bundleId?.split(".").at(-1) ?? "app")
    const requestedIdentity = bundleId ?? label
    signal.throwIfAborted()
    beforeDispatch?.()
    const launch = await runCommand(
      "/usr/bin/open",
      [
        "-g",
        "-n",
        ...(request.app_path !== undefined
          ? ["-a", request.app_path]
          : ["-b", z.string().parse(bundleId)]),
        ...request.urls,
        "--args",
        ...request.additional_arguments,
        `--remote-debugging-port=${port}`,
      ],
      { timeout: 15_000 },
      signal
    )
    if (launch.exit_code !== 0)
      throw new Error(
        `launch_app could not open ${requestedIdentity}: ${launch.stderr.trim() || `open exited ${String(launch.exit_code)}`}`
      )
    const endpoint = await awaitDevTools(port, signal)
    if (!endpoint)
      throw new Error(
        `${requestedIdentity} was launched but no DevTools endpoint answered on 127.0.0.1:${port} within ${PAGE_ROUTE_WAIT_MS / 1000} s: it is not an Electron or Chromium application, or it ignored --remote-debugging-port. The application may be running; list_apps shows it, and the driver's own routes reach it.`
      )
    const pid = await listenerPid(port, signal)
    if (pid === undefined)
      throw new Error(
        `${requestedIdentity} answers on 127.0.0.1:${port} but no process owns the port; lsof could not read it.`
      )
    const application = await runningApplication(pid, signal)
    if (bundleId && application.bundle_id !== bundleId)
      throw new Error(
        `The DevTools endpoint belongs to ${application.bundle_id ?? "an unidentified application"} (pid ${String(pid)}), not requested bundle ${bundleId}; Mako refused the route.`
      )
    if (request.app_path) {
      const [requestedPath, ownerPath] = await Promise.all([
        realpath(request.app_path),
        realpath(application.bundle_path),
      ])
      if (requestedPath !== ownerPath)
        throw new Error(
          `The DevTools endpoint belongs to ${ownerPath} (pid ${String(pid)}), not requested application ${requestedPath}; Mako refused the route.`
        )
    }
    const identity = application.bundle_id ?? requestedIdentity
    // Its first document window, so the caller can act without a list.
    const deadline = Date.now() + WINDOW_WAIT_MS
    let windows: z.infer<typeof windowRowsSchema>["windows"]
    for (;;) {
      const listed = windowRowsSchema.safeParse(
        toolResultData(await invokeTool("list_windows", { pid }, signal))
      )
      windows = listed.success ? listed.data.windows : []
      if (
        windows.some((row) => row.kind !== "helper") ||
        Date.now() >= deadline
      )
        break
      await wait(200, signal)
    }
    const browserId = `app:${routeIdentity(identity)}:${String(pid)}:${randomUUID().slice(0, 8)}`
    let browser: string | null = null
    let note: string
    if (browserCall) {
      await browserCall(
        BrowserCommandSchema.parse({
          action: "attach",
          id: browserId,
          name: `${label} (pid ${pid})`,
          endpoint,
        }),
        signal
      )
      browser = browserId
      note = `Drive its pages with the browser object: browser.tabs({browser: ${JSON.stringify(browserId)}}), then browser.select, browser.observe, browser.click, browser.type, browser.press, browser.screenshot with the returned target. Keyboard and pointer land in the background; nothing here fronts the application.`
    } else {
      note =
        "No Mako task lent browser control to this server, so the endpoint is not registered as a browser; a CDP client can connect to it directly."
    }
    const route: PageRoute = {
      browser,
      endpoint,
      bundle_id: identity,
      name: label,
    }
    pageRoutes.set(pid, route)
    if (pageRoutes.size > MAX_RUNNING_FRONTS) {
      const oldest = pageRoutes.keys().next().value
      if (oldest !== undefined) await removePageRoute(oldest)
    }
    return {
      pid,
      bundle_id: bundleId ?? null,
      name: label,
      launch_state: windows.some((row) => row.kind !== "helper")
        ? "window_ready"
        : "running",
      windows,
      page_route: { browser, endpoint, note },
    }
  }
  const makoAction = async (
    action: string,
    args: ComputerArguments,
    signal: AbortSignal
  ) => {
    if (action === "script") {
      const input = scriptInputSchema.parse(args)
      observations.submit({
        operation: "script",
        target: input.language,
        status: "running",
      })
      const result = await runCommand(
        "/usr/bin/osascript",
        input.language === "jxa" ? ["-l", "JavaScript", "-"] : ["-"],
        { timeout: input.timeout_ms, input: input.source },
        signal
      )
      observations.submit({
        operation: "script",
        target: input.language,
        status: result.exit_code === 0 ? "observed" : "error",
      })
      return result
    }
    if (action === "shell") {
      const input = shellInputSchema.parse(args)
      observations.submit({
        operation: "shell",
        target: input.command.slice(0, 80),
        status: "running",
      })
      const result = await runCommand(
        "/bin/sh",
        ["-c", input.command],
        { timeout: input.timeout_ms, cwd: input.cwd },
        signal
      )
      observations.submit({
        operation: "shell",
        target: input.command.slice(0, 80),
        status: result.exit_code === 0 ? "observed" : "error",
      })
      return result
    }
    if (action === "page_routes") return pageRouteValue()
    throw new Error(`Unknown Mako action "${action}"`)
  }
  const pageTarget = (target: PageTarget) => {
    return BrowserTargetSchema.parse({
      browser: target.browser,
      tab: target.tab,
      generation: target.generation,
      lease: target.lease,
    })
  }
  const nativeWindows = async (
    pid: number,
    signal: AbortSignal
  ): Promise<z.infer<typeof windowRowsSchema>["windows"]> => {
    return windowRowsSchema.parse(
      controlData(await invokeTool("list_windows", { pid }, signal))
    ).windows
  }
  const controlData = (result: Parameters<typeof toolResultData>[0]) => {
    const refused = toolResultError(result)
    const refusal = result.isError
      ? nativeRefusalSchema.safeParse(result.structuredContent).data?.refusal
      : undefined
    if (refusal)
      throw new ControlFault(
        `native-${refusal.code.replaceAll("_", "-")}`,
        `${refusal.message || refused}${refusal.reason ? ` (${refusal.reason})` : ""}. The driver refused before sending any input; nothing was dispatched.${desktopAskHint(`${refusal.message} ${refusal.reason ?? ""} ${refused ?? ""}`, linuxDesktop())}`,
        "not-dispatched"
      )
    if (refused !== undefined) {
      const message = refused.includes("AXUIElementPerformAction") && refused.includes("-25204")
        ? `${refused}. The app may have acted without acknowledging the request. Observe the window and any new dialog before deciding whether to repeat the action.`
        : `${refused}${desktopAskHint(refused, linuxDesktop())}`
      throw new ControlFault("native-driver-error", message, "unknown")
    }
    return toolResultData(result)
  }
  const nativeCapabilities = async (
    target: WindowControlTarget,
    signal: AbortSignal
  ) => {
    const windows = await nativeWindows(target.pid, signal)
    const exact = windows.find(
      (window) => window.window_id === target.window_id
    )
    const capabilities = windowCapabilities({
      platform: nodePlatform(),
      target,
      // This is an admission hint, not proof of keyboard ownership. A transient
      // off-screen row need not block the route; the driver's fresh AX/window
      // preflight still refuses competing destinations before posting input.
      // Unknown visibility remains a possible competitor.
      documentWindows: windows.filter(
        (window) => window.kind === "document" && window.is_on_screen !== false
      ).length,
      onScreen: exact?.is_on_screen ?? null,
      pageBrowser: pageRoutes.get(target.pid)?.browser ?? undefined,
    })
    const available = await tools()
    const recording = available.find((tool) => tool.name === "start_recording")
    return {
      ...capabilities,
      screenshot: {
        scope: "exact-window",
        formats: ["png", "jpeg"],
        coordinates: "returned-image-pixels",
        element: false,
        maxSide: { min: 256, max: 4096, enlarges: false },
      },
      recording: recordingDesktop
        ? {
            // Mako records it with the video helper: the window on X11, the monitor the person shares on Wayland.
            state: "preflight-required",
            scope: recordingDesktop.session === "x11" ? "exact-window" : "display",
            maxFps: HELPER_RECORDING_MAX_FPS,
            cursor: recordingDesktop.session === "x11" ? "dispatched-pointer" : "screen-pointer",
            requires: recordingDesktop.session === "x11" ? ["mako-video"] : ["mako-video with ScreenCast portal capture", "the person's consent to share the screen, asked once"],
            completion: "record().stop() then recording.status()",
          }
        : {
            state: recording?.inputSchema.properties?.window_target
              ? "preflight-required"
              : "driver-update-required",
            scope: "exact-window",
            maxFps: nativeRecordingRate(recording).maxFps,
            cursor: "dispatched-pointer",
            requires: ["mako-video", "supported native window capture"],
            completion: "record().stop() then recording.status()",
          },
    }
  }
  const controlTargets = async (
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const request = controlInput(
      ControlTargetsRequestSchema.safeParse(raw),
      "discovery request",
      "Use control.apps(), control.windows(pid), control.browsers() or control.tabs(browserId)."
    )
    if (request.kind === "browsers") {
      if (!browserCall)
        return {
          kind: request.kind,
          available: false,
          browsers: [],
          next: "Browser control exists only inside a Mako task; nothing here can connect a browser.",
        }
      const browsers = browserRowsSchema.parse(
        await browserCall(
          BrowserCommandSchema.parse({ action: "status" }),
          signal
        )
      )
      return {
        kind: request.kind,
        available: true,
        browsers: browsers.map((browser) => ({ ...browser, next: browserNext(browser) })),
      }
    }
    if (request.kind === "pages") {
      if (!browserCall)
        throw new Error("Page control is unavailable outside a Mako task")
      const listed = await browserCall(
        BrowserCommandSchema.parse({
          action: "tabs",
          browser: request.browser,
        }),
        signal
      )
      const parsed = z
        .array(z.object({ targetId: z.string(), type: z.string(), title: z.string(), url: z.string(), selectable: z.boolean(), claimed: z.boolean() }).loose())
        .safeParse(listed)
      if (request.all || !parsed.success) return { kind: request.kind, browser: request.browser, pages: listed }
      const pages = parsed.data
      const tabs = pages.filter((page) => page.selectable)
      const shown: JsonObject = {
        kind: request.kind,
        browser: request.browser,
        pages: tabs.map((page) => ({ tab: page.targetId, title: page.title.slice(0, 200), url: page.url.slice(0, 500), claimed: page.claimed })),
      }
      if (pages.length > tabs.length)
        shown.hidden = `${pages.length - tabs.length} workers, frames and other non-page targets; control.tabs(browser,{all:true}) lists them`
      return shown
    }
    if (request.kind === "apps") {
      const listed = controlData(await invokeTool("list_apps", {}, signal))
      const apps = z.array(z.object({ pid: z.number().nullish(), name: z.string().nullish(), running: z.boolean().optional(), active: z.boolean().optional(), bundle_id: z.string().nullish() }).loose()).safeParse(listed.apps)
      if (request.all || !apps.success) return listed
      const running = apps.data.filter((app) => app.running !== false && app.pid)
      const shown: JsonObject = {
        apps: running.map((app) => {
          const entry: JsonObject = { name: app.name ?? "", pid: app.pid! }
          if (app.bundle_id) entry.bundle_id = app.bundle_id
          if (app.active) entry.active = true
          return entry
        }),
      }
      if (apps.data.length > running.length)
        shown.hidden = `${apps.data.length - running.length} installed apps that are not running; control.apps({all:true}) lists them`
      return shown
    }
    const windows = await nativeWindows(request.pid, signal)
    if (windows.length) return { kind: request.kind, pid: request.pid, windows }
    return {
      kind: request.kind,
      pid: request.pid,
      windows,
      next: processRunning(request.pid)
        ? `Process ${request.pid} owns no native windows right now, so there is nothing to bind; this is not a permission refusal. Web and headless hosts, including Mako's own --web desk, have none: use control.browsers() and its desk entry. An app still launching may add windows; call control.windows(${request.pid}) again.`
        : `No process ${request.pid} is running. Use control.apps() for current PIDs.`,
    }
  }
  const controlObserve = async (
    raw: ComputerArguments,
    signal: AbortSignal,
    settleBy = Date.now() + ORPHAN_SETTLE_LIMIT_MS
  ): Promise<z.infer<typeof ControlObservationSchema>> => {
    const request = controlInput(
      ControlObserveRequestSchema.safeParse(raw),
      "observation options",
      'Use observe({max:50,match:{role:"button",name:"Save"}}), or match:{role:"button"} for every button; optional keys: within, query (text search over role, name, value and visible text), interactive. Each within scope is an observed role and its name, for example within:[{role:"form",name:"Shipping"}], or the role alone when the page has one, such as within:[{role:"main"}]; a string name is exact, and name:{prefix}, {contains} or {regex,flags} match live text. Native windows also accept maxDepth:1..25 to bound traversal; browser pages do not.'
    )
    const scope: ComputerArguments = { within: request.within }
    if (request.match) scope.match = request.match
    if (request.maxDepth !== undefined) scope.maxDepth = request.maxDepth
    const key = controlTargetKey(request.target)
    // Reading a page changes nothing in it, so its refs and screenshot view
    // stay valid; a native snapshot supersedes the driver's tokens.
    if (request.target.kind !== "page") invalidateControlTarget(key)
    if (request.target.kind === "page") {
      if (!browserCall)
        throw new Error("Page control is unavailable outside a Mako task")
      const value = pageViewSchema.parse(
        await browserCall(
          BrowserCommandSchema.parse({
            action: "observe",
            target: pageTarget(request.target),
            maxNodes: request.max,
            within: request.within,
            match: request.match,
            query: request.query,
            interactiveOnly: request.interactive,
            offset: request.offset,
          }),
          signal
        )
      )
      const info = pageInfoSchema.safeParse(value.info).data?.targetInfo
      const lines = pageOutlineLines(value.nodes, {
        flat: request.interactive || request.query !== undefined || request.match !== undefined,
      })
      const nodes = value.nodes.map((raw) => {
        const node = { ...raw }
        for (const state of [
          "checked",
          "disabled",
          "focused",
          "expanded",
          "selected",
          "required",
          "pressed",
          "readonly",
          "invalid",
          "modal",
          "multiselectable",
        ])
          if (node[state] === "true" || node[state] === "false")
            node[state] = node[state] === "true"
        return node
      })
      const coverage = {
        complete:
          value.omitted === 0 &&
          value.nextOffset == null &&
          !value.offset &&
          !request.query &&
          !request.interactive,
        omitted: value.omitted ?? null,
        textComplete: value.truncatedTextFields === 0,
      }
      controlViews.set(key, { observation: value.observation, lines })
      rememberControlRefs(request.target, value.observation, nodes.flatMap((node) => (node.ref ? [node.ref] : [])))
      const result: ComputerArguments = {
        target: request.target,
        route: "page",
        observation: value.observation,
        lineage: value.lineage ?? null,
        lines,
        nodes,
        coverage,
        scope,
        viewport: value.viewport ?? null,
      }
      if (info) result.page = { title: info.title, url: info.url }
      if (value.offset) result.offset = value.offset
      if (value.lineage === undefined) delete result.lineage
      if (value.matched !== undefined) result.matched = value.matched
      if (value.nextOffset !== undefined) result.nextOffset = value.nextOffset
      if (value.omitted !== undefined) result.omitted = value.omitted
      const observation = ControlObservationSchema.parse(result)
      reconcileControlTarget(request.target)
      return observation
    }
    // A failed refresh must not leave older controls actionable. Clear this
    // only after a complete, validated observation below.
    controlUncertain.add(key)
    const observationArgs: ComputerArguments = {
      pid: request.target.pid,
      window_id: request.target.window_id,
      max_elements: request.within.length || request.match ? 1000 : request.max,
      include_screenshot: false,
    }
    if (request.maxDepth !== undefined) observationArgs.max_depth = request.maxDepth
    const snapshot =
      controlData(
        await invokeTool(
          "get_window_state",
          observationArgs,
          signal
        )
      )
    const parsedSnapshot = nativeViewSchema.safeParse(snapshot)
    if (!parsedSnapshot.success) {
      if (snapshot.degraded === true)
        throw new ControlFault(
          "observation-unavailable",
          "The native driver could not provide accessibility controls for this window. A sheet may expose its controls through its parent window; observe that parent, or request a screenshot explicitly. No usable observation was created.",
          "rejected"
        )
      throw new ControlFault(
        "invalid-driver-response",
        "The native driver returned an invalid accessibility snapshot. Observe this window again before using its controls. No usable observation was created.",
        "unknown"
      )
    }
    const state = parsedSnapshot.data
    if ((state.pid !== undefined && state.pid !== request.target.pid) ||
        (state.window_id !== undefined && state.window_id !== request.target.window_id))
      throw new ControlFault("stale-target", "The driver returned a different window. Observe the exact window again.", "not-dispatched")
    const availableLines = elementLines(state.elements, {
      interactive: request.interactive,
      query: request.query,
    })
    const visibleRefs = new Set(
      availableLines.map((line) => {
        try {
          return controlLineRef(line)
        } catch {
          return ""
        }
      })
    )
    const nativePageBrowser = pageRoutes.get(request.target.pid)?.browser
    const ancestors: Array<{ depth: number; role: string }> = []
    const allNodes = state.elements.flatMap((raw) => {
      const parsed = nativeElementSchema.safeParse(raw)
      if (!parsed.success) return []
      const element = parsed.data
      const node: z.infer<typeof ControlObservationSchema>["nodes"][number] = {
        depth: element.depth,
        role: nativeRole(element.role),
        nativeRole: element.role,
        name: element.label ?? "",
      }
      if (element.element_token) node.ref = element.element_token
      while (ancestors.length && ancestors.at(-1)!.depth >= node.depth)
        ancestors.pop()
      const web =
        element.in_web_content === true ||
        ancestors.some((ancestor) => nativeRole(ancestor.role) === "WebArea")
      ancestors.push({ depth: node.depth, role: element.role })
      if (
        element.editable !== false &&
        ["TextField", "TextArea", "SearchField", "ComboBox"].includes(
          node.role ?? ""
        )
      ) {
        node.inputRoute = web ? "page" : "accessibility"
        if (web && nativePageBrowser) node.pageBrowser = nativePageBrowser
      }
      if (element.value != null) {
        node.value = String(element.value)
        // Older drivers normalize whitespace and substitute placeholders.
        node.valueExact = element.value_exact === true
      }
      if (element.focused !== undefined) node.focused = element.focused
      if (element.editable !== undefined) node.editable = element.editable
      if (element.enabled !== undefined) node.disabled = !element.enabled
      if (element.selected !== undefined) node.selected = element.selected
      return [node]
    })
    const scoped = scopeControlNodes(allNodes, request).filter(
      (node) =>
        !(request.interactive || request.query) ||
        visibleRefs.has(node.ref ?? "")
    )
    let orphan = orphanedInput.get(key)
    if (!orphan && orphanedUnscoped && !nativeReconciled.has(key))
      orphanedInput.set(key, (orphan = { at: 0 }))
    if (orphan) {
      const signature = JSON.stringify(
        allNodes.map((node) => ({ ...node, ref: undefined }))
      )
      const now = Date.now()
      if (orphan.signature !== signature) Object.assign(orphan, { signature, at: now })
      if (now - orphan.at < ORPHAN_SETTLE_MS) {
        if (now >= settleBy)
          throw new ControlFault(
            "target-unsettled",
            `This window kept changing for ${ORPHAN_SETTLE_LIMIT_MS / 1000} s after the native driver stopped, so the interrupted action may still be running. No observation was created and nothing was dispatched; observe again later.`,
            "rejected"
          )
        await wait(orphan.at + ORPHAN_SETTLE_MS - now, signal)
        return controlObserve(raw, signal, settleBy)
      }
      orphanedInput.delete(key)
    }
    const nodes = scoped.slice(0, request.max)
    const aliases: Array<{ ref: string; token: string }> = []
    for (const node of nodes)
      if (node.ref) {
        const ref = driverGrant instanceof CuLease ? "n" + node.ref.split(":")[1] : `n${++nativeAliasCount}`
        aliases.push({ ref, token: node.ref })
        node.ref = aliases.at(-1)!.ref
      }
    const webRefs = new Set(
      nodes.filter((node) => node.inputRoute === "page").map((node) => node.ref)
    )
    const lines = nodes.flatMap((node) =>
      pageElementLines([node]).map((line) => {
        if (node.inputRoute === "page") line += " [text input: page route]"
        if (node.valueExact === false) line += " [value is display-only]"
        return line
      })
    )
    controlViews.set(key, { observation: state.snapshot_id, lines })
    rememberControlRefs(request.target, state.snapshot_id, aliases)
    for (const ref of webRefs) {
      if (!ref) continue
      const remembered = controlRefs.get(ref)
      if (remembered) remembered.webText = true
    }
    const observation = ControlObservationSchema.parse({
      target: request.target,
      observation: state.snapshot_id,
      scope,
      nodes,
      lines,
      coverage: {
        complete:
          state.elements_complete === true &&
          scoped.length <= request.max &&
          !request.query &&
          !request.interactive,
        omitted:
          state.total_element_count === undefined
            ? null
            : Math.max(
                0,
                state.total_element_count -
                  state.elements.length -
                  state.menu_bar_elements_omitted +
                  Math.max(0, scoped.length - nodes.length)
              ),
        textComplete: state.truncated !== true,
      },
    })
    const lineage = z.string().optional().parse(state.lineage)
    if (lineage !== undefined) observation.lineage = lineage
    reconcileControlTarget(request.target)
    return observation
  }
  const dispatchControlOperation = async (
    target: ControlTarget | undefined,
    operation: z.infer<typeof ControlDispatchRequestSchema>["operation"],
    signal: AbortSignal,
    onDispatch: () => void,
    checkPlace?: () => Promise<void>
  ): Promise<z.infer<typeof z.json>> => {
    if (operation.kind === "command") {
      const action = operation.language === "shell" ? "shell" : "script"
      const args: ComputerArguments =
        operation.language === "shell"
          ? { command: operation.source }
          : { language: operation.language, source: operation.source }
      if (operation.language === "shell" && operation.cwd)
        args.cwd = operation.cwd
      return z.json().parse(await makoAction(action, args, signal))
    }
    if (!target) throw new Error("This control operation requires a target")
    if (target.kind === "page") {
      if (!browserCall)
        throw new Error("Page control is unavailable outside a Mako task")
      const handle = pageTarget(target)
      if (operation.kind === "set-text")
        return browserCall(
          BrowserCommandSchema.parse({
            action: "type",
            target: handle,
            ref: operation.ref,
            text: operation.text,
            clear: true,
          }),
          signal
        )
      if (operation.kind === "activate")
        return browserCall(
          BrowserCommandSchema.parse({
            action: "click",
            target: handle,
            at: { ref: operation.ref },
          }),
          signal
        )
      if (operation.kind === "press-key")
        return browserCall(
          BrowserCommandSchema.parse({
            action: "press",
            target: handle,
            key: operation.key,
            modifiers: operation.modifiers.map((modifier) => {
              const lower = modifier.toLowerCase()
              if (lower === "cmd" || lower === "meta") return "Meta"
              if (lower === "ctrl" || lower === "control") return "Control"
              if (lower === "alt" || lower === "option") return "Alt"
              if (lower === "shift") return "Shift"
              throw new Error(`Unknown key modifier "${modifier}"`)
            }),
            ref: operation.ref,
          }),
          signal
        )
      if (operation.kind === "pointer")
        return browserCall(
          BrowserCommandSchema.parse({
            action: "click",
            target: handle,
            at: operation.at,
            button: operation.button,
            count: operation.count,
          }),
          signal
        )
      if (operation.kind === "scroll")
        return browserCall(
          BrowserCommandSchema.parse({
            action: "scroll",
            target: handle,
            at: operation.at,
            deltaX: operation.deltaX,
            deltaY: operation.deltaY,
          }),
          signal
        )
      return browserCall(
        BrowserCommandSchema.parse({
          action: "selectOption",
          target: handle,
          ref: operation.ref,
          value: operation.value,
          label: operation.label,
        }),
        signal
      )
    }
    if (
      operation.kind === "pointer" &&
      (operation.count === 3 ||
        (operation.button !== "left" && operation.count !== 1))
    )
      throw new Error(
        "This native pointer combination is unsupported; nothing was dispatched"
      )
    const invokeTool = driverInvoker(checkPlace)
    const base = { pid: target.pid, window_id: target.window_id }
    const native = (name: string, args: ComputerArguments) =>
      invokeTool(name, args, signal, { beforeDispatch: onDispatch })
    if (operation.kind === "set-text")
      return controlData(
        await native("set_value", {
          ...base,
          element_token: operation.ref,
          value: operation.text,
        })
      )
    if (operation.kind === "activate")
      return controlData(
        await native("click", { ...base, element_token: operation.ref })
      )
    if (operation.kind === "press-key") {
      const args: ComputerArguments = { ...base }
      if (operation.ref) args.element_token = operation.ref
      if (operation.modifiers.length > 0)
        args.keys = [...operation.modifiers, operation.key]
      else args.key = operation.key
      const action = operation.modifiers.length > 0 ? "hotkey" : "press_key"
      return controlData(await native(action, args))
    }
    if (operation.kind === "pointer") {
      const args =
        "ref" in operation.at
          ? { ...base, element_token: operation.at.ref }
          : { ...base, x: operation.at.x, y: operation.at.y }
      if (operation.button === "middle")
        return controlData(await native("click", { ...args, button: "middle" }))
      const action =
        operation.button === "right"
          ? "right_click"
          : operation.count === 2
            ? "double_click"
            : "click"
      return controlData(await native(action, args))
    }
    if (operation.kind === "scroll") {
      const args: ComputerArguments = {
        ...base,
        delta_x: operation.deltaX,
        delta_y: operation.deltaY,
      }
      if (operation.at && "ref" in operation.at)
        args.element_token = operation.at.ref
      else if (operation.at) {
        args.x = operation.at.x
        args.y = operation.at.y
      }
      return controlData(await native("scroll", args))
    }
    const value = z.string().parse(operation.value ?? operation.label)
    return controlData(
      await native("set_value", { ...base, element_token: operation.ref, value })
    )
  }
  const watchNativeTopology = async (
    target: WindowControlTarget,
    actionId: string,
    baseline: Set<number>
  ) => {
    const signal = AbortSignal.timeout(1_200)
    let known = baseline
    try {
      while (!signal.aborted) {
        await wait(100, signal)
        const rows = await nativeWindows(target.pid, signal)
        const next = new Set(
          rows.flatMap((row) =>
            row.window_id === undefined ? [] : [row.window_id]
          )
        )
        const opened = [...next].filter((id) => !known.has(id))
        const closedWindows = [...known].filter((id) => !next.has(id))
        if (opened.length > 0 || closedWindows.length > 0)
          pushControlEvent(target, "topology", {
            action_id: actionId,
            opened,
            closed: closedWindows,
          })
        known = next
      }
    } catch {
      if (!signal.aborted) {
        const key = controlTargetKey(target)
        invalidateControlTarget(key)
        controlUncertain.add(key)
        pushControlEvent(target, "guard-unavailable", {
          action_id: actionId,
          recovery: "observe-target",
        })
        return
      }
    }
    pushControlEvent(target, "guard-settled", { action_id: actionId })
  }
  const operationRefs = (
    operation: z.infer<typeof ControlDispatchRequestSchema>["operation"]
  ): string[] => {
    if (
      operation.kind === "set-text" ||
      operation.kind === "activate" ||
      operation.kind === "select-option"
    )
      return [operation.ref]
    if (operation.kind === "press-key")
      return operation.ref ? [operation.ref] : []
    if (
      (operation.kind === "pointer" || operation.kind === "scroll") &&
      operation.at &&
      "ref" in operation.at
    )
      return [operation.at.ref]
    return []
  }
  const validateControlRefs = (
    target: ControlTarget | undefined,
    operation: z.infer<typeof ControlDispatchRequestSchema>["operation"]
  ) => {
    if (
      (operation.kind === "pointer" || operation.kind === "scroll") &&
      operation.at &&
      "x" in operation.at
    ) {
      const latest = target && controlVisuals.get(controlTargetKey(target))?.view
      if (!target || !operation.at.view || latest !== operation.at.view) {
        const prefer = "Prefer a ref or locator when the element is in the observation; nothing was dispatched."
        if (!operation.at.view)
          throw new ControlFault("missing-view", `Coordinates need the view token of this target's screenshot: const shot=await handle.screenshot(); click({x,y,view:shot.view}). ${prefer}`, "not-dispatched")
        if (!issuedViews.has(operation.at.view))
          throw new ControlFault("missing-view", `${JSON.stringify(operation.at.view.slice(0, 40))} is not a view token; pass shot.view from this target's latest screenshot(). ${prefer}`, "not-dispatched")
        throw new ControlFault(
          "stale-view",
          `That view token is from an earlier screenshot${latest ? "" : ", and an action since has changed this target"}; capture it again and use the new shot.view. ${prefer}`,
          "not-dispatched"
        )
      }
    }
    const refs = operationRefs(operation)
    if (refs.length === 0) return
    if (!target) throw new Error("A ref requires an exact control target")
    const key = controlTargetKey(target)
    const current = controlViews.get(key)
    for (const ref of refs) {
      const binding = controlRefs.get(ref)
      if (
        !binding ||
        binding.target !== key ||
        (target.kind !== "page" && binding.observation !== current?.observation)
      )
        throw new ControlFault(
          "stale-reference",
          binding && binding.target !== key
            ? `Ref "${ref}" belongs to another target; use this target's own refs. Nothing was dispatched.`
            : target.kind === "page" && !issuedPageRefs.get(key)?.has(ref)
              ? `No read of this tab has printed ref "${ref}"; use a ref from its latest observe(), or a locator. Nothing was dispatched.`
              : target.kind === "page"
              ? `Ref "${ref}" is not from a read of this tab since it last changed${lastControlChange.has(key) ? ` (${lastControlChange.get(key)})` : ""}; every call that can change a page expires its refs. Observe again, or use a locator, which reads fresh; nothing was dispatched.`
              : `Ref "${ref}" is not from this window's latest observation${supersededBy.has(key) ? ` (${supersededBy.get(key)})` : ""}. Observe the exact target again; nothing was dispatched.`,
          "not-dispatched"
        )
    }
  }
  const controlDispatch = async (
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const request = controlInput(
      ControlDispatchRequestSchema.safeParse(raw),
      "action request",
      'Use an exact target and operation:{kind,...}; see mako-control api --topic actions for action signatures.'
    )
    if (driverGrant instanceof CuLease && request.operation.kind !== "activate")
      throw new ControlFault("cu-unavailable", "Only an approved activation can be dispatched here.", "not-dispatched")
    const key = request.target ? controlTargetKey(request.target) : undefined
    if (request.target && controlNeedsObservation(request.target))
      throw new ControlFault(
        "observation-required",
        "Previous action needs verification. Observe this exact target before another mutation; nothing was dispatched.",
        "not-dispatched"
      )
    validateControlRefs(request.target, request.operation)
    if (
      request.target?.kind === "window" &&
      request.operation.kind === "set-text" &&
      controlRefs.get(request.operation.ref)?.webText
    ) {
      const browser = pageRoutes.get(request.target.pid)?.browser
      const recovery = browser
        ? `Discover the exact page with control.tabs(${JSON.stringify(browser)}), claim it, observe and fill its own ref.`
        : "Use a connected page handle for this web content; no page connection is registered for this app."
      throw new ControlFault(
        "page-input-required",
        `This text field is inside web content. Native AX value writes are not reliable here. ${recovery} Nothing was dispatched.`,
        "not-dispatched"
      )
    }
    const capabilities =
      request.target?.kind === "window"
        ? request.operation.kind === "set-text" ||
          request.operation.kind === "activate" ||
          request.operation.kind === "select-option"
          ? windowCapabilities({
              platform: nodePlatform(),
              target: request.target,
              documentWindows: 1,
              onScreen: null,
              pageBrowser:
                pageRoutes.get(request.target.pid)?.browser ?? undefined,
            })
          : await nativeCapabilities(request.target, signal)
        : undefined
    const plan = planControlOperation(
      request.target,
      request.operation,
      capabilities
    )
    if (plan.status !== "selected")
      throw new ControlFault(
        "unsupported",
        `Nothing was dispatched: ${JSON.stringify(plan)}`,
        "not-dispatched"
      )
    validateControlRefs(request.target, request.operation)
    if (key && controlMutations.has(key))
      throw new ControlFault(
        "target-busy",
        "This target still has a pending mutation; nothing was dispatched.",
        "not-dispatched"
      )
    let checkPlace: (() => Promise<void>) | undefined
    let operation = request.operation
    if (
      request.target?.kind === "window" &&
      (operation.kind === "pointer" || operation.kind === "scroll") &&
      operation.at &&
      "x" in operation.at
    ) {
      const geometry = controlVisuals.get(
        controlTargetKey(request.target)
      )?.native
      if (!geometry)
        throw new ControlFault(
          "stale-view",
          "Capture this exact window before using coordinates. Nothing was dispatched.",
          "not-dispatched"
        )
      operation = {
        ...operation,
        at: { ...operation.at, ...nativeCapturePoint(geometry, operation.at) },
      }
      const { pid, window_id } = request.target
      const taken = controlVisuals.get(controlTargetKey(request.target))?.place
      if (taken) {
        checkPlace = () => assertPlace(taken, pid, window_id, signal)
        await checkPlace()
      }
    }
    const change = operationLabel(operation)
    // Starting the mutation expires this window's aliases; resolve them first.
    if (request.target?.kind === "window") operation = withNativeTokens(operation)
    const endMutation = key ? beginControlMutation(key, change) : undefined
    let result: JsonValue
    let settling: NativeSettling | undefined
    let focusChange: NativeFocusChange | undefined
    // Native calls report the moment input leaves Mako; page and command
    // backends classify their own failures.
    let dispatched = request.target?.kind !== "window"
    try {
      result = z
        .json()
        .parse(
          await dispatchControlOperation(request.target, operation, signal, () => {
            dispatched = true
          }, checkPlace)
        )
      if (signal.aborted)
        throw new ControlFault(
          "cancelled",
          "Input was dispatched before cancellation. Observe the exact target before continuing.",
          "unknown"
        )
      if (request.target?.kind === "window") {
        const native = z
          .object({
            settling: NativeSettlingSchema.optional(),
            focus_change: NativeFocusChangeSchema.optional(),
          })
          .parse(result)
        settling = native.settling
        focusChange = native.focus_change
        // Input was dispatched. A focus interruption requires a fresh view,
        // never an automatic retry or continuation on the old target state.
        if (focusChange && key) controlUncertain.add(key)
      }
    } catch (error) {
      const detail = controlFaultData(error)
      if (!dispatched)
        throw new ControlFault(
          detail?.code ?? "native-preflight-failed",
          error instanceof Error ? error.message : "Native preflight failed",
          "not-dispatched"
        )
      if (key && (!detail || detail.outcome === "unknown"))
        controlUncertain.add(key)
      if (key && detail?.code === "driver-exited")
        orphanedInput.set(key, { at: 0 })
      throw new ControlFault(
        detail?.code ?? "dispatch-failed",
        error instanceof Error ? error.message : "Control dispatch failed",
        detail?.outcome ?? "unknown"
      )
    } finally {
      endMutation?.()
    }
    const evidence = actionReceipt(
      request.operation.kind,
      {},
      undefined,
      result
    )
    const actionId = randomUUID()
    let guard: ComputerArguments = { status: "settled" }
    if (
      asyncNativeGuard &&
      request.target?.kind === "window" &&
      plan.topology !== "none"
    ) {
      try {
        const rows = await nativeWindows(request.target.pid, signal)
        const baseline = new Set(
          rows.flatMap((row) =>
            row.window_id === undefined ? [] : [row.window_id]
          )
        )
        guard = {
          status: "watching",
          action_id: actionId,
          until: Date.now() + 1_200,
        }
        void watchNativeTopology(request.target, actionId, baseline)
      } catch {
        // Monitoring failed after input completed. Preserve the dispatched
        // receipt, but require fresh target evidence before continuing.
        if (key) controlUncertain.add(key)
        guard = {
          status: "unavailable",
          action_id: actionId,
          recovery: "observe-target",
        }
        pushControlEvent(request.target, "guard-unavailable", {
          action_id: actionId,
        })
      }
    }
    const receipt: ComputerArguments = {
      status: "dispatched",
      actionId,
      route: plan.route,
      delivery: evidence.delivery,
      verification: "not-requested",
      guard,
    }
    if (settling) receipt.settling = settling
    if (focusChange) receipt.focus_change = focusChange
    if (request.operation.kind === "command") receipt.result = result
    return receipt
  }
  const controlEventValue = async (
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const request = controlInput(
      ControlEventsRequestSchema.safeParse(raw),
      "event options",
      "Use handle.events({after:0,limit:20}); after and limit are numbers."
    )
    if (request.target.kind === "page") {
      if (!browserCall)
        throw new Error("Page control is unavailable outside a Mako task")
      return browserCall(
        BrowserCommandSchema.parse({
          action: "events",
          target: pageTarget(request.target),
          after: request.after,
          limit: request.limit,
        }),
        signal
      )
    }
    const key = controlTargetKey(request.target)
    const events = controlEvents
      .filter((event) => event.target === key && event.cursor > request.after)
      .slice(0, request.limit)
    return {
      events,
      next:
        events.at(-1)?.cursor ?? Math.max(request.after, controlEventCursor),
    }
  }
  const controlRaw = async (
    backend: "native" | "page",
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const request = controlInput(
      ControlRawRequestSchema.safeParse({ ...raw, backend }),
      "raw call",
      "Use handle.raw(name,args) with a method name and JSON object; consult control help for its schema."
    )
    if (backend === "native") {
      const readOnly = NATIVE_READ_TOOLS.has(request.name)
      const elementToken = z.string().safeParse(request.args.element_token)
      if (elementToken.success) request.args.element_token = nativeToken(elementToken.data)
      const token = tokenSchema.safeParse(request.args.element_token).data
      const snapshotId =
        token?.split(":")[0] ??
        snapshotIdSchema.safeParse(request.args.snapshot_id).data
      const remembered = snapshotId ? snapshots.get(snapshotId) : undefined
      const target = ControlTargetSchema.safeParse({
        kind: "window",
        pid: request.args.pid ?? remembered?.pid,
        window_id: request.args.window_id ?? remembered?.window_id,
      }).data
      const key = target ? controlTargetKey(target) : undefined
      const nativeKeys = () =>
        [
          ...new Set([
            ...controlViews.keys(),
            ...controlVisuals.keys(),
            ...controlUncertain,
          ]),
        ].filter(
          (candidate) =>
            ControlTargetSchema.parse(JSON.parse(candidate)).kind === "window"
        )
      if (
        !readOnly &&
        (target
          ? controlNeedsObservation(target)
          : unscopedNativeUncertain ||
            nativeKeys().some((candidate) => controlUncertain.has(candidate)))
      )
        throw new ControlFault(
          "observation-required",
          "An action outcome is unknown. Observe an exact window, then use its handle for input. An observation cannot authorize input to an unspecified window; nothing was dispatched.",
          "not-dispatched"
        )
      let affected: string[] = []
      let dispatched = false
      const beforeDispatch = () => {
        affected = key ? [key] : nativeKeys()
        // A raw snapshot supersedes the driver's tokens even without input.
        if (!readOnly || request.name === "get_window_state")
          for (const candidate of affected) invalidateControlTarget(candidate)
        dispatched = true
      }
      const launchPage =
        request.name === "launch_app" && request.args.page_route === true
      try {
        const args = { ...request.args }
        if (launchPage) delete args.page_route
        const result = launchPage
          ? await launchWithPageRoute(args, signal, beforeDispatch)
          : controlData(
              await invokeTool(request.name, args, signal, { beforeDispatch })
            )
        if (signal.aborted)
          throw new ControlFault(
            "cancelled",
            "Native call completed after cancellation. Observe the exact target before continuing.",
            "unknown"
          )
        return result
      } catch (cause) {
        if (!dispatched)
          throw new ControlFault(
            controlFaultData(cause)?.code ?? "native-preflight-failed",
            cause instanceof Error ? cause.message : "Native preflight failed",
            "not-dispatched"
          )
        // A refusal to list windows or attach the browser says nothing about whether open launched the app.
        const error = launchPage
          ? new ControlFault(
              controlFaultData(cause)?.code ?? "launch-unconfirmed",
              `The application may already be running. Observe the exact window before continuing. ${cause instanceof Error ? cause.message : "Page route setup failed."}`,
              "unknown"
            )
          : cause
        const detail = controlFaultData(error)
        if (!readOnly && (!detail || detail.outcome === "unknown")) {
          const orphaned = detail?.code === "driver-exited"
          for (const candidate of affected) {
            controlUncertain.add(candidate)
            if (orphaned) orphanedInput.set(candidate, { at: 0 })
          }
          if (!target) {
            unscopedNativeUncertain = true
            nativeReconciled.clear()
            if (orphaned) orphanedUnscoped = true
          }
        }
        if (!detail && signal.aborted)
          throw new ControlFault("cancelled", "Native call cancelled after dispatch. Observe the exact target before continuing.", "unknown")
        throw error
      }
    }
    const command = controlInput(
      BrowserCommandSchema.safeParse({
        ...request.args,
        action: request.name,
      }),
      "page call",
      "Use the documented tab method and options. help({topic:'page'}) lists signatures; help({domain,method}) describes raw CDP."
    )
    if (!browserCall)
      throw new ControlFault(
        "unavailable",
        "Page control is unavailable outside a Mako task",
        "not-dispatched"
      )
    const target: PageTarget | undefined =
      "target" in command ? { kind: "page", ...command.target } : undefined
    const key = target ? controlTargetKey(target) : undefined
    const effect = browserCommandEffect(command)
    const answeringDialog =
      command.action === "dialog" &&
      command.respond !== undefined &&
      command.auto === undefined
    if (
      target &&
      effect === "mutate" &&
      !answeringDialog &&
      controlNeedsObservation(target)
    )
      throw new ControlFault(
        "observation-required",
        "Observe or capture this exact tab before another mutation; nothing was dispatched.",
        "not-dispatched"
      )
    if (key && effect === "observe") invalidateControlTarget(key)
    const mutating = effect === "mutate" || effect === "release"
    if (
      key &&
      mutating &&
      controlMutations.has(key) &&
      !(command.action === "cdp" && command.concurrent) &&
      command.action !== "dialog"
    )
      throw new ControlFault(
        "target-busy",
        "This target still has a pending mutation; nothing was dispatched.",
        "not-dispatched"
      )
    const profileMutation =
      command.action === "cookies" && command.operation !== "list"
    const affected = new Set(key ? [key] : [])
    if ((profileMutation && target) || command.action === "detach") {
      for (const candidate of [
        ...controlViews.keys(),
        ...controlVisuals.keys(),
        ...controlUncertain,
      ]) {
        const peer = ControlTargetSchema.parse(JSON.parse(candidate))
        if (
          peer.kind === "page" &&
          peer.browser ===
            (target?.browser ?? (command.action === "detach" ? command.id : ""))
        )
          affected.add(candidate)
      }
    }
    const endMutations = mutating ? [...affected].map((peer) => beginControlMutation(peer, command.action)) : []
    try {
      const result = await browserCall(command, signal)
      if (signal.aborted)
        throw new ControlFault(
          "cancelled",
          "Browser call completed after cancellation. Observe the exact target before continuing.",
          "unknown"
        )
      return result
    } catch (error) {
      const detail = controlFaultData(error)
      if (mutating && (!detail || detail.outcome === "unknown")) {
        for (const candidate of affected) controlUncertain.add(candidate)
        if (profileMutation && target) {
          uncertainProfiles.add(profileKey(target))
          pageReconciled.clear()
        }
      }
      throw new ControlFault(
        detail?.code ?? "browser-call-failed",
        error instanceof Error ? error.message : "Browser call failed",
        detail?.outcome ?? "unknown"
      )
    } finally {
      for (const end of endMutations) end()
    }
  }

  const rememberVisual = (
    key: string,
    view: string,
    native?: NativeCaptureGeometry,
    place?: WindowPlace
  ) => {
    controlVisuals.set(key, { view, native, ...(place && { place }) })
    issuedViews.add(view)
    while (controlVisuals.size > 64)
      controlVisuals.delete(controlVisuals.keys().next().value!)
    while (issuedViews.size > 1024)
      issuedViews.delete(issuedViews.values().next().value!)
  }
  const controlCapture = async (
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const request = controlInput(
      z
        .object({
          target: ControlTargetSchema,
          options: computerArgumentsSchema.default({}),
        })
        .strict()
        .safeParse(raw),
      "capture request",
      "Use handle.screenshot({format?,quality?,maxSide?}); native capture also accepts screenshot_out_file."
    )
    const key = controlTargetKey(request.target)
    if (request.target.kind === "page") {
      if (!browserCall)
        throw new ControlFault(
          "unavailable",
          "Page control is unavailable outside a Mako task",
          "not-dispatched"
        )
      const command = controlInput(
        BrowserCommandSchema.safeParse({
          ...request.options,
          action: "screenshot",
          target: pageTarget(request.target),
        }),
        "page screenshot options",
        "Use {ref?,region?:{x,y,width,height},fullPage?,format?,quality?,maxSide?}; capture an element with tab.locator({role,name}).screenshot()."
      )
      // The latest observation's refs stay usable after a page screenshot.
      controlVisuals.delete(key)
      const value = z
        .record(z.string(), z.json())
        .parse(await browserCall(command, signal))
      programImageSchema.parse(value)
      const view = z.string().min(1).parse(value.view)
      reconcileControlTarget(request.target)
      rememberVisual(key, view)
      return value
    }
    const captureOptions = controlInput(
      NativeScreenshotOptionsSchema.safeParse(request.options),
      "native screenshot options",
      "Use format, quality, maxSide or screenshot_out_file. Nothing was captured."
    )
    invalidateControlTarget(key)
    const driverOptions: ComputerArguments = {
      pid: request.target.pid,
      window_id: request.target.window_id,
      include_screenshot: true,
      include_accessibility_tree: false,
    }
    if (captureOptions.screenshot_out_file)
      driverOptions.screenshot_out_file = captureOptions.screenshot_out_file
    const value = controlData(
      await invokeTool("get_window_state", driverOptions, signal, { viewOwner: "sdk" })
    )
    const content = z
      .object({ content: z.array(z.json()).default([]) })
      .parse(value).content
    const image = content
      .map((block) => programImageSchema.safeParse(block))
      .find((result) => result.success)
    const screenshotPath = z.string().safeParse(value.screenshot_file_path)
    let pixels = image?.success ? image.data : undefined
    if (!pixels && screenshotPath.success)
      pixels = {
        data: (await readFile(screenshotPath.data)).toString("base64"),
        mimeType: "image/png",
      }
    if (!pixels) throw new Error("The native driver returned no screenshot")
    const normalized = await nativeCapture(pixels, captureOptions)
    if (screenshotPath.success && normalized.changed)
      await writeFile(
        screenshotPath.data,
        Buffer.from(normalized.data, "base64")
      )
    const view = randomUUID()
    const receipt = programImageReceiptSchema.parse(value)
    if (receipt.screenshot_scale !== undefined)
      receipt.screenshot_scale *=
        normalized.geometry.imageWidth / normalized.geometry.sourceWidth
    const result = {
      ...receipt,
      data: normalized.data,
      mimeType: normalized.mimeType,
      coordinates: normalized.coordinates,
      view,
    }
    programImageSchema.parse(result)
    signal.throwIfAborted()
    // Where the window is as its picture is taken: an action with this view is refused once it moves (`window-place.ts`).
    const place = await currentPlace(request.target.pid, request.target.window_id, signal).catch(() => undefined)
    rememberVisual(key, view, normalized.geometry, place)
    reconcileControlTarget(request.target)
    return result
  }

  /**
   * An Appshot of a native window: its picture and its outline, through the
   * same capture the person's Appshots take (`captureAppshot`), over this
   * session's driver connection and its reads. Like a screenshot it reads
   * and never sends input; its picture becomes the window's latest
   * screenshot, so `{x,y,view}` clicks use its pixels. Its tree read is a
   * new driver snapshot, which supersedes the window's earlier refs.
   */
  const controlAppshot = async (
    raw: ComputerArguments,
    signal: AbortSignal
  ) => {
    const target = controlInput(
      z.object({ target: ControlTargetSchema }).strict().safeParse(raw),
      "appshot request",
      "Use window.appshot() on a handle from control.window({pid,window_id})."
    ).target
    if (target.kind !== "window")
      throw new ControlFault(
        "unsupported-operation",
        "An Appshot is of a native window. For a page, use tab.screenshot() and tab.observe(); nothing was captured.",
        "not-dispatched"
      )
    const key = controlTargetKey(target)
    invalidateControlTarget(key)
    const read: AppshotRead = async (name, args) => {
      const reply = await invokeTool(name, args, signal, { viewOwner: "sdk" })
      controlData(reply)
      const structured = z.record(z.string(), z.json()).safeParse(reply.structuredContent)
      return {
        content: z.array(z.json()).parse(reply.content ?? []),
        ...(structured.success && { structuredContent: structured.data }),
      }
    }
    const shot = await captureAppshot(read, {
      pid: target.pid,
      windowId: target.window_id,
    })
    signal.throwIfAborted()
    const normalized = await nativeCapture(shot.image, {})
    const view = randomUUID()
    const place = await currentPlace(target.pid, target.window_id, signal).catch(() => undefined)
    rememberVisual(key, view, normalized.geometry, place)
    reconcileControlTarget(target)
    const window: ComputerArguments = {
      pid: target.pid,
      window_id: target.window_id,
      app: shot.window.app,
      title: shot.window.title,
    }
    if (shot.window.bounds) window.bounds = shot.window.bounds
    return {
      kind: "appshot",
      target,
      window,
      capturedAt: shot.capturedAt,
      data: normalized.data,
      mimeType: normalized.mimeType,
      view,
      coordinates: normalized.coordinates,
      text: shot.text,
      elements: shot.elements ?? 0,
      truncated: shot.truncated,
    }
  }

  const CONTROL_ACTIONS = [
    "help",
    "status",
    "capabilities",
    "targets",
    "connect",
    "observe",
    "dispatch",
    "events",
    "capture",
    "appshot",
    "recording",
    "devices",
    "device",
    "native",
    "page",
  ] as const
  const controlHelp = async (
    args: z.infer<typeof controlHelpInputSchema> = {}
  ) => {
    if (args.domain !== undefined)
      return protocol.help(args.domain, args.method)
    if (args.tool !== undefined) {
      const detail = await help({ tool: args.tool })
      return {
        ...detail,
        signature: `control.native(${JSON.stringify(args.tool)}, args)`,
        notes: [
          "Raw native call; unified refs expire. Observe before high-level input. Host target, session and foreground checks still apply.",
        ],
      }
    }
    const result = args.syntax === "repl" ? "" : "return "
    const reference = {
      version: 2,
      execution: "Mako agents use the persistent js MCP tool: top-level await, and const/let bindings that persist and can be redeclared. A cell ending in return runs as a function whose declarations stay local; keep values in state. control.rewriteDocumentation() reprints the instructions only when they have left your context. Shell users run mako-control exec --source-file workflow.js (or - for stdin). It waits for completion and preserves state between commands. Return only needed values; explicit images become files. Use mako-control api --topic examples for focused recipes.",
      examples: {
        discovery: `${result}await control.browsers()`,
        devices: `${result}await control.devices()`,
        deviceStatus: `// Use another device’s exact name from control.devices().\nstate.d=control.device("DEVICE_NAME"); ${result}await state.d.status()`,
        deviceCommand: `// After deviceStatus, use a unique key per command.\n${result}await state.d.run({cmd:"node --version",reason:"Check the installed Node version",key:"node-version-1"})`,
        connectAndOpen: `// Use an exact ID from control.browsers(); connect is explicit.\nconst id='BROWSER_ID_FROM_DISCOVERY'; await control.connectBrowser(id); state.tab=await control.openTab({browser:id,url:'https://example.com'}); ${result}await state.tab.observe();`,
        existingTarget: `// Replace TARGET_JSON with the complete target returned by openTab/claimTab or CLI open/claim; preserve lease and generation.\nstate.tab=control.tab(TARGET_JSON); ${result}await state.tab.observe();`,
        dialog: `${result}await state.tab.dialog({}); // Inspect pending.type/message first. In a later command, after deciding: ${result}await state.tab.dialog({respond:'accept'});`,
        observedRef: `const view=await state.tab.observe(); const node=view.get({role:'textbox',name:'Name'}); await state.tab.setValue(node.ref,'Ada'); ${result}await state.tab.expect({role:'textbox',name:'Name',value:'Ada'});`,
        liveName: `await state.tab.locator({role:'button',name:{prefix:'Inbox'}}).click(); ${result}await state.tab.waitFor({text:'Archived'},{timeoutMs:10000});`,
        pageScript: `${result}await state.tab.evaluate((selector) => document.querySelectorAll(selector).length, 'li.item');`,
        inspect: `${result}await state.tab.locator({role:'link',name:'Docs'}).inspect({attributes:['href'],styles:['color']});`,
        hoverAndDrag: `await state.tab.locator({role:'button',name:'More'}).hover(); const board=state.tab.locator({role:'list',name:'Done'}); ${result}await state.tab.locator({role:'listitem',name:{contains:'Fix login'}}).dragTo(board);`,
        saveFile: `${result}artifacts.save('rows', await state.tab.evaluate(() => [...document.querySelectorAll('tr')].map((row) => row.innerText)));`,
        nativeWindow: `// Use the exact pid/window_id from apps() and windows(pid).\nstate.window=control.window({pid:1234,window_id:56}); ${result}await state.window.observe();`,
        scopedEdit:
          `const form=state.tab.locator({role:'form',name:'Profile'}); await form.locator({role:'textbox',name:'Name'}).setValue('Ada'); await form.locator({role:'button',name:'Save'}).click(); ${result}await state.tab.expect({within:[{role:'form',name:'Profile'}],role:'textbox',name:'Name',value:'Ada'});`,
        screenshot:
          "emitImage(await state.tab.locator({role:'form',name:'Profile'}).locator({role:'button',name:'Save'}).screenshot())",
        recordStart:
          `state.recording=await state.tab.record(); ${result}state.recording`,
        recordStop: `${result}await state.recording.stop()`,
        recordStatus: `${result}await state.recording.status()`,
        note: "Examples assume state.tab is your opened/claimed tab; substitute exact observed form/control names. Stop may return finalizing: collect status, never restart the recording. invalid-request and target-ambiguous are not-dispatched for that operation; earlier program steps may have completed. Correct just the failed step. Unknown outcomes require fresh target evidence before more input.",
      },
      discovery:
        "control.status() checks this session’s UI backends. control.devices() returns the account’s devices as an array with name, kind and online. For a named peer see the devices topic. Local UI discovery returns objects. control.windows(pid) -> {kind:'windows',pid,windows:[...]}; control.browsers() -> {kind:'browsers',available,browsers:[{id,name,kind?,preferred,transport,guidance?,lastInterruption?,connection,next,...}]}. Desks open Mako only. Follow next for the requested ID. control.tabs(browser) -> {kind:'pages',browser,pages:[{tab,title,url,claimed}],hidden?}; pass tab to claimTab. control.apps() lists running apps as {apps:[{name,pid,bundle_id?,active?}],hidden?}; apps({all:true}) and tabs(browser,{all:true}) add installed apps and worker or frame targets. UI lists print one target per line with its ID first. When a pid is already known, list only that process’s windows.",
      connection:
        `Call await control.browsers() first. A desk opens only its own Mako origin in a separate hidden view. Match origin/sourceRoot. For websites choose a non-desk ID whose next step allows opening or connecting. If none qualifies, stop. Never silently substitute a profile. When next calls for a connection, await control.connectBrowser(chosenId) returns its state. A desk needs no extension. Then state.tab = await control.openTab({browser:chosenId}); ${result}await state.tab.observe(); No implicit reconnect or action replay.`,
      handles:
        "control.app({pid}).windows(), control.app({pid}).window(window_id), control.window({pid,window_id}), control.tab({kind:'page',browser,tab,generation,lease}) or control.tab(receipt) with a whole CLI open/claim receipt, await control.openTab({browser?,url?,name?,background?,disposition?,lifetime?,context?}), await control.claimTab({browser,tab,takeover?}). Store handles in state across exec commands. App windows are selected explicitly; no implicit first window.",
      actions:
        "await handle.capabilities() returns this window’s routes or this page transport’s supported workflows, without a screenshot. handle.locator({role,name,within?}) keeps semantic intent; name is an exact string or {prefix}, {contains} or a RegExp for live text. .locator({role,name}) nests scopes, .read({max?}) reads just that element’s subtree, .click(), .setValue(value), .pressKey(key), .selectOption({value}|{label}) and, on pages, .hover(), .dragTo(locator|ref|point), .scrollIntoView() and .inspect() each read once, require one complete match, then dispatch once. No retries. Pass {effects:true} to locator.click, setValue, selectOption or pressKey for one scoped readback. receipt.effect reports observed changes without field text, or unavailable. Use expect for exact confirmation. await handle.observe({within?:[{role,name}],match?:{role,name?},query?,interactive?,max?}); match:{role:'button'} keeps every button; Native window.observe also accepts maxDepth:1..25 (e.g. 5 for outer dialog controls); depth-limited reads remain incomplete when descendants are omitted and cannot prove absence or uniqueness. handle.setValue(ref,value), click(ref|{x,y,view},{button?,count?}), activate(ref), pressKey(key,{modifiers?,ref?}), scroll({deltaX?,deltaY?,at?}), selectOption(ref,{value}|{label}), events({after?,limit?}). Mutations return {status:'dispatched',actionId,route,delivery,verification:'not-requested',guard,settling?,focus_change?}, printed as one line (dispatched set-text e4 · route · delivery, plus guard, settling or focus_change when they say something); focus_change reports an observed native focus interruption (even if restored); reobserve before another action, never replay it. Missing focus_change is not proof of continuous focus isolation. native settling reports notification quiet/deadline/unavailable, never action success. A page ref (e12) names one element of the current document. Reads (observe, screenshot, inspect, expect, waitFor) keep it valid; anything that can change the page expires the tab's refs: actions, evaluate, cdp, hover, scroll and navigation. A native ref (n12) is valid only in that window's latest observation. A ref from another target is refused. handle.steps([{do:'click'|'setValue'|'pressKey'|'scroll'|'selectOption', at?:{role,name,within?}|{x,y,view}, text?, key?, modifiers?, option?, deltaX?, deltaY?, button?, count?, expect?, timeoutMs?, destructive?, say?}], {allowDestructive?}) sends several inputs in one call, each once and in order, each element found fresh by role and name (refs expire after the first input, so steps take none). A step's expect is an element expectation or, on a tab, a page condition, waited for before the next step; the first that doesn't appear throws step-unmet with the step, what it expected and what the target showed, and the steps after it are not sent. A failed step keeps its own code and outcome; an unknown one is never sent again. Every step and expectation is checked before the first is sent. A press on a control named for deleting, sending, paying, publishing or closing, or a command chord that quits, closes, sends or deletes, is destructive and refused with destructive-step unless {allowDestructive:true}; a point click must say destructive:true or false itself. Returns {status:'completed',steps:[{step,did,receipt,saw?}]}, printed one line per step.",
      observations:
        "A printed page observation starts with page \"title\" url · viewport at y=N of H, then one element per line, indented under its shown container: ref role \"name\" then value=, url= (unnamed links), level= (headings) and states such as checked, expanded=false, disabled, focused. Prose prints as text: lines with plain links inside as [name](e12). Each fact prints once: unnamed wrappers, names cells take from their contents, and text, images or headings a control's name already holds are left out; an unnamed list, row or cell with one row gives way to it. Text and unnamed grouping lines carry no printed ref, but every node keeps its ref in nodes. interactive, query and match print a flat list, never joined. A page past max prints rows a–b of N and the observe({offset}) that reads on; offset applies to pages only. Observation has page, viewport, nodes, lines, coverage, nextOffset; get({role,name,within?}) returns one node object; pass node.ref (a string) to setValue/click/activate, not the node object. select({role?,name?,text?,roles?,states?,includeAncestors?,max?}), diff(previous). Return .nodes only when full structured output is needed. role/name match like get/locator: a string name is exact, and {prefix}, {contains} (both ignore case and repeated spaces) or {regex,flags} match live text; text searches role, accessibility name, value and visibleText, not arbitrary DOM text. Page controls report visibleText when the accessible name does not contain their shown label (a button showing 'Generate' may be named 'Create image'); matching still uses the name, and a miss names the control whose visible text you asked for. Each within scope is an observed role and name, e.g. [{role:'form',name:'Shipping'}], or the role alone when only one container has it, e.g. [{role:'main'}]; do not invent a container. An ambiguous or missing scope is refused before anything runs. A miss lists the observed names of that role. No automatic emission or screenshots. Native web text fields report inputRoute:page and pageBrowser when connected; claim and observe that exact page before typing. Roles ignore case and macOS's AX prefix (Button, button and AXButton are one role), but native and browser roles still differ (TextField vs textbox): copy the role from an observation. No app-specific instructions are assumed.",
      assertions:
        "await handle.expect({role,name?,within?,value?,states?,absent?},{timeoutMs?,everyMs?}) polls fresh structured evidence without replaying actions. A role alone waits for one to exist, e.g. {role:'dialog'} (with absent:true, for none); a value or states need exactly one match, so duplicates fail. states is {disabled:true} or ['disabled']. Exact value equality. Absent requires complete coverage. Positive evidence is scoped to observed nodes, not proof of global uniqueness. Check coverage when the UI is partial. On pages, await tab.waitFor({text?,selector?,url?,title?,hidden?,networkIdle?},{timeoutMs?}) waits for page text (a case-sensitive substring of document.body.innerText), a CSS selector, a URL or title substring or network quiet, and throws assertion-failed at the deadline; tab.expect accepts the same page condition when it names no role. Use these instead of fixed sleeps.",
      recording:
        `await handle.record({directory?,name?,cursor?,keys?,zoom?,idle?,fps?,maxSide?,maxDurationMs?}) starts video capture of this tab or window; nothing records until you call it. Act at your normal pace. Recording never slows input. Keep the returned handle; after a program reset, await handle.recording(id) reattaches from the receipt id and never starts another capture. recording.stop() begins finalization and recording.status() returns recording, finalizing, finished, interrupted or failed; a finished receipt names the MP4 video (Mako shows it to the person) and timeline.json (while capture runs, timeline names timeline.jsonl, an append-only journal that stays beside it). idle:'trim' (default) plays any still stretch for at most 0.7 s, so the video shows actions rather than waiting; a blinking caret or a spinner is no activity. Timeline times stay wall-clock, timeline.idle.trims lists each cut as {at,videoAt,trimmedMs} and receipt.idleTrimmedMs totals them. idle:'keep' plays in real time. cursor (default true) draws the agent's pointer at known dispatch coordinates and marks clicks with ripples. In the live view, watched input can wait for the pointer to glide to its target. keys (default true) shows typed text and pressed keys in a hint at the bottom; password and one-time-code fields show dots (browser tabs). ${recordingMotionHelp} A finished browser recording also names poster, a JPEG of its last picture. fps caps sampling (browser default and max 60; native defaults to the driver's maximum, up to 60). maxSide caps output size without inventing detail or changing devicePixelRatio. maxDurationMs defaults to 120000 (1000 to 600000). Receipt counts: frames is source frames (or retained samples); encodedFrames and encodedDurationMs describe the playable video, after idle cuts; frameRate gives requestedFps, encodedFps, skippedFrameSlots (dropped under scheduling or encoder pressure) and unchangedFrameSlots (identical pixels held, not re-encoded); droppedFrames counts source-queue evictions. Under load a recording lowers its frame rate and keeps sharpness; a stalled or failed encoder reports interruption and keeps the playable prefix. Media stays in files, never in observations; capture stops when the task ends. Mako's video helper (mako-video) encodes it. Native windows need the updated shared driver; unsupported window capture refuses rather than recording the desktop.`,
      page: "tab.evaluate(fn,...jsonArgs) or evaluate('expression') returns the JSON value of page JavaScript; the function is serialized into the page and cannot see program variables, and a throw reports its message and line. tab.inspect(ref,{attributes?,styles?}) reads {tag,text,attributes,box,visible,inViewport,value?,checked?,disabled?,styles?} without changing the page and prints the element, its box, then the styles and attributes asked for. tab.hover(ref|{x,y,view}), drag(from,to,{steps?,modifiers?}) (refs or points; handles pointer-event and native HTML5 drag and drop and always releases the button), scrollIntoView(ref), waitFor(condition,{timeoutMs?}). tab.navigate(url,{waitUntil?,timeoutMs?}), screenshot({ref?,region?:{x,y,width,height},fullPage?,format?:png|jpeg,quality?,maxSide?}), upload(ref,files), dialog({auto?:'ask'|'accept'|'dismiss',respond?:'accept'|'dismiss',promptText?:string}), children(), retain(name), download({directory,ref?|url?,timeoutMs?}), downloadStatus(id,{timeoutMs?}), close(), release(), cdp(method,params?). Prefer the verbs above to cdp: raw Input events skip ref and view checks. tab.raw(name,args?) is the explicit page escape hatch; run mako-control api --domain DOMAIN --method METHOD for pinned CDP schemas. tab.locator({role,name}).screenshot({maxSide:2048}) reads and captures one exact element; emitImage(await ...) writes an image artifact; CLI output includes its receipt. dialog({}) reads pending without answering; respond answers only the current dialog, while auto changes future handling. A dialog-triggering click may already have run: inspect and answer it without repeating the click. Screenshot coordinates report actual image pixels and viewport CSS geometry; do not infer coordinates from a resized chat thumbnail. A live desk changes the real app. Profile/task/background defaults. name labels the task group; retain(name) keeps a result after task cleanup. children() returns {children:[{browser,tab,title,url}],note}; pass a child to control.claimTab(child). Extension downloads accept an explicit http(s) URL, await the browser-issued ID, and copy the completed file into a unique subdirectory of directory; browserPath retains the original. In-progress results have an id for downloadStatus, never repeat the start. Ref-triggered download routing and isolated contexts require direct CDP.",
      native:
        "window.screenshot({format?,quality?,maxSide?,screenshot_out_file?}) returns actual image geometry and a view token; coordinates use the returned image pixels with {x,y,view}, including resized captures. The view also holds where the window was: {x,y,view} input is refused before anything is sent once the window moved, was resized, left the screen or got a sheet or dialog of its app over it (window-changed); take a new screenshot. window.appshot() returns the Appshot a person takes: {window,text,elements,truncated,data,mimeType,view,coordinates}, where text is the window's outline, one element per line indented under what holds it with its [x,y,width,height] box in the picture's pixels; it prints as that outline, emitImage(shot) shows the picture, and it is a read whose outline has no refs. window.raw(name,args?), control.native(name,args?) for driver lifecycle/capabilities. Same host validation and foreground policy. Raw calls invalidate unified refs; observe before returning to high-level input.",
      devices: deviceHelp,
      command:
        "Prefer direct APIs or the local CLI here. In a control program await control.shell({cmd,cwd?}) is shorthand for await control.command({language:'shell',source:cmd,cwd?}). Check result.exit_code, timed_out, stdout, stderr and truncated on the receipt. AppleScript and JXA use language 'applescript' or 'jxa' on macOS. Use UI handles to drive apps. For another device use await control.devices(), then await control.device(name).run({cmd,reason,key}) and check exitCode. See the devices topic for approvals and recovery.",
      output:
        "return value or console.log(value). In js cells a string prints as itself, an SDK result (observation, receipt, screenshot, discovery list, wait) in its compact printed form, and any other value as compact JSON; CLI exec keeps one JSON value per block. A failure prints Error code (outcome): message, then the state-changing calls the cell had already made. emitImage(await handle.screenshot()) writes image artifacts within output budgets. artifacts.save(name,value) writes JSON, or an image from screenshot(), to a file and returns {path,bytes}. state retains handles across exec commands, checkpoint/recall retain bounded JSON facts; cancellation resets the worker. Await every action. Callbacks from a finished command cannot act in a later command; one that throws is reported at the start of the next cell and bindings are kept.",
    }
    return args.topic
      ? { version: reference.version, [args.topic]: reference[args.topic] }
      : { ...reference, topics: CONTROL_HELP_TOPICS }
  }
  const stopped = new AbortController()
  let controlTail: Promise<unknown> = Promise.resolve()
  const commands: Array<{
    id: string
    action: (typeof CONTROL_ACTIONS)[number]
    target: ControlTarget | null
    outcome: string
    fault: string | null
    ms: number
  }> = []
  const runControl = async (
    command: ComputerArguments,
    signal: AbortSignal
  ): Promise<JsonValue> => {
    const action = controlInput(
      z.enum(CONTROL_ACTIONS).safeParse(command.action),
      "control action",
      "Use the documented control handles or a supported CLI command; see help()."
    )
    const started = performance.now()
    const target = ControlTargetSchema.safeParse(command.target)
    let outcome = "unknown"
    let fault: string | null = null
    try {
      if (driverGrant instanceof CuLease) {
        const allowed = action === "status" || action === "help" ||
          (action === "native" && (command.name === "get_window_state" || command.name === "click")) ||
          ((action === "observe" || action === "dispatch") && target.data?.kind === "window")
        if (!allowed)
          throw new ControlFault("cu-unavailable", "This local CU session only observes its window and activates approved controls.", "not-dispatched")
      }
      const value = await dispatchControl(action, command, signal)
      outcome = "completed"
      return value
    } catch (error) {
      const detail = controlFaultData(error)
      outcome = detail?.outcome ?? "unknown"
      fault = detail?.code ?? "control-error"
      throw error
    } finally {
      commands.push({
        id: randomUUID(),
        action,
        target: target.success ? target.data : null,
        outcome,
        fault,
        ms: Math.round((performance.now() - started) * 100) / 100,
      })
      if (commands.length > 100) commands.shift()
    }
  }
  const dispatchControl = async (
    action: (typeof CONTROL_ACTIONS)[number],
    command: ComputerArguments,
    signal: AbortSignal
  ): Promise<JsonValue> => {
    signal = AbortSignal.any([signal, stopped.signal])
    const args = structuredClone(command)
    delete args.action
    const invoke = async () => {
      if (closed || signal.aborted)
        throw new ControlFault("cancelled", "Control stopped while queued. Nothing was dispatched.", "not-dispatched")
      if (action === "status") {
        controlInput(z.object({}).strict().safeParse(args), "status options", "Use control.status().")
        return status()
      }
      // Another of the person's devices: its host runs the call, this one forwards it (`control.device(name)`).
      if (action === "devices" || action === "device") {
        if (!deviceCall) throw new Error("Your other devices are reached only from a Mako task")
        const request = action === "device" && remoteCommandSchema.safeParse(args).data
        if (!request) return deviceCall(action, args, signal)
        const { command: inner, device } = request
        const target = remoteTarget(inner)
        const key = target && JSON.stringify([device.toLowerCase(), target])
        const input = (inner.action === "dispatch" || inner.action === "native" || inner.action === "page") && uiEffect(inner)
        const answer = inner.action === "page" && inner.name === "dialog" && pageEffectSchema.safeParse(inner).data?.args?.respond
        if (key && input && !answer && remoteUncertain.has(key))
          throw new ControlFault("observation-required", "The device may have acted. Observe this exact target on that device before sending more input.", "not-dispatched")
        try {
          const result = await deviceCall(action, args, signal)
          if (key && inner.action === "observe" && remoteUncertain.has(key)) {
            const read = ControlObservationSchema.safeParse(result).data
            if (read && controlTargetKey(read.target) === controlTargetKey(target)) remoteUncertain.delete(key)
          }
          return result
        } catch (error) {
          const detail = controlFaultData(error)
          // /device also wraps untyped link failures as invalid-request.
          // That envelope cannot establish whether the receiving worker acted.
          if (!input || (detail && detail.outcome !== "unknown" && detail.code !== "invalid-request")) throw error
          if (key) remoteUncertain.add(key)
          if (detail?.outcome === "unknown") throw error
          throw new ControlFault("outcome-unknown", error instanceof Error ? error.message : "No confirmed device result. Observe before acting again.", "unknown")
        }
      }
      if (action === "help") return z.json().parse(await controlHelp(controlInput(
        controlHelpInputSchema.safeParse(args), "help options", 'Use {topic:"actions"} or {domain:"Page",method:"navigate"}.'
      )))
      if (action === "capabilities") {
        const target = controlInput(
          z.object({ target: ControlTargetSchema }).strict().safeParse(args),
          "capability target",
          "Use handle.capabilities() for an exact discovered window or claimed page."
        ).target
        if (target.kind === "window") return nativeCapabilities(target, signal)
        if (!browserCall)
          throw new Error("Page control is unavailable outside a Mako task")
        const pageTarget = {
          browser: target.browser,
          tab: target.tab,
          generation: target.generation,
          lease: target.lease,
        }
        return browserCall(
          BrowserCommandSchema.parse({
            action: "capabilities",
            target: pageTarget,
          }),
          signal
        )
      }
      if (action === "connect") {
        if (!browserCall)
          throw new Error("Page control is unavailable outside a Mako task")
        return browserCall(
          controlInput(
            BrowserCommandSchema.safeParse({ ...args, action: "connect" }),
            "browser connection",
            "Use control.connectBrowser(id) with an ID from control.browsers()."
          ),
          signal
        )
      }
      if (action === "targets") return controlTargets(args, signal)
      if (action === "observe" || action === "capture" || action === "appshot") {
        const target = controlInput(
          ControlTargetSchema.safeParse(args.target),
          "target",
          "Use the complete target returned by discovery/open/claim."
        )
        const key = controlTargetKey(target)
        if (controlMutations.has(key))
          throw new ControlFault(
            "target-busy",
            "Wait for this target's pending mutation before observing it; nothing was dispatched.",
            "not-dispatched"
          )
        const read = { interrupted: false }
        controlReads.set(key, read)
        try {
          return await (action === "observe"
            ? controlObserve(args, signal)
            : action === "appshot"
              ? controlAppshot(args, signal)
              : controlCapture(args, signal))
        } finally {
          controlReads.delete(key)
        }
      }
      if (action === "dispatch") return controlDispatch(args, signal)
      if (action === "events") return controlEventValue(args, signal)
      if (action === "recording") {
        const request = controlInput(
          z
            .object({
              target: ControlTargetSchema,
              operation: z.enum(["start", "stop", "status"]),
              id: z.string().min(1).optional(),
              options: computerArgumentsSchema.optional(),
            })
            .strict()
            .superRefine((value, ctx) => {
              if (value.operation !== "start" && !value.id)
                ctx.addIssue({
                  code: "custom",
                  path: ["id"],
                  message:
                    "stop/status requires the ID returned by record start",
                })
              if (value.operation === "start" && value.id !== undefined)
                ctx.addIssue({
                  code: "custom",
                  path: ["id"],
                  message: "start does not accept an existing recording ID",
                })
              if (value.operation !== "start" && value.options !== undefined)
                ctx.addIssue({
                  code: "custom",
                  path: ["options"],
                  message: "options apply only to record start",
                })
            })
            .safeParse(args),
          "recording request",
          "Use handle.record(options), then savedRecording.stop()/status(); recover with handle.recording(id). CLI uses record stop/status --input recording.json."
        )
        if (request.target.kind === "window") {
          const connection = client
          const cursor = (available: Tool[]) => available.some((candidate) => candidate.name === "set_agent_cursor_enabled")
          const call = connection && ((name: string, args: JsonObject, timeout: number) =>
            tools().then((available) => callInSession(connection, name, args, { timeout }, cursor(available))))
          if (request.operation !== "start") {
            const recording = nativeRecordings.get(
              request.target,
              z.string().min(1).parse(request.id)
            )
            return request.operation === "stop"
              ? recording.stop()
              : nativeRecordings.status(request.target, recording.id, call)
          }
          const available = await tools()
          if (!call)
            throw new Error("Native recording requires a connected driver")
          return nativeRecordings.start(
            request.target,
            controlInput(
              RecordingOptionsSchema.safeParse(request.options ?? {}),
              "recording options",
              "Use {directory?,name?,cursor?,maxDurationMs?,maxSide?,fps?}; native rates depend on the driver/backend capability."
            ),
            call,
            available,
            signal
          )
        }
        if (!browserCall) throw new Error("Browser recording needs a Mako task")
        return browserCall(
          BrowserCommandSchema.parse({
            ...request,
            action: "recording",
            target: pageTarget(request.target),
          }),
          signal
        )
      }
      return controlRaw(action, args, signal)
    }
    // Explicit concurrent CDP is needed to release a paused request or dialog.
    const concurrent =
      action === "events" ||
      (action === "page" &&
        (args.name === "dialog" ||
          (args.name === "cdp" &&
            z
              .object({ args: z.object({ concurrent: z.literal(true) }) })
              .safeParse(args).success)))
    const running = concurrent ? invoke() : controlTail.then(invoke, invoke)
    if (!concurrent) controlTail = running.catch(() => {})
    return z.json().parse(await running)
  }
  const program = async () => {
    const available = unified ? [] : await tools()
    runtime ??= new ControlProgramRuntime({
      namespace,
      actions: unified
        ? [...CONTROL_ACTIONS]
        : [
            "status",
            "help",
            ...MAKO_ACTIONS.map((tool) => tool.name),
            ...available.map((tool) => tool.name),
          ],
      extra: !unified && browserCall ? { browser: browserActions() } : {},
      artifacts,
      replDocumentation: unified ? controlReplDocumentation : undefined,
      call: async (command, signal, namespace) => {
        if (unified) return runControl(command, signal)
        if (namespace === "browser") {
          if (!browserCall)
            throw new Error(
              "The browser object needs a Mako task's browser control; this server has none."
            )
          const parsed = BrowserCommandSchema.safeParse(command)
          if (!parsed.success)
            throw new Error(
              `Invalid arguments for browser.${String(command.action)}. ${z.prettifyError(parsed.error).replace(/\s+/g, " ").trim()} Nothing was dispatched.`
            )
          return browserCall(parsed.data, signal)
        }
        const action = z.string().parse(command.action)
        const args = { ...command }
        delete args.action
        if (action === "status") return status()
        if (action === "help")
          return z
            .json()
            .parse(await help(COMPUTER_TOOL_INPUTS.help.parse(args)))
        if (MAKO_ACTIONS.some((tool) => tool.name === action))
          return z
            .json()
            .parse(
              await makoAction(
                action,
                computerArgumentsSchema.parse(args),
                signal
              )
            )
        if (action === "launch_app" && args.page_route === true) {
          delete args.page_route
          return z
            .json()
            .parse(
              await launchWithPageRoute(
                computerArgumentsSchema.parse(args),
                signal
              )
            )
        }
        const result = await invokeTool(
          action,
          computerArgumentsSchema.parse(args),
          signal
        )
        const refused = toolResultError(result)
        if (refused !== undefined) throw new Error(refused)
        return toolResultData(result)
      },
      image: computerProgramImage,
      effect: unified ? controlEffect : undefined,
      step: unified ? controlStep : undefined,
      fault: (detail) =>
        new ControlFault(detail.code, detail.message, detail.outcome),
    })
    return runtime
  }
  let finishing: Promise<void> | undefined
  const assertOpen = () => {
    if (closed)
      throw new ControlFault(
        "session-closed",
        "Local Control session is closed; no action was accepted.",
        "not-dispatched"
      )
  }
  return {
    instructions: unified ? controlReplDocumentation : instructions,
    diagnostics() {
      return { commands: [...commands], driver: client?.describe?.() ?? (driverGrant ? "not connected yet" : options.wantBackend ? "starts at first use" : "not configured") }
    },
    async status() {
      assertOpen()
      return status()
    },
    async help(input: ComputerArguments = {}) {
      assertOpen()
      return z
        .json()
        .parse(
          unified
            ? await controlHelp(
                controlInput(
                  controlHelpInputSchema.safeParse(input),
                  "help options",
                  'Use {topic:"actions"}, {tool:"click"} or {domain:"Page",method:"navigate"}; method requires domain.'
                )
              )
            : await help(COMPUTER_TOOL_INPUTS.help.parse(input))
        )
    },
    async reference() {
      try {
        return renderReference((await tools()).map(asDriverTool))
      } catch (error) {
        return `Driver actions: unavailable (${error instanceof Error ? error.message : String(error)}). Session status reports when the driver is attached.`
      }
    },
    async execute(
      input: z.input<typeof ControlProgramRequestSchema>,
      signal: AbortSignal,
      execution: ControlProgramExecution = {}
    ): Promise<ControlProgramOutput[]> {
      assertOpen()
      const request = controlInput(
        ControlProgramRequestSchema.safeParse(input),
        "program request",
        'Use exactly one of {source:"<async JavaScript>"} or {cell:1}; copy the numeric cell from the running receipt.'
      )
      const active = await program()
      const cancelled = () => {
        if (request.source !== undefined) options.onProgramCancelled?.()
      }
      signal.addEventListener("abort", cancelled, { once: true })
      try {
        signal.throwIfAborted()
        const output = request.source !== undefined
          ? await active.run(request.source, signal, execution)
          : await active.wait(z.number().parse(request.cell), signal)
        // Once, in the output of the call it started for: the transcript says a desktop started.
        const said = desktopNote
        desktopNote = undefined
        return said ? [{ type: "text", text: said }, ...output] : output
      } catch (error) {
        // The person's pause or Stop is theirs to make, not a failed action: the preview marks no failure for it.
        if (!PERSON_FAULTS.has(controlFaultData(error)?.code ?? ""))
          observations.submit({
            operation: "exec",
            target: "Selected application",
            status: "error",
          })
        throw error
      } finally {
        signal.removeEventListener("abort", cancelled)
      }
    },
    async resetProgram(signal: AbortSignal) {
      assertOpen()
      await (await program()).reset(signal)
    },
    async call(
      input: ComputerArguments,
      signal: AbortSignal
    ): Promise<JsonValue> {
      assertOpen()
      if (!unified)
        throw new ControlFault(
          "unsupported",
          "Direct commands require the unified control session.",
          "not-dispatched"
        )
      return runControl(computerArgumentsSchema.parse(input), signal)
    },
    close(): Promise<void> {
      return (finishing ??= (async () => {
        closed = true
        if (backend instanceof CuLease) backend.stop()
        stopped.abort()
        const pendingConnection = starting
        observations.close()
        await runtime?.close()
        try {
          await Promise.all([nativeRecordings.close(), browserCall?.close?.()])
        } finally {
          await closePageRoutes()
          await client?.close()
          await pendingConnection?.catch(() => {})
        }
      })())
    },
  }
}
export type ControlSession = ReturnType<typeof createControlSession>
