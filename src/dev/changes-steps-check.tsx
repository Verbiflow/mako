import { createRoot } from "react-dom/client"
import type { LiveSnapshot } from "@mako/host/contracts/live-conversations"
import { TURN_CHANGES_VERSION, type TurnChangedFile, type TurnChanges } from "@mako/host/contracts/turn-changes"
import { ChangesPanel } from "@/components/inspector/changes-panel"
import { WorkspaceFocusContext } from "@/components/stage/workspace-focus-context"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { GitDiff, GitFile, GitStatus } from "@/lib/types"
import { acpStore } from "@/state/acp"
import { applyLiveSnapshot } from "@/state/live-recovery"
import { bindTheme, prefsStore } from "@/state/prefs"
import { reviewTurn } from "@/state/review-scope"
import { store, useSession } from "@/state/session"
import { threadsStore } from "@/state/thread-store"
import { workspaceTransitionStore } from "@/state/workspace-transition"
import { fixtureHarnesses } from "./harness-fixtures"
import { installMockBridge } from "./mock-bridge"
import { META } from "./mock-fixtures"
import "../index.css"

/*
 * Changes, turn by turn, over a fixture: a conversation of seven turns on a small ledger project, each changing a
 * few files here, some of them tests. It opens on turn 3 in the Review layout; `?layout=files` opens the Files list
 * on what isn't committed instead, `?theme=dark` draws dark. `scripts/test-changes-steps-ui.mjs` drives it.
 */

const mock = installMockBridge()
const ROOT = "/work/ledger"
const id = "2b6e9d14-7c3a-4f0e-9a21-5d8c4b3e1f70"
const request = (n: number) => `2b6e9d14-000${n}-4f0e-9a21-5d8c4b3e1f70`

interface Change { path: string; kind: TurnChangedFile["kind"]; added: number; removed: number }
const TURNS: { text: string; files: Change[] }[] = [
  { text: "Add a ledger entry model", files: [
    { path: "src/ledger/entry.ts", kind: "create", added: 18, removed: 0 },
    { path: "src/ledger/entry.test.ts", kind: "create", added: 26, removed: 0 },
  ] },
  { text: "Parse amounts as integer cents", files: [
    { path: "src/ledger/money.ts", kind: "create", added: 22, removed: 0 },
    { path: "src/ledger/money.test.ts", kind: "create", added: 31, removed: 0 },
  ] },
  { text: "Group entries by month for the summary", files: [
    { path: "src/ledger/summary.ts", kind: "create", added: 24, removed: 0 },
    { path: "src/ledger/entry.ts", kind: "modify", added: 4, removed: 1 },
    { path: "src/ledger/__tests__/summary.ts", kind: "create", added: 38, removed: 0 },
    { path: "tests/fixtures/march.json", kind: "create", added: 12, removed: 0 },
  ] },
  { text: "Export the summary as CSV", files: [
    { path: "src/export/csv.ts", kind: "create", added: 20, removed: 0 },
    { path: "tests/export/csv.test.ts", kind: "create", added: 17, removed: 0 },
    { path: "docs/export.md", kind: "modify", added: 6, removed: 0 },
  ] },
  { text: "Handle refunds as negative entries", files: [
    { path: "src/ledger/entry.ts", kind: "modify", added: 7, removed: 2 },
    { path: "src/ledger/money.ts", kind: "modify", added: 5, removed: 1 },
    { path: "src/ledger/entry.test.ts", kind: "modify", added: 14, removed: 0 },
  ] },
  { text: "Cache monthly totals", files: [
    { path: "src/ledger/summary.ts", kind: "modify", added: 9, removed: 3 },
    { path: "src/ledger/cache.ts", kind: "create", added: 15, removed: 0 },
  ] },
  { text: "Write the release note", files: [{ path: "CHANGELOG.md", kind: "modify", added: 5, removed: 0 }] },
]

const ref = (fill: string) => `sha256:${fill.repeat(64)}`
const records: TurnChanges[] = TURNS.map((turn, index) => {
  const files = [...turn.files].sort((a, b) => a.path.localeCompare(b.path)).map((file, at): TurnChangedFile => ({
    path: `${ROOT}/${file.path}`, root: "r-ledger", relative: file.path, kind: file.kind,
    own: { added: file.added, removed: file.removed },
    before: file.kind === "create" ? null : ref(String.fromCharCode(97 + at)), after: ref(String.fromCharCode(101 + at)),
    entries: { first: 100 * index + at, last: 100 * index + at + 4 },
  }))
  return {
    version: TURN_CHANGES_VERSION, state: "settled", thread: "fixture-thread", turn: request(index + 1),
    own: { files: files.length, added: turn.files.reduce((sum, file) => sum + file.added, 0), removed: turn.files.reduce((sum, file) => sum + file.removed, 0) },
    maybe: { files: 0, added: 0, removed: 0 }, others: { files: 0, added: 0, removed: 0 },
    files, more: 0, journal: "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f", through: 100 * index + 50, at: Date.now() - (7 - index) * 600_000,
  }
})

const gitFile = (file: Change): GitFile => ({ path: file.path, status: file.kind === "create" ? "added" : "modified", staged: false, insertions: file.added, deletions: file.removed, binary: false })

/** A file's lines: `count` of them, numbered, so a diff has something to read. */
const body = (path: string, count: number, from = 0) => Array.from({ length: count }, (_, line) => `${path.endsWith(".md") ? `Line ${from + line + 1} of the notes.` : `export const value${from + line + 1} = ${from + line + 1}`}\n`).join("")
function turnDiff(path: string, change: Change | undefined): GitDiff {
  const added = change?.added ?? 3
  const kept = change?.kind === "create" ? 0 : 6
  const old = change?.kind === "create" ? null : body(path, kept + (change?.removed ?? 0))
  return { path, binary: false, oldFile: old === null ? null : { name: path, contents: old }, newFile: { name: path, contents: body(path, kept) + body(path, added, 100) } }
}

// What isn't committed: the last three turns' files.
const uncommitted = new Map<string, Change>()
for (const turn of TURNS.slice(3)) for (const file of turn.files) uncommitted.set(file.path, file)
const status: GitStatus = {
  cwd: ROOT, root: ROOT, branch: "monthly-summary", head: "b".repeat(40), upstream: "origin/monthly-summary", ahead: 3, behind: 0,
  files: [...uncommitted.values()].map(gitFile),
}

const bridge = window.mako!
window.mako = {
  ...bridge,
  gitStatus: async () => status,
  gitLog: async () => [],
  gitDiff: async (path: string) => turnDiff(path, uncommitted.get(path)),
  liveTurnChanges: async (_id, requestId, workspace) => {
    const at = TURNS.findIndex((_, index) => request(index + 1) === requestId)
    return { root: workspace ?? ROOT, files: (TURNS[at]?.files ?? []).map(gitFile) }
  },
  liveTurnDiff: async (_id, requestId, path) => {
    const at = TURNS.findIndex((_, index) => request(index + 1) === requestId)
    return turnDiff(path, TURNS[at]?.files.find((file) => file.path === path))
  },
  liveTurnWriters: async () => null,
}

const snapshot: LiveSnapshot = {
  session: { id, harness: "claude", nativeId: "fixture", cwd: ROOT, title: "Monthly summary", connection: "connected", status: "ready", modes: [], currentMode: null, configOptions: [] },
  revision: 1,
  createdAt: 1,
  base: null,
  permissions: [],
  requests: TURNS.map((turn, index) => ({ id: request(index + 1), text: turn.text, attachments: [], status: "completed", changes: records[index] })),
  blocks: TURNS.flatMap((turn, index) => [{ type: "user" as const, text: turn.text, requestId: request(index + 1) }, { type: "text" as const, text: "Done." }]),
}

const params = new URLSearchParams(location.search)
const dark = params.get("theme") === "dark"
document.documentElement.classList.toggle("light", !dark)
prefsStore.set({ theme: dark ? "dark" : "light", changesView: params.get("layout") === "files" ? "files" : "review", diffStyle: "unified", foldTestFiles: false, autoOpenDiff: false })
bindTheme()
threadsStore.set({ composerHarness: "claude", descriptors: fixtureHarnesses })
store.set({ phase: "ready", meta: { ...META, cwd: ROOT }, git: status })
workspaceTransitionStore.set({ kind: "ready" })
acpStore.set({ activeKey: id })
mock.setLiveSnapshot(snapshot)
applyLiveSnapshot(snapshot)
if (params.get("layout") !== "files") reviewTurn(ROOT, { conversation: id, requestId: request(3), prompt: TURNS[2]!.text })

export function Fixture() {
  const cwd = useSession((state) => state.meta?.cwd)
  return (
    <TooltipProvider>
      <WorkspaceFocusContext.Provider value={{ cwd, ready: true, identity: `fixture:${cwd}` }}>
        <main className="flex h-screen justify-center bg-shell text-foreground">
          <aside data-changes className="flex w-[480px] min-w-0 shrink-0 flex-col bg-surface"><ChangesPanel /></aside>
        </main>
      </WorkspaceFocusContext.Provider>
    </TooltipProvider>
  )
}

const node = document.getElementById("root")
if (node) createRoot(node).render(<Fixture />)
