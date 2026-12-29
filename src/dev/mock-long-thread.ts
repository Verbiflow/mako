import type { Entry } from "@mako/sessions/entries"
import type { LiveHistoryRead } from "@mako/host/contracts/live-history"
import { UNREPAIRED_READ } from "@mako/host/contracts/live-conversations"
import { electronRefusal } from "./mock-electron-error"
import type { LiveRequest, LiveSnapshot, LiveSummary } from "@mako/host/contracts/live-conversations"
import { arrayBlocks, historyCapture, historyPage, historyRange, HistoryVersions, type HistoryValue } from "@mako/host/contracts/history-pages"
import { promptWords, snapshotPromptIndex } from "@mako/host/contracts/prompt-index"
import { personPromptedAt } from "@mako/host/contracts/worked-at"
import type { ThreadRef } from "@/lib/types"

/*
 * `?mock&app=long-thread`: one Thread of 2,400 questions (or `&questions=`), its first quarter in the harness's own record and the rest in
 * Mako's journal, read a page at a time as a host serves it: the snapshot holds the newest page, earlier pages and
 * ranges come from the same contract functions the host's reader calls, and the prompt index from the same build.
 * What the turn navigator is checked against: a tick for every question, loaded or not.
 * `&repairing`: this desk's host began reading the account's list again, after it missed an update, just as the window
 * read the Thread's newest page. Every read after it (an earlier page, a turn this window let go of, its view read
 * again, the prompt index, the rest of the newest turn's long command output) is refused as the host refuses a read it
 * can't confirm yet, until `window.longScene.repaired()` says the repair completed, as the host says it (`live-listed`
 * with `ownerBack`). `window.longScene.repair()` begins one later, and `window.longScene.restarted()` ends one as this
 * desk's host restarting does: the new host refused nothing, so it names nothing. `window.longScene.batch()` sends a
 * batch of the Thread's, which a window holding no view of it can't merge.
 * `&release`: the window lets go of this Thread's turns past a small budget (64 KB, where a desk allows 24 MB), as it
 * does of a long one's, so a turn scrolled back to is read again.
 */

export const LONG_THREAD = "10a90000-0000-4000-8000-0000000010a9"
export const LONG_CONVERSATION = "10a90000-0001-4000-8000-0000000010a9"
const LONG_SESSION = "10a90000-1001-4000-8000-0000000010a9"
const TITLE = "Tune the desk for very long Threads"
const CWD = "/Users/you/mako"
const PATH = "/mock/long-thread.jsonl"
/** `&questions=60`: a shorter Thread, a tick a question, for the single question's flyout. */
const asked = Number(new URLSearchParams(globalThis.location?.search).get("questions"))
const TURNS = Number.isInteger(asked) && asked > 0 ? asked : 2_400
// A long run of Fin reports can push every question off the newest page.
const reports = Number(new URLSearchParams(globalThis.location?.search).get("reports"))
const questions = Number.isSafeInteger(reports) && reports > 0 ? Math.max(1, TURNS - reports) : TURNS
const RECORDED = questions < TURNS ? 0 : Math.floor(TURNS / 4)
const STARTED = Date.now() - 40 * 86_400_000
const EPOCH = "10a90000-0000-4000-8000-00000000e90c"

const ASKS = [
  "Why does the rail redraw every row when one Thread moves?",
  "Read the transcript's paging code and tell me where a long Thread spends its first second.",
  "The composer loses its draft when I switch Threads quickly. Find out why.",
  "Make the Changes panel keep its scroll position across refreshes.",
  "Check whether the journal's turn index stays in step after a fork.",
  "Can the navigator show every question, not only the loaded ones?",
  "Run the transcript suites again and tell me which case is slow.",
  "Look at this screenshot: the flyout's copy button sits too close to the edge.",
]

const DETAIL = [
  "It should stay quiet at rest and precise on hover.",
  "Keep the change small, and say why in the commit.",
  "Use the fixtures, not a live Thread.",
  "Light and dark both, please.",
]

const ANSWERS = [
  "The rail's rows read the whole live list, so a batch for one Thread made each row compare its props. Each row now reads its own Thread's summary, and only that row draws again.",
  "Most of the first second is the first page's JSON: the snapshot carried every request's context. The read now leaves resources out, and the first page arrives in a third of the time.",
  "The draft is saved on blur, and a quick switch unmounted the composer before the blur fired. It's now saved as you type, a moment after the last key.",
  "The panel rebuilt its list on each refresh, so the scroller lost its anchor. The list now keeps its rows by path, and the anchor stays.",
]

function question(turn: number): string {
  if (turn >= questions) return `[mako · from reader-${turn} (agent), not the person]\nFinished reviewing page ${turn}.`
  const ask = ASKS[turn % ASKS.length]!
  if (turn === 2) return `${ask}\n\nWhat I see: the first page arrives fast, then the window stalls while it reads every request again.\n\n${DETAIL.join("\n")}\n\n${"Notes from the trace: each read walks the journal from its start. ".repeat(14)}`
  if (turn % 9 === 4) return `${ask}\n\n${DETAIL[turn % DETAIL.length]}`
  return `${ask} (${turn + 1})`
}

function attachments(turn: number): Extract<Entry, { type: "user" }>["attachments"] {
  if (turn % 25 !== 7) return undefined
  return [{ type: "attachment", name: `screenshot-${turn + 1}.png`, mimeType: "image/png", source: { kind: "unavailable", reason: "A fixture" } }]
}

const at = (turn: number) => STARTED + turn * 23 * 60_000
const requestId = (turn: number) => `10a90000-${String(turn).padStart(4, "0")}-4000-8000-000000000000`

function turnEntries(turn: number): Entry[] {
  const said = { type: "user" as const, text: question(turn), at: at(turn), ...attachments(turn) && { attachments: attachments(turn) } }
  const answer: Entry = { type: "text", text: ANSWERS[turn % ANSWERS.length]!, at: at(turn) + 90_000 }
  const read: Entry = { type: "tool", id: `long-read-${turn}`, toolKind: "read", title: "Read src/components/transcript/conversation-timeline.tsx",
    input: "{\"path\":\"src/components/transcript/conversation-timeline.tsx\"}", output: "export function ConversationTimeline", status: "completed" }
  if (turn < RECORDED) return [{ ...said, id: `long-user-${turn}` }, { ...read, id: `long-read-${turn}` }, { ...answer, id: `long-text-${turn}` }]
  const steer: Entry[] = turn % 31 === 10 ? [{ type: "user", text: "Also keep the old reader working.", steeringFor: requestId(turn), at: at(turn) + 30_000 }] : []
  // The newest turn ran the transcript tests too, whose output is longer than a page carries: its rest is read when its
  // row opens.
  const ran: Entry[] = turn === TURNS - 1 ? [{ type: "tool", id: "long-run", toolKind: "execute", title: "npm run test:transcript",
    input: "{\"command\":\"npm run test:transcript\"}", output: `${"ok: keeps its rows by path\n".repeat(120)}all passed`, status: "completed" }] : []
  return [{ ...said, requestId: requestId(turn) }, read, ...ran, ...steer, answer]
}

function requests(): LiveRequest[] {
  return Array.from({ length: TURNS - RECORDED }, (_, offset): LiveRequest => {
    const turn = RECORDED + offset
    return { id: requestId(turn), createdAt: at(turn), text: question(turn), attachments: [], status: "completed",
      tuning: { model: "claude-sonnet-5-5", options: {} }, mode: "full" }
  })
}

export function longRefs(): ThreadRef[] {
  return [{ harness: "claude", nativeId: "long-native", path: PATH, cwd: CWD, title: TITLE, updatedAt: new Date(at(TURNS - 1)).toISOString(),
    startedAt: new Date(STARTED).toISOString(), threadId: LONG_THREAD, sessionId: LONG_SESSION, bytes: 9_000_000 }]
}

export function longSnapshot(): LiveSnapshot {
  const recorded = Array.from({ length: RECORDED }, (_, turn) => turnEntries(turn)).flat()
  const blocks = Array.from({ length: TURNS - RECORDED }, (_, offset) => turnEntries(RECORDED + offset)).flat()
  return {
    session: { id: LONG_CONVERSATION, harness: "claude", nativeId: "long-native", cwd: CWD, title: TITLE, connection: "connected", status: "ready",
      modes: [{ id: "bypassPermissions", name: "Full access", access: "full" }], currentMode: "bypassPermissions", configOptions: [] },
    revision: 1,
    epoch: EPOCH,
    createdAt: STARTED,
    threadPath: PATH,
    threadId: LONG_THREAD,
    sessionId: LONG_SESSION,
    base: { ref: { harness: "claude", nativeId: "long-native", path: PATH, cwd: CWD, title: TITLE }, entries: recorded, start: 0, total: recorded.length, hasEarlier: false },
    baseCoveredBlocks: 0,
    baseLiveStart: 0,
    permissions: [],
    requests: requests(),
    blocks,
    control: { activeBindingId: LONG_CONVERSATION, bindings: [], merges: [], transfers: [], actions: [] },
  }
}

export function longSummary(snapshot: LiveSnapshot): LiveSummary {
  const { session, revision, createdAt, threadPath, threadId, sessionId, requests, control } = snapshot
  return { session, revision, createdAt, threadPath, threadId, sessionId, threadTitle: TITLE, promptedAt: personPromptedAt(requests, control?.actions) }
}

export const LONG_TITLE = TITLE

/** A paged reader of the scene's one conversation, answering each read as the host's reader would. */
export function longReader(snapshot: LiveSnapshot, repairing: () => boolean = () => false): (input: LiveHistoryRead) => HistoryValue {
  const token = "10a90000-0000-4000-8000-00000000703e"
  const versions = new HistoryVersions()
  const live = arrayBlocks(snapshot.blocks)
  const expired = () => new Error("This history view expired. Open the conversation again to refresh it.")
  // A repair refuses every read the window makes once it holds the view it opened with.
  let viewed = false
  return (input) => {
    if (viewed && repairing()) throw electronRefusal("mako:live-read", UNREPAIRED_READ)
    if (input.kind === "snapshot") {
      viewed = true
      if (input.ifCurrent?.token === token && input.epoch === EPOCH && input.ifCurrent.revision === snapshot.revision)
        return { kind: "unchanged", token, revision: snapshot.revision, epoch: EPOCH }
      return historyCapture(token, snapshot, versions, input.epoch === EPOCH ? input.from : undefined, live)
    }
    if (input.kind === "part" || input.token !== token) throw expired()
    if (input.kind === "earlier") return historyPage(token, snapshot, input.before, versions, live)
    if (input.kind === "range") return historyRange(token, snapshot, input.from, input.to, versions, live)
    if (input.kind === "prompts") return snapshotPromptIndex(token, snapshot, live, input.before)
    if (input.kind === "prompt") {
      const base = snapshot.base!
      const words = promptWords(input.at.side === "live" ? live.at(input.at.index) : base.entries[input.at.index - base.start])
      if (!words) throw new Error("That prompt is no longer in this conversation.")
      return words
    }
    if (input.kind === "detail") {
      const place = input.at
      const entry = place.kind === "live" ? live.at(place.index) : snapshot.base!.entries.find((each) => each.id === place.id)
      if (!entry) throw new Error("That retained history item is unavailable.")
      return entry
    }
    throw new Error("The mock keeps no originals.")
  }
}
