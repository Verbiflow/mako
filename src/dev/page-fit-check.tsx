// Explicit fixture page: one page an agent wrote (`?page=<fixture>` from `page-fit-fixtures.ts`), drawn inline in a
// turn as the transcript draws it, for `test:page-fit-ui`. `?scrollbars=drawn` draws the transcript's scrollbars as a
// Mac set to always show them does.
import { createRoot } from "react-dom/client"
import type { Entry } from "@mako/sessions/entries"
import { ConversationTimeline } from "@/components/transcript/conversation-timeline"
import { TranscriptPaneContext } from "@/state/conversation-scope"
import { TooltipProvider } from "@/components/ui/tooltip"
import { entriesToMessages } from "@/lib/entry-messages"
import { toExchanges } from "@/lib/exchanges"
import { foldTools } from "@/lib/tools"
import { getMako } from "@/lib/bridge"
import { prefsStore, bindTheme } from "@/state/prefs"
import { installMockBridge } from "./mock-bridge"
import { PAGE_FIT_FIXTURES, type PageFitFixture } from "./page-fit-fixtures"
import { PAGE_FIT_SCRIPT, PAGE_HEIGHT_MESSAGE } from "@mako/host/contracts/page-frame"
import "../index.css"

/**
 * What the check reads (`window.__pageFit`): the page frame's height (its viewport, inside the hairline) each frame it
 * changes, and each report the page posts, from before anything is drawn. Recorded by the check once the window had
 * loaded, it missed a page that had already reported, and waited 20 s for a first report (Linux, 2026-12-05).
 */
interface PageFitTrace {
  start: number
  frames: { t: number; height: number | null }[]
  reports: { t: number; height: number; fills?: boolean; frame?: number }[]
}
const trace: PageFitTrace = { start: performance.now(), frames: [], reports: [] }
Object.assign(window, { __pageFit: trace })
const since = () => Math.round(performance.now() - trace.start)
const pageFrame = () => document.querySelector<HTMLElement>("[data-page-frame]")
addEventListener("message", (event: MessageEvent<{ type?: string; height: number; fills?: boolean }>) => {
  if (event.data?.type === PAGE_HEIGHT_MESSAGE) trace.reports.push({ t: since(), height: event.data.height, fills: event.data.fills, frame: pageFrame()?.clientHeight })
})
const sample = () => {
  const height = pageFrame()?.clientHeight ?? null
  const last = trace.frames.at(-1)
  if (!last || last.height !== height) trace.frames.push({ t: since(), height })
  requestAnimationFrame(sample)
}
requestAnimationFrame(sample)

installMockBridge()
const params = new URL(location.href).searchParams
prefsStore.set({ theme: "dark" })
bindTheme()
if (params.get("scrollbars") === "drawn") {
  const style = document.createElement("style")
  style.textContent = "::-webkit-scrollbar{width:15px}::-webkit-scrollbar-thumb{background:#555}"
  document.head.append(style)
}

const name = params.get("page") ?? "scene-vh"
const fixture = new Map<string, PageFitFixture>(Object.entries(PAGE_FIT_FIXTURES)).get(name)
if (!fixture) throw new Error(`No page fixture ${name}`)
const project = "/Users/you/site-walk"
const path = `${project}/walk/${name}.html`
// Served as the host serves a page: with the script that tells its frame how tall it is.
const url = URL.createObjectURL(new Blob([fixture.html.replace("<head>", `<head>${PAGE_FIT_SCRIPT}`)], { type: "text/html" }))

const bridge = getMako()
bridge.readThreadFile = async (_thread, read) => ({ path: read, contents: fixture.html, size: fixture.html.length, binary: false, truncated: false, mimeType: "text/html", previewUrl: url })
bridge.resolveFileUrl = (resolved) => resolved
bridge.resolveTurnMedia = async (checks) => checks.map((check) => ({ kind: "kept" as const, media: { path: check.path, file: check.path, digest: "0".repeat(64), kind: "html" as const, mimeType: "text/html", bytes: fixture.html.length } }))

const at = Date.parse("2026-12-01T09:12:00Z")
const entries: Entry[] = [
  { type: "user", id: "p-walk", text: "Make me a page to walk the site model.", at },
  { type: "tool", id: "write-walk", name: "Write", status: "completed", input: JSON.stringify({ file_path: path }), output: "File written", at: at + 1000, endedAt: at + 1000, effects: [{ kind: "create", path }] },
  { type: "text", id: "t-walk", text: "The page loads the model and lets you walk it, with each situation listed below the scene.", at: at + 2000, model: "claude-opus-5-5" },
]
const exchanges = toExchanges(foldTools(entriesToMessages(entries, { kind: "saved", provider: "claude", path: "/fixture/page-fit.jsonl" }).messages))

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <TranscriptPaneContext value="page-fit">
      <div className="h-screen bg-background text-foreground">
        <div className="mx-auto flex h-full max-w-[760px] flex-col px-6">
          <ConversationTimeline source={{ threadPath: "/fixture/page-fit.jsonl" }} identity="page-fit" exchanges={exchanges} empty={null} entrance={false} />
        </div>
      </div>
    </TranscriptPaneContext>
  </TooltipProvider>
)
