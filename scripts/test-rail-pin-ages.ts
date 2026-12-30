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
const now = Date.now()
const ago = (minutes: number) => now - minutes * 60_000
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

// A followed parent on the other desktop has no native catalog entry here. Its native ID and
// file name can coincide with an unrelated local file, but the two Sessions are distinct.
const { railSearchStore, setRailSearching } = await import("@/state/rail-search")
const { prefsStore } = await import("@/state/prefs")
const { catalogItems } = await import("@/components/palette/palette-sources")
const { selectAcpPresence } = await import("@/state/acp-presence")
const { acpStore } = await import("@/state/acp-state")
const { threadTitle } = await import("@/state/thread-titles")
const title = "Can we pick this thread"
const remote = id(700)
const key = id(701)
const folder = "D:\\projects\\orchard"
const first: LiveSummary = {
  session: { ...summaries[0]!.session, id: key, cwd: "", status: "ready", title: "Original review", nativeId: refs[0]!.nativeId },
  threadPath: refs[0]!.path, threadId: remote, sessionId: id(702), threadTitle: title, elsewhere: "Studio", accountListed: true,
  revision: 1, createdAt: ago(8_000), promptedAt: ago(6_000), movedAt: ago(1), quietSince: now,
  fins: Array.from({ length: 127 }, (_, n) => ({
    thread: id(1000 + n), name: "Review " + n, harness: "codex", state: { kind: "idle" as const },
    startedAt: new Date(ago(n === 83 ? 5_800 : 7_100 + n)).toISOString(),
  })),
}
listLive([first])
const parentRow = (html: string) => {
  const rows = html.split('data-conversation-id="' + key + '"')
  assert.equal(rows.length, 2, "exactly one parent")
  return rows[1]!.split("data-thread-row")[0]!
}
setPref("railPins", [remote])
for (const mode of ["project", "apexes", "apex-fins", "recent"] as const) {
  const html = rail(mode)
  const row = parentRow(html)
  assert.match(row, /data-offline/)
  assert.match(row, />4d</)
  assert.match(html, /Fin started · /)
  assert.doesNotMatch(html, /seen now/)
  if (mode === "apex-fins") {
    assert.equal((html.match(/data-fin-row=/g) ?? []).length, 6)
    assert.match(html, /data-fins-more="121"/)
  }
}
setPref("railPins", [])
listLive([{ ...first, revision: 2, rail: { project: { folder } } }])
const project = rail("project")
assert.match(project, /data-project-name="orchard"/)
assert.match(project, /aria-description="Studio" title="orchard · Studio"/, "a device hint remains accessible when the rail cannot fit it")
assert.match(parentRow(project), />4d</)
const palette = catalogItems([], new Set(), threadTitle, selectAcpPresence(acpStore.get())).find((item) => item.id === "thread:" + remote)!
assert.equal(palette.at, ago(5_800), "the latest Fin start wins even in the middle of the roster")
assert.ok(palette.fields.some((field) => field.text === "Original review"))
assert.match(palette.meta!, /orchard.*Studio.*offline/)
assert.ok(!palette.meta!.includes(folder))
const path = "d:/projects/orchard"
setPref("collapsedGroups", ["ws:" + path])
setPref("hiddenProjects", [path])
assert.doesNotMatch(rail("project"), /Can we pick/)
setPref("railScope", "workspace")
setPref("agentHarnessFilter", ["claude"])
const saved = prefsStore.get()
for (const query of ["can we pick", "original review", "Studio", remote, first.sessionId!, key]) {
  railSearchStore.set({ searching: true, query })
  assert.match(parentRow(rail("project")), />4d</)
}
setRailSearching(false)
assert.doesNotMatch(rail("project"), /Can we pick/)
assert.deepEqual(prefsStore.get(), saved)
setPref("agentHarnessFilter", [])
setPref("railScope", "all")
listLive([{ ...first, revision: 3, promptedAt: ago(2) }])
threadsStore.set({ threads: [...refs, { harness: "codex", path: "/tmp/scratch", nativeId: "scratch", cwd: "/tmp", title: "Local scratch" }] })
const sparse = rail("project")
assert.match(sparse, /Other sessions/)
assert.ok(sparse.indexOf('data-thread-id="' + remote + '"') < sparse.indexOf('data-project-name="desk"'), "the most recently worked folder can be a sparse listing")
console.log("A followed parent with 127 Fins stays searchable by title, Session, device and identity without changing the view")
