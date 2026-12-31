// Explicit fixture page: a page an agent made, linked with a query in its answer, drawn inline as a window or the web
// client draws it, for `test:page-assets-ui`.
import { useRef } from "react"
import { createRoot } from "react-dom/client"
import type { Entry } from "@mako/sessions/entries"
import { ConversationTimeline } from "@/components/transcript/conversation-timeline"
import { TranscriptPaneContext } from "@/state/conversation-scope"
import { TooltipProvider } from "@/components/ui/tooltip"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { FileViewer } from "@/components/viewer/file-viewer"
import { entriesToMessages } from "@/lib/entry-messages"
import { toExchanges } from "@/lib/exchanges"
import { foldTools } from "@/lib/tools"
import { getMako } from "@/lib/bridge"
import type { FileContents } from "@/lib/types"
import { prefsStore, bindTheme } from "@/state/prefs"
import { DESK_ORIGIN, resolveDeskPreviewUrl } from "@mako/host/contracts/desk-url"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/**
 * The page `scripts/test-page-assets-ui.mjs` opens in Electron. Every read goes to that process (`<server>/read`),
 * which reads with the host's own `ConversationFiles`; the URLs it signs are loaded as a packaged window loads them
 * (`?route=desk`: `mako-app://desk/__mako_file/…`, served with the window's reader) or as the web client does through
 * the gateway (`?route=relay`: `<server>/file/asset/…`, the signed reader alone). `?page=` is the page's path and
 * `?query=` what the answer's link asks of it; `?theme=light|dark`.
 */
installMockBridge()
const params = new URL(location.href).searchParams
prefsStore.set({ chatStyle: params.get("style") === "console" ? "console" : "reader", theme: params.get("theme") === "light" ? "light" : "dark" })
bindTheme()

const server = params.get("server") ?? ""
const page = params.get("page") ?? "/fixture/walk/viewer.html"
const query = params.get("query") ?? ""
const bridge = getMako()
bridge.readThreadFile = async (_thread, path, purpose) => {
  const answer = await fetch(`${server}/read?${new URLSearchParams({ path, purpose: purpose ?? "" })}`)
  if (!answer.ok) throw new Error(await answer.text())
  // SAFETY: the test's Electron process answers this route with `ConversationFiles.read`'s own FileContents.
  return (await answer.json()) as FileContents
}
const SIGNED = "mako-file://asset/"
bridge.resolveFileUrl = params.get("route") === "relay"
  ? (url) => (url.startsWith(SIGNED) ? `${server}/file/asset/${url.slice(SIGNED.length)}` : url)
  : (url) => resolveDeskPreviewUrl(url, `${DESK_ORIGIN}/index.html`, "page-assets")

const at = Date.parse("2026-12-07T12:10:00Z")
const entries: Entry[] = [
  { type: "user", id: "p", text: "Make the chair viewer read its model from the data folder, on WebGPU.", at },
  { type: "text", id: "t", text: page.endsWith(".png") ? `[picture.png](file://${page})` : `The viewer now loads the chair from its data folder, with the vendored three.js beside it: [viewer.html](file://${page}${query}).`, at: at + 2000, model: "claude-opus-5-5" },
]
const exchanges = toExchanges(foldTools(entriesToMessages(entries, { kind: "saved", provider: "claude", path: "/fixture/page-assets.jsonl" }).messages))

/** The answer, as the workbench's agent tab draws it. */
export function Answer() {
  return (
    <TranscriptPaneContext value="page-assets">
      <div className="h-full overflow-auto bg-background text-foreground">
        <div className="mx-auto flex max-w-[760px] flex-col px-6">
          <ConversationTimeline source={{ threadPath: "/fixture/page-assets.jsonl" }} identity="page-assets" exchanges={exchanges} empty={null} entrance={false} />
        </div>
      </div>
    </TranscriptPaneContext>
  )
}

/** The workbench, so the page's Open in a tab opens beside the answer as it does in a window. */
export function Workbench() {
  const workspace = useRef<HTMLDivElement>(null)
  return (
    <WorkspaceFocusContext.Provider value={{ cwd: page.slice(0, page.lastIndexOf("/")), ready: true, identity: "fixture:page-assets" }}>
      <main className="flex h-screen bg-background text-foreground">
        <FileViewer AgentSurface={Answer} workspaceRef={workspace} className="min-w-0 flex-1" />
      </main>
    </WorkspaceFocusContext.Provider>
  )
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <Workbench />
  </TooltipProvider>
)
