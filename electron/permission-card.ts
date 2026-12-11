import { z } from "zod"
import type { MakoComputerPermissions } from "@mako/host/contracts/mcp-skills-integrations"
import type { CardState, GrantStep } from "@mako/host/contracts/permission-card"

/**
 * The permission card's decisions, Electron-free so `scripts/test-permission-card.ts` drives them: which grant comes
 * next, where the card stands beside System Settings, what it says, and how System Settings' window is found.
 * `permission-card-electron.ts` draws it.
 *
 * Computer use on a Mac needs two grants for Mako: Accessibility (to click and type) and Screen Recording (to see the
 * windows it works in). macOS lets only the person grant them, in System Settings › Privacy & Security, and the quickest
 * way in is to drag the app into the pane's list: no + button, no file dialog, no hunting through Applications.
 */
export type { CardState, GrantStep }

export const GRANT_STEPS: readonly GrantStep[] = ["accessibility", "screen-recording"]

export function stepGranted(step: GrantStep, permissions: Pick<MakoComputerPermissions, "accessibility" | "screenRecording">): boolean {
  return step === "accessibility" ? permissions.accessibility : permissions.screenRecording === "granted"
}

/** The first grant still missing, in the order the pane is shown; none once both are on. */
export function nextGrant(permissions: Pick<MakoComputerPermissions, "accessibility" | "screenRecording">): GrantStep | undefined {
  return GRANT_STEPS.find((step) => !stepGranted(step, permissions))
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** The space between the card and System Settings' window, and the screen's edge. */
export const CARD_GAP = 12

/**
 * Where the card stands: beside System Settings' window, never over the list it points at and never in the middle of
 * the screen. To its right where the screen has room, else to its left, aligned with the pane's top; with no room on
 * either side, over the window's sidebar at the bottom, which the open pane doesn't need. With no window found yet, at
 * the screen's top right, where a notice stands. `side` is where the list is from the card, for its arrow.
 */
export interface CardPlacement {
  x: number
  y: number
  side: CardState["side"]
}

export function cardPlacement(settings: Rect | undefined, screen: Rect, card: { width: number; height: number }): CardPlacement {
  const clampY = (y: number) => Math.round(Math.min(Math.max(y, screen.y + CARD_GAP), screen.y + screen.height - card.height - CARD_GAP))
  if (!settings) return { x: Math.round(screen.x + screen.width - card.width - CARD_GAP), y: Math.round(screen.y + CARD_GAP), side: "left" }
  // The pane's list starts below its title bar and heading.
  const top = clampY(settings.y + 52)
  const right = settings.x + settings.width + CARD_GAP
  if (right + card.width <= screen.x + screen.width - CARD_GAP) return { x: Math.round(right), y: top, side: "left" }
  const left = settings.x - CARD_GAP - card.width
  if (left >= screen.x + CARD_GAP) return { x: Math.round(left), y: top, side: "right" }
  return {
    x: Math.round(Math.max(screen.x + CARD_GAP, settings.x + CARD_GAP)),
    y: clampY(settings.y + settings.height - card.height - CARD_GAP),
    side: "up",
  }
}

export const GRANT_LABELS = { accessibility: "Accessibility", "screen-recording": "Screen Recording" } as const satisfies Record<GrantStep, string>

const WHY = {
  accessibility: "So agents can click and type in your apps.",
  "screen-recording": "So agents can see the windows they work in.",
} as const satisfies Record<GrantStep, string>

/** The card's words for a moment of the guide. `appName`: the app's own name, as the list shows it. */
export function cardState(options: {
  phase: CardState["phase"]
  step: GrantStep
  permissions: Pick<MakoComputerPermissions, "accessibility" | "screenRecording">
  side: CardState["side"]
  appName: string
  icon?: string
}): CardState {
  const { phase, step, permissions, side, appName } = options
  const steps = GRANT_STEPS.map((each) => ({ step: each, label: GRANT_LABELS[each], granted: stepGranted(each, permissions) }))
  const words = {
    drag: { title: `Drag ${appName} into the list`, line: WHY[step] },
    granted: { title: `${GRANT_LABELS[step]} is on`, line: nextGrant(permissions) ? "Next, the other list." : WHY[step] },
    done: { title: "Computer use is ready", line: "Agents can use this Mac's apps now." },
    reopen: { title: "System Settings closed", line: `${GRANT_LABELS[step]} is still off.` },
  } satisfies Record<CardState["phase"], { title: string; line: string }>
  return { phase, step, steps, side, ...words[phase], ...(options.icon && { icon: options.icon }) }
}

/**
 * Lists the windows on screen as `[{pid, x, y, width, height, layer}]` in points, top-left origin, from Core Graphics
 * through JavaScript for Automation. A window's frame and owner need no grant (only its title would need Screen
 * Recording), which matters here: the card shows before either grant. System Settings is found by its bundle id's
 * process, never its name, which macOS translates.
 */
export const WINDOW_LIST_SCRIPT = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.apple.systempreferences");
const pids = [];
for (let i = 0; i < apps.count; i++) pids.push(apps.objectAtIndex(i).processIdentifier);
const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0));
const out = [];
for (let i = 0; i < list.count; i++) {
  const w = list.objectAtIndex(i);
  const pid = ObjC.unwrap(w.objectForKey("kCGWindowOwnerPID"));
  if (!pids.includes(pid)) continue;
  const b = w.objectForKey("kCGWindowBounds");
  out.push({ pid, layer: ObjC.unwrap(w.objectForKey("kCGWindowLayer")), x: ObjC.unwrap(b.objectForKey("X")), y: ObjC.unwrap(b.objectForKey("Y")), width: ObjC.unwrap(b.objectForKey("Width")), height: ObjC.unwrap(b.objectForKey("Height")) });
}
JSON.stringify(out);
`

const WindowsSchema = z.array(z.object({ pid: z.number(), layer: z.number(), x: z.number(), y: z.number(), width: z.number(), height: z.number() }))

/** System Settings' main window from the script's answer: the largest normal one, past its small sheets and popovers. */
export function settingsWindow(stdout: string): Rect | undefined {
  try {
    const parsed = WindowsSchema.safeParse(JSON.parse(stdout.trim()))
    if (!parsed.success) return undefined
    const normal = parsed.data.filter((window) => window.layer === 0 && window.width >= 300 && window.height >= 200)
    const largest = normal.sort((a, b) => b.width * b.height - a.width * a.height)[0]
    return largest && { x: largest.x, y: largest.y, width: largest.width, height: largest.height }
  } catch {
    return undefined
  }
}

/** The app bundle the person drags: `/Applications/Mako.app` for `…/Mako.app/Contents/MacOS/Mako`. */
export function appBundleOf(executable: string): string | undefined {
  const match = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(executable)
  return match?.[1]
}

/** The name System Settings lists an app by: its bundle's display name, else its bundle name (XML Info.plist). */
export function bundleNameFromPlist(plist: string): string | undefined {
  const value = (key: string) => new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plist)?.[1]?.trim()
  return value("CFBundleDisplayName") ?? value("CFBundleName")
}
