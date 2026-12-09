import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import type { RunArtifact } from "@mako/protocol/run-artifacts"
import { SharedReadSchema, sharedPath, sharedReadPath, type SharedThread } from "@mako/protocol/shares"
import { startShareViewer } from "@/web-client/share"

/**
 * `?share-mock`: a shared Thread's page on fixtures, as anyone with its link sees it, for the dev server and its
 * screenshots. The page's own requests are answered here as the gateway answers them (the Thread, its reads, a live
 * stream that stays open), from a made-up Thread with the parts a real one has: its prompt, reads, an edit's diff, a
 * test run, a screenshot it took, and its answer with code. Paths are a placeholder home's, already as `~`.
 * `&theme=light` wears the owner's light theme; `&who=sign-in` is a share for named people opened signed out.
 */
const TOKEN = `s1-${"mock".repeat(7).slice(0, 26)}-${"fixture".repeat(4).slice(0, 26)}`
const CONVERSATION = "c0ffee00-5a4e-4d1e-9a11-5ba4ed000001"
const NOW = Date.now()
const MINUTE = 60_000

/** A screenshot stand-in: a settings page's sidebar, header and rows, drawn in flat colours. */
function screenshot(): string {
  const canvas = document.createElement("canvas")
  canvas.width = 640
  canvas.height = 400
  const draw = canvas.getContext("2d")
  if (!draw) return ""
  draw.fillStyle = "#f4f2ee"
  draw.fillRect(0, 0, 640, 400)
  draw.fillStyle = "#1f1d1a"
  draw.fillRect(0, 0, 160, 400)
  draw.fillStyle = "#e5e1da"
  draw.fillRect(176, 24, 440, 48)
  draw.fillStyle = "#c9c3b8"
  for (let row = 0; row < 5; row++) draw.fillRect(176, 96 + row * 56, 440 - row * 40, 32)
  draw.fillStyle = "#e8644a"
  draw.fillRect(176, 96, 6, 32)
  return canvas.toDataURL("image/png")
}

function fixture(picture: string): LiveSnapshot {
  const request = { id: "8b1d0f3e-55aa-4c2e-9d55-0f6b7a1c2d01", createdAt: NOW - 14 * MINUTE, text: "", attachments: [], status: "completed" as const, mode: "full" as const }
  const prompt = "The Settings page jumps by about 20px when the sidebar collapses. Find out why, fix it, and show me a screenshot of it settled."
  const edit = JSON.stringify({
    file_path: "~/code/acme-web/src/settings/layout.tsx",
    old_string: "      <aside className={collapsed ? \"w-12\" : \"w-64\"}>",
    new_string: "      <aside className={cn(\"shrink-0 transition-[width]\", collapsed ? \"w-12\" : \"w-64\")}>",
  })
  return {
    session: { id: CONVERSATION, harness: "claude", nativeId: "share-mock", cwd: "~/code/acme-web", title: "Fix the Settings page jump", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
    revision: 1,
    createdAt: NOW - 15 * MINUTE,
    base: null,
    permissions: [],
    requests: [{ ...request, text: prompt }],
    blocks: [
      { type: "user", text: prompt, requestId: request.id, at: NOW - 14 * MINUTE },
      { type: "text", text: "I'll look at the layout first, then reproduce it in the browser.", at: NOW - 14 * MINUTE + 4_000 },
      { type: "tool", id: "share-read-1", name: "Read", input: JSON.stringify({ file_path: "~/code/acme-web/src/settings/layout.tsx" }), output: "export function SettingsLayout({ collapsed, children }) {\n  return (\n    <div className=\"flex\">\n      <aside className={collapsed ? \"w-12\" : \"w-64\"}>…</aside>\n      <main className=\"flex-1\">{children}</main>\n    </div>\n  )\n}", status: "completed", at: NOW - 13 * MINUTE, endedAt: NOW - 13 * MINUTE + 300 },
      { type: "tool", id: "share-grep-1", name: "Grep", input: JSON.stringify({ pattern: "collapsed", path: "~/code/acme-web/src" }), output: "src/settings/layout.tsx:4\nsrc/settings/sidebar.tsx:12\nsrc/settings/sidebar.tsx:31", status: "completed", at: NOW - 13 * MINUTE + 2_000, endedAt: NOW - 13 * MINUTE + 2_400 },
      { type: "text", text: "The sidebar's width changes without `shrink-0`, so flex shrinks it for a frame while `main` reflows: that's the jump. Fixing it in the layout.", at: NOW - 12 * MINUTE },
      { type: "tool", id: "share-edit-1", name: "Edit", toolKind: "edit", title: "Edit src/settings/layout.tsx", input: edit, output: "The file ~/code/acme-web/src/settings/layout.tsx has been updated.", details: [{ type: "diff", path: "~/code/acme-web/src/settings/layout.tsx", oldText: "export function SettingsLayout({ collapsed, children }) {\n  return (\n    <div className=\"flex\">\n      <aside className={collapsed ? \"w-12\" : \"w-64\"}>…</aside>\n      <main className=\"flex-1\">{children}</main>\n", newText: "export function SettingsLayout({ collapsed, children }) {\n  return (\n    <div className=\"flex\">\n      <aside className={cn(\"shrink-0 transition-[width]\", collapsed ? \"w-12\" : \"w-64\")}>…</aside>\n      <main className=\"min-w-0 flex-1\">{children}</main>\n" }], status: "completed", at: NOW - 11 * MINUTE, endedAt: NOW - 11 * MINUTE + 200 },
      { type: "tool", id: "share-test-1", name: "Bash", input: JSON.stringify({ command: "npm test -- settings", description: "Run the Settings tests" }), output: "> acme-web@2.4.0 test\n> vitest run settings\n\n ✓ src/settings/layout.test.tsx (6 tests) 41ms\n ✓ src/settings/sidebar.test.tsx (4 tests) 22ms\n\n Test Files  2 passed (2)\n      Tests  10 passed (10)", status: "completed", at: NOW - 9 * MINUTE, endedAt: NOW - 9 * MINUTE + 6_100 },
      {
        type: "tool", id: "share-shot-1", name: "mcp__browser__screenshot", title: "Screenshot of localhost:5173/settings", input: JSON.stringify({ url: "http://localhost:5173/settings" }), output: "Captured 1280×800.", status: "completed", at: NOW - 7 * MINUTE, endedAt: NOW - 7 * MINUTE + 900,
        attachments: picture ? [{ type: "attachment", name: "settings-settled.png", mimeType: "image/png", source: { kind: "inline", data: picture.slice("data:image/png;base64,".length) } }] : [],
      },
      {
        type: "text",
        at: NOW - 6 * MINUTE,
        text: "Fixed. The sidebar now keeps its width while it animates, so the page no longer moves:\n\n```tsx\n<aside className={cn(\"shrink-0 transition-[width]\", collapsed ? \"w-12\" : \"w-64\")}>\n```\n\nThe Settings tests pass (10 of 10), and the screenshot above is the page after collapsing the sidebar three times. I left the branch `fix/settings-jump` with one commit.",
      },
    ],
    control: { activeBindingId: CONVERSATION, bindings: [], merges: [], transfers: [], actions: [] },
  }
}

function artifacts(picture: string): RunArtifact[] {
  const expires = new Date(NOW + 60 * MINUTE).toISOString()
  const diff = `data:text/plain;base64,${btoa("diff --git a/src/settings/layout.tsx b/src/settings/layout.tsx\n-      <aside className={collapsed ? \"w-12\" : \"w-64\"}>\n+      <aside className={cn(\"shrink-0 transition-[width]\", collapsed ? \"w-12\" : \"w-64\")}>\n")}`
  return [
    { id: `art_${"a".repeat(24)}`, kind: "image", label: "settings-settled.png", mime: "image/png", bytes: 48_211, sha256: "a".repeat(64), turn: "8b1d0f3e-55aa-4c2e-9d55-0f6b7a1c2d01", url: picture || "https://example.com/settings.png", expires_at: expires },
    { id: `art_${"b".repeat(24)}`, kind: "code", label: "Changes on fix/settings-jump (1 commit past main)", mime: "text/x-diff", bytes: 412, sha256: "b".repeat(64), turn: "8b1d0f3e-55aa-4c2e-9d55-0f6b7a1c2d01", url: diff, expires_at: expires },
    { id: `art_${"c".repeat(24)}`, kind: "data", label: "vitest-report.json", mime: "application/json", bytes: 2_904, sha256: "c".repeat(64), turn: "8b1d0f3e-55aa-4c2e-9d55-0f6b7a1c2d01", url: "data:application/json;base64,e30=", expires_at: expires },
  ]
}

const json = <Value,>(value: Value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })

/** A live stream that opens and stays quiet: the fixture Thread has nothing more to say. */
class QuietEventSource extends EventTarget {
  readonly readyState = 1
  constructor() {
    super()
    setTimeout(() => this.dispatchEvent(new Event("open")), 50)
  }

  close(): void {}
}

export async function startMockShare(element: HTMLElement): Promise<void> {
  const params = new URLSearchParams(location.search)
  const picture = screenshot()
  const snapshot = fixture(picture)
  const thread: SharedThread = {
    title: "Fix the Settings page jump",
    harness: "claude",
    conversation: CONVERSATION,
    createdAt: new Date(NOW - 15 * MINUTE).toISOString(),
    artifacts: artifacts(picture),
    asleep: false,
    look: { theme: params.get("theme") === "light" ? "light" : "dark" },
  }
  const real = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), location.origin)
    if (url.pathname === sharedPath(TOKEN)) return params.get("who") === "sign-in" ? json({ type: "urn:mako:problem:share-sign-in", title: "Sign in to watch this Thread" }, 401) : json(thread)
    if (url.pathname === sharedReadPath(TOKEN)) {
      const read = SharedReadSchema.parse(JSON.parse(String(init?.body)))
      if (read.channel === "mako:live-read" || read.channel === "mako:live-snapshot") {
        const data = JSON.stringify(snapshot)
        return json(read.channel === "mako:live-read" ? { record: "00000000-0000-4000-8000-000000000001", offset: 0, data, total: data.length, next: null } : snapshot)
      }
      if (read.channel === "mako:transcript-document") return json({ harness: "claude", markdown: "# Fix the Settings page jump\n" })
      return json([])
    }
    return real(input, init)
  }
  Reflect.set(window, "EventSource", QuietEventSource)
  await startShareViewer(element, { origin: location.origin, token: TOKEN })
}
