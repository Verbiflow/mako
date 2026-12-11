import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import signin from "./assets/media-shelf/signin.jpg?url"
import dashboard from "./assets/media-shelf/dashboard.jpg?url"
import settings from "./assets/media-shelf/settings.jpg?url"

/*
 * A Thread with pictures in it, for the web desk's page (`?thread=pictures`): the person's own screenshot attached to
 * their prompt, three screenshots a browser tool took (a grid), and one more on its own. Each picture is carried inline,
 * as a harness's attachments are, so the transcript draws them without reading a file from the Mac.
 */

export const PICTURE_THREAD = "91c70000-0000-4000-8000-0000000091c7"
export const PICTURE_SESSION = "91c70000-1000-4000-8000-0000000091c7"
export const PICTURE_CONVERSATION = "91c70000-2000-4000-8000-0000000091c7"
export const PICTURE_CWD = "/Users/you/ledgerline"
export const PICTURE_TITLE = "Check the new nav on every page"

const STARTED = Date.now() - 20 * 60_000

/** A picture's bytes as base64, read once from the fixture's own asset. */
async function inline(url: string): Promise<string> {
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
  let binary = ""
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

const attachment = (name: string, data: string) => ({ type: "attachment" as const, name, mimeType: "image/jpeg", source: { kind: "inline" as const, data } })

/** The Thread as its owner answers when it's opened. */
export async function pictureSnapshot(): Promise<LiveSnapshot> {
  const [signinData, dashboardData, settingsData] = await Promise.all([inline(signin), inline(dashboard), inline(settings)])
  const first = { id: "91c70000-3000-4000-8000-0000000091c7", text: "The nav overlaps the avatar on Settings, see the screenshot. Fix it and check every page.", attachments: [], status: "completed" as const, createdAt: STARTED }
  const second = { id: "91c70000-3001-4000-8000-0000000091c7", text: "Show me Settings again.", attachments: [], status: "completed" as const, createdAt: STARTED + 8 * 60_000 }
  return {
    session: { id: PICTURE_CONVERSATION, harness: "claude", nativeId: "picture-native", cwd: PICTURE_CWD, title: PICTURE_TITLE, connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
    revision: 1,
    createdAt: STARTED,
    threadId: PICTURE_THREAD,
    sessionId: PICTURE_SESSION,
    base: null,
    permissions: [],
    requests: [first, second],
    blocks: [
      { type: "user", text: first.text, requestId: first.id, at: STARTED, attachments: [attachment("settings-on-my-phone.jpg", settingsData)] },
      { type: "text", text: "The avatar menu sits under the nav's last link once the window narrows. I'll fix the flex basis, then screenshot each page.", at: STARTED + 5_000 },
      { type: "tool", id: "picture-edit", name: "Edit", input: JSON.stringify({ file_path: `${PICTURE_CWD}/src/nav.tsx`, old_string: "<nav className=\"flex\">", new_string: "<nav className=\"flex min-w-0 gap-4\">" }), output: "The file was updated.", status: "completed", at: STARTED + 60_000, endedAt: STARTED + 60_200 },
      {
        type: "tool", id: "picture-shots", name: "mcp__browser__screenshot", title: "Screenshots of sign-in, the dashboard and settings", input: JSON.stringify({ urls: ["http://localhost:5173/sign-in", "http://localhost:5173/", "http://localhost:5173/settings"] }), output: "Captured 3 pages at 1280×768.", status: "completed", at: STARTED + 2 * 60_000, endedAt: STARTED + 2 * 60_000 + 2_400,
        attachments: [attachment("signin.jpg", signinData), attachment("dashboard.jpg", dashboardData), attachment("settings.jpg", settingsData)],
      },
      { type: "text", text: "Fixed. The nav keeps its links on one line and the avatar menu sits flush right on every page. Sign-in has no nav, as before.", at: STARTED + 3 * 60_000 },
      { type: "user", text: second.text, requestId: second.id, at: second.createdAt },
      {
        type: "tool", id: "picture-settings", name: "mcp__browser__screenshot", title: "Screenshot of localhost:5173/settings", input: JSON.stringify({ url: "http://localhost:5173/settings" }), output: "Captured 1280×768.", status: "completed", at: second.createdAt + 4_000, endedAt: second.createdAt + 5_000,
        attachments: [attachment("settings-after.jpg", settingsData)],
      },
      { type: "text", text: "Here it is after the fix: the avatar menu opens from the right, clear of the nav.", at: second.createdAt + 6_000 },
    ],
    control: { activeBindingId: PICTURE_CONVERSATION, bindings: [], merges: [], transfers: [], actions: [] },
  }
}
