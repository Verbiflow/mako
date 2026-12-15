import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { LiveSummary } from "@mako/host/contracts/live-conversations"
import { AgentThreads } from "@/components/rail/agent-threads"
import { TooltipProvider } from "@/components/ui/tooltip"
import { listLive } from "@/state/live-recovery"
import { setPref, togglePinned, type RailGrouping } from "@/state/prefs"
import { threadsStore } from "@/state/thread-store"

// A recently written file and a live-only listing both have older prompts. Pinning either must not
// change the age, including when the pin leaves the first page and when the person changes views.
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0")
const cwd = "/Users/someone/desk"
const ago = (minutes: number) => Date.now() - minutes * 60_000
const refs = Array.from({ length: 10 }, (_, n) => ({
  harness: "codex", title: "Catalog " + n, nativeId: "native" + n, path: "/catalog/" + n,
  cwd, threadId: id(n), sessionId: id(100 + n), updatedAt: new Date(ago(3)).toISOString(),
}))
const summaries = Array.from({ length: 11 }, (_, n): LiveSummary => ({
  session: { id: id(200 + n), harness: "codex", cwd, status: n === 10 ? "ready" : "closed", connection: "connected", modes: [], currentMode: null, configOptions: [] },
  revision: 1, createdAt: ago(55), movedAt: ago(2), promptedAt: ago(n + 15),
  threadId: id(n), sessionId: id(100 + n), threadPath: refs[n]?.path,
}))
threadsStore.set({ threads: refs, loaded: true, working: {}, attention: {} })
listLive(summaries)
function rail(mode: RailGrouping) {
  setPref("railGrouping", mode)
  return renderToStaticMarkup(createElement(TooltipProvider, null, createElement(AgentThreads)))
}
function age(html: string, n: number) {
  const parts = html.split('data-thread-id="' + id(n) + '"')
  assert.equal(parts.length, 2, "one visible row for Thread " + n)
  return parts[1]!.split("data-thread-row")[0]!.match(/>(\d+m)</)?.[1]
}
assert.equal(age(rail("project"), 0), "15m")
togglePinned(refs[0]!.path, id(0))
togglePinned(undefined, id(10))
for (const mode of ["project", "apexes", "apex-fins"] as const) {
  const html = rail(mode)
  assert.equal(age(html, 0), "15m", mode + " retains the catalog prompt")
  assert.equal(age(html, 10), "25m", mode + " retains the live prompt")
}
for (const ref of refs.slice(1, 9)) togglePinned(ref.path, ref.threadId)
const page = rail("project")
assert.match(page, /2 more pinned/)
assert.ok(!page.includes(id(10)))
assert.equal(age(rail("apexes"), 10), "25m")
for (const ref of refs.slice(1, 3)) togglePinned(ref.path, ref.threadId)
const again = rail("project")
assert.equal(age(again, 10), "25m")
assert.equal(age(again, 0), "15m")
console.log("The pinned catalog and live rows retain their ages across paging and grouping")
