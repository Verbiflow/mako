// Explicit fixture page: what an agent showed from outside its Thread's folder, read and served as the host does it.
import { createRoot } from "react-dom/client"
import type { Entry } from "@mako/sessions/entries"
import { ConversationTimeline } from "@/components/transcript/conversation-timeline"
import { TranscriptPaneContext } from "@/state/conversation-scope"
import { TooltipProvider } from "@/components/ui/tooltip"
import { entriesToMessages } from "@/lib/entry-messages"
import { toExchanges } from "@/lib/exchanges"
import { foldTools } from "@/lib/tools"
import { getMako } from "@/lib/bridge"
import type { FileContents } from "@/lib/types"
import { prefsStore, bindTheme } from "@/state/prefs"
import { installMockBridge } from "./mock-bridge"
import "../index.css"

/**
 * The page `scripts/test-preview-recovery-ui.mjs` opens in Electron. Every read goes to that process
 * (`mako-file://read/?path=…`), which reads with the host's own `ConversationFiles` and serves the URLs it signs with
 * the host's own reader, so what's drawn here is what a window is served. `?files=` names the files shown, each an
 * absolute path; `?theme=light|dark`.
 */
installMockBridge()
const params = new URL(location.href).searchParams
prefsStore.set({ theme: params.get("theme") === "light" ? "light" : "dark" })
bindTheme()

const shown: { path: string; caption: string }[] = JSON.parse(params.get("files") ?? "[]")
const bridge = getMako()
// `answered` once the read came back: the URLs in it are signed by the host's clock when it answers, not when asked.
const reads: { path: string; at: number; answered: boolean }[] = []
const revealed: { path: string; place?: string }[] = []
Reflect.set(globalThis, "previewRecovery", { reads, revealed })
bridge.readThreadFile = async (_thread, path, purpose) => {
  const read = { path, at: Date.now(), answered: false }
  reads.push(read)
  try {
    const answer = await fetch(`mako-file://read/?${new URLSearchParams({ path, purpose: purpose ?? "" })}`)
    if (!answer.ok) throw new Error(await answer.text())
    // SAFETY: the test's Electron process answers this route with `ConversationFiles.read`'s own FileContents.
    return (await answer.json()) as FileContents
  } finally {
    read.answered = true
  }
}
bridge.resolveFileUrl = (url) => url
bridge.resolveTurnMedia = async (checks) => checks.map((check) => {
  const video = check.path.endsWith(".mp4")
  return { kind: "kept" as const, media: { path: check.path, file: check.path, kind: video ? "video" as const : "image" as const, mimeType: video ? "video/mp4" : "image/jpeg", bytes: 1 } }
})
bridge.revealPath = async (path, place) => {
  revealed.push({ path, ...place && { place } })
}

let clock = Date.parse("2026-12-06T04:20:00Z")
const at = (seconds: number) => (clock += seconds * 1000)
const entries: Entry[] = [
  { type: "user", id: "p", text: "Download the benchmark media and show me.", at: at(0) },
  {
    type: "tool", id: "show", name: "mcp_mako_show", status: "completed", at: at(1), endedAt: at(1),
    input: JSON.stringify({ files: shown }),
    output: `Shown to the person in your reply: ${shown.map((file) => file.path.split("/").at(-1)).join(", ")}. Don't embed these again.`,
    details: [{ type: "media", via: "show", files: shown }],
  },
  { type: "text", id: "t", text: "Here are the side-by-side clip, the chase camera and the comparison frame.", at: at(2), model: "gemini-4-neon" },
]
const exchanges = toExchanges(foldTools(entriesToMessages(entries, { kind: "saved", provider: "antigravity", path: "/fixture/preview-recovery.jsonl" }).messages))

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <TranscriptPaneContext value="preview-recovery">
      <div className="h-screen bg-background text-foreground">
        <div className="mx-auto flex h-full max-w-[760px] flex-col px-6">
          <ConversationTimeline source={{ threadPath: "/fixture/preview-recovery.jsonl" }} identity="preview-recovery" exchanges={exchanges} empty={null} entrance={false} />
        </div>
      </div>
    </TranscriptPaneContext>
  </TooltipProvider>
)
