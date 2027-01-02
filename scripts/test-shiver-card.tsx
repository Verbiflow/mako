import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"
import type { ReactElement } from "react"
import type { AgentsRespondInput, ChildState } from "@mako/host/contracts/agents"
import { CHILD_GROUPS, childGroup, childStateOf, membershipLine, type ChildGroup, rollup, rollupChip, rollupLabel, rollupLine } from "@mako/host/contracts/children"
import type { FinReportCard } from "@mako/host/contracts/fin-reports"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { discussionBack, takeDiscussion } from "@/components/viewer/discussion-return"
import { moveIntent, personNow } from "@/state/screen-origin"
import { NeedsRow, SettledLine, ShiverCard, ShiverLineRow } from "@/components/viewer/shiver-card"
import { wakeReader } from "@/components/transcript/use-wake-reports"
import { FinReports } from "@/components/transcript/fin-report"
import { TranscriptSourceContext } from "@/components/transcript/source-context"
import { APEX_CONVERSATION, APEX_THREAD, APEX_TITLE, apexFin, apexFins, apexSnapshot, apexSummaries, benchApexes, benchChild, CHURN } from "@/dev/mock-apex-thread"
import { reconcileRoster } from "@/lib/native-roster"
import { buildRows, openWorkIndex, shiverRowKey, workJump } from "@/lib/shiver-rows"
import { stopFins } from "@/state/live-stop"
import { acpStore, threadChildren } from "@/state/acp-state"
import { answerFin, personAsks } from "@/state/fin-asks"
import { applyLiveBatch, applyLiveSnapshot, listLive, markLiveOwnerDisconnected, unlistLive } from "@/state/live-recovery"

/**
 * The Shiver card (`shiver-card.tsx`) at the end of an Apex's transcript, and the Shiver update a wake of reports
 * reads as (`FinReports`), drawn without a window from the mock desk's Apex scene: "Mobile polish" and its twelve
 * Fins in every state. The header counts every Fin, needs-you first, an idle Fin its own group; what needs the
 * person and what's live is listed, the done and idle folded into one line; every Fin is reachable, forty as twelve;
 * a needs-you row shows its question, its options with the recommended one
 * first and labelled; a row's time is its turn's, never the Fin's age; a Fin asking the Thread that started it says
 * so in those words; only a structured pull draws the glyph; a quiet Fin says how long and
 * offers Message, Do this first and Stop without hover; an answer goes through the Apex's host as the person's own,
 * and moves the Fin from Needs you everywhere the one rollup is read. A wake's update keeps open only what needs
 * someone, says where it's answered, and folds the rest into one line. Was `test-shiver-card-ui.mjs` in a window.
 */

const scene = apexFins()
// A compact change has already recovered unchanged entries from the held roster.
const held = { agents: scene, limited: false }
const renamed = { ...scene[0]!, title: "Updated in the same millisecond" }
const patched = { ...held, agents: [renamed, ...scene.slice(1)] }
assert.equal(reconcileRoster(held, patched) === patched, true, "no second copy of a reconciled patch")
const reordered = { ...held, agents: structuredClone(scene).reverse() }
assert.equal(reconcileRoster(held, reordered)?.agents[0], scene.at(-1))
assert.equal(personAsks(scene) === personAsks(scene), true, "every wake reads one roster's questions together")
const byName = (agents: readonly NativeAgent[], name: string) => agents.find((agent) => agent.child?.name === name)!
const threadOf = (name: string) => byName(scene, name).child!.thread
// A harness's mark reads as its initials until the host describes it; it isn't words on the row.
const text = (html: string) => html.replace(/<span[^>]*aria-hidden="true">[a-z]{1,3}<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()

let revision = 1
/** The Apex's roster as its host's next batch says it. */
function roster(agents: readonly NativeAgent[]): readonly NativeAgent[] {
  applyLiveBatch({ id: APEX_CONVERSATION, revision: ++revision, updates: [], nativeAgents: { agents: [...agents], limited: false } })
  return threadChildren(acpStore.get(), APEX_THREAD)
}
acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
listLive(apexSummaries())
const children = roster(scene)
assert.equal(children.length, 12, "the Apex's twelve Fins, read as the card reads them")

// The header: every Fin counted, in the one rollup every surface reads, the detail left to screen readers.
const counts = rollup(children)
assert.equal(rollupLine(counts), "2 need you · 5 working · 2 queued · 1 idle · 2 done", "needs-you first, an idle Fin its own group")
assert.equal(rollupLabel(counts), "12 Fins: 2 need you · 5 working · 2 queued · 1 idle · 2 done", "the rail's tip and the phone's row")
assert.equal(rollupChip(counts), "12 Fins · 2 need you · 5 working", "the composer's chip")
const card = renderToStaticMarkup(<ShiverCard thread={APEX_THREAD} />)
assert.match(card, /data-shiver="12"/, "the header counts every Fin, not the first few")
assert.match(text(card), /^12 Fins 2 need you · 5 working · 2 queued · 1 idle · 2 done Discuss & review Stop all$/, `the header's words: ${text(card)}`)
assert.doesNotMatch(card, /and \d+ more|Waiting on \d+ agents?/, "no cutoff and none of the old line's words")
// Stop all asks about the Fins it reaches, never the Apex, which already settled.
assert.match(card, /title="Stop 9 Fins under Mobile polish; Mobile polish keeps running"/)
const phoneScene = Array.from({ length: 84 }, (_, index) => benchChild(index, CHURN[index % CHURN.length]!))
const decisions = buildRows(phoneScene, false).filter(row => row.kind === "child" && row.group === "needs")
assert.equal(decisions.length, 12)
const lastDecision = decisions.at(-1)
assert.ok(lastDecision?.kind === "child" && lastDecision.agent === phoneScene[81])
roster(phoneScene.slice(0, 2))
const compactCard = renderToStaticMarkup(<ShiverCard thread={APEX_THREAD} compact />)
assert.match(compactCard, /data-shiver="2"/)
roster(scene)
for (const view of [card, compactCard]) {
  assert.equal(view.match(/data-stop-all=/g)?.length, 1)
  assert.equal(view.match(/aria-label="Shiver conversation and decisions"/g)?.length, 1)
}
assert.ok(compactCard.indexOf("data-shiver-scroller") < compactCard.indexOf("data-stop-all"))
assert.ok(card.indexOf("data-stop-all") < card.indexOf("data-shiver-scroller"))

// What needs the person and what's live is listed; the done and idle fold into one line, which opens onto them.
const folded = buildRows(children, false)
const listed = folded.flatMap((row) => (row.kind === "child" ? [row] : []))
assert.equal(listed.length, 9, "the needs-you, working and queued Fins are listed")
assert.ok(listed.every((row) => row.group !== "done" && row.group !== "idle"), "no settled Fin among them")
const settled = folded.find((row) => row.kind === "settled")!
assert.equal(text(renderToStaticMarkup(<SettledLine row={settled} onToggle={() => undefined} />)), "Finished 3", "the settled ones are one line")
const opened = buildRows(children, true).flatMap((row) => (row.kind === "child" ? [row] : []))
assert.equal(opened.length, 12, "opened, every Fin is reachable")
const rank = (group: ChildGroup) => CHILD_GROUPS.indexOf(group)
opened.forEach((row, index) => index && assert.ok(rank(row.group) >= rank(opened[index - 1]!.group), `row ${index} (${row.group}) follows ${opened[index - 1]!.group}`))
assert.equal(opened[0]!.group, "needs", "a need stands first")
assert.equal(opened.filter((row) => row.group === "idle").length, 1, "the idle Fin stands under Idle, not Done")

// Both Idle and Done can appear on either side of the fold. Reordering live rows must leave each heading intact.
{
  const waiting = apexFin(0, { kind: "idle", waitingOn: [{ kind: "pull-request", ref: "you/mako#368", repository: "you/mako", number: 368, until: "checks" }] })
  const landing = apexFin(1, { kind: "ended", outcome: "done" })
  landing.child!.landing = { pull: "#371", phase: "queued" }
  const fins = [waiting, apexFin(2, { kind: "idle" }), landing, apexFin(3, { kind: "ended", outcome: "done" })]
  const expanded = buildRows(fins, true)
  assert.deepEqual(expanded.flatMap(row => row.kind === "heading" ? [row.group] : []), ["idle"])
  const keys = expanded.map(shiverRowKey)
  assert.equal(new Set(keys).size, keys.length, "no heading shares a React key or measurement")
  const working = apexFin(4, { kind: "working" })
  assert.deepEqual(buildRows([working, ...fins], true).slice(2).map(shiverRowKey), keys)
  assert.deepEqual(buildRows(fins, false).map(shiverRowKey), keys.slice(0, 4))
}

// A finished Fin whose pull request Mako is landing stays listed, says so in place of its line, and offers Cancel without
// a hover, on a phone too; once GitHub is merging it's too late, and Cancel is gone.
{
  const landing = (phase: "waiting" | "merging" | "queued") => scene.map((agent) => (agent.child?.name === "swipe" ? { ...agent, child: { ...agent.child, landing: { pull: "#371", phase } } } : agent))
  for (const [phase, words, cancels] of [["waiting", "Lands #371 when its checks pass", true], ["queued", "#371 is in the merge queue", true], ["merging", "Merging #371", false]] as const) {
    const fins = roster(landing(phase))
    assert.ok(buildRows(fins, false).some((row) => row.kind === "child" && row.group === "done" && row.agent.child?.name === "swipe"), `${phase}: never folded with the settled`)
    const swipe = byName(fins, "swipe")
    for (const compact of [false, true]) {
      const row = renderToStaticMarkup(<ShiverLineRow agent={swipe} onOpen={() => undefined} {...(compact ? { lands: APEX_CONVERSATION, compact } : { conversation: APEX_CONVERSATION })} />)
      assert.ok(text(row).includes(words), `${phase}: ${text(row)}`)
      assert.equal(row.includes("data-land-cancel"), cancels, `${phase}${compact ? " on a phone" : ""}: Cancel ${cancels ? "shows" : "is too late"}`)
      assert.ok(!row.includes("springs back"), "in place of its report's line")
    }
  }
  assert.ok(!renderToStaticMarkup(<ShiverLineRow agent={byName(landing("waiting"), "swipe")} onOpen={() => undefined} compact />).includes("data-land-cancel"), "a window that can't act on its Fins offers none")
  roster(scene)
}

// Forty Fins: every one counted and every one reachable, with no cutoff however many there are.
const forty = benchApexes(1, 40).snapshots[0]!.nativeAgents!.agents
assert.equal(roster(forty).length, 40)
assert.match(text(renderToStaticMarkup(<ShiverCard thread={APEX_THREAD} />)), /^40 Fins/)
assert.equal(buildRows(roster(forty), true).filter((row) => row.kind === "child").length, 40, "all forty are rows")
roster(scene)

const draw = (row: ReactElement) => renderToStaticMarkup(row)
const needs = (agent: NativeAgent, compact = false) => draw(<NeedsRow agent={agent} apex={APEX_CONVERSATION} apexTitle={APEX_TITLE} onOpen={() => undefined} compact={compact} />)
const line = (agent: NativeAgent, conversation?: string) => draw(<ShiverLineRow agent={agent} onOpen={() => undefined} conversation={conversation} />)
for (const compact of [true, false]) {
  const waiting = draw(<ShiverLineRow agent={byName(children, "haptics")} compact={compact} onOpen={() => undefined} />)
  assert.match(text(waiting), /push-wording · Needs “Plain” from you/)
}

// Needs you: the question, the harness and model, the options with the recommended one first and labelled, its time in one unit.
const wording = needs(byName(children, "push-wording"))
assert.match(text(wording), /Quiet-hours push wording Which tone for the quiet-hours notice\? Plain or friendly\? Plain Recommended Friendly/i, text(wording))
assert.doesNotMatch(text(wording), /\d+m \d+s/, "a minute is one unit: 14m, not 14m 01s")
const compactWording = text(needs(byName(children, "push-wording"), true))
assert.match(compactWording, /^Which tone for the quiet-hours notice\? Plain or friendly\? Quiet-hours push wording Plain Recommended Friendly/i)
assert.doesNotMatch(compactWording, /codex · gpt-5\.6-sol/i, "the compact card drops the harness and model line")
assert.match(text(needs(byName(children, "sheet-motion"))), /Approve: npm ci Allow once Refuse/)

// One tap opens the source Fin. Its discussion is ordinary work, never a request for permission.
{
  const fin = apexFin(0, { kind: "ended", outcome: "done" })
  const discussion = { action: "Map links to settings pages", owner: "Routing" }
  fin.child!.delivery = { actions: 1, pulls: [], discussion }
  const work = buildRows([fin], false)
  assert.equal(openWorkIndex(work), 0)
  assert.equal(work.length, 2)
  for (const compact of [false, true]) {
    const rendered = draw(<ShiverLineRow agent={fin} compact={compact} onOpen={() => undefined} />)
    assert.match(text(rendered), /Map links to settings pages .*Routing/)
    assert.doesNotMatch(rendered, /Open handoff|data-fin-answer|github.com/)
    assert.equal(rendered.match(/data-shiver-row=/g)?.length, 1)
  }
  const back = discussionBack("parent", fin.child!.thread, 14, true)
  back(personNow())
  assert.equal(takeDiscussion("other visit", work), undefined)
  const long = buildRows([...Array.from({ length: 379 }, () => apexFin(1, { kind: "working" })), fin], false)
  const place = takeDiscussion("parent", long)
  assert.equal(place?.index, 381)
  assert.equal(place?.keyboard, true)
  assert.equal(takeDiscussion("parent", work), undefined, "only once")
  back(personNow())
  moveIntent()
  assert.equal(takeDiscussion("parent", work), undefined, "a newer open wins")
  back()
  assert.equal(takeDiscussion("parent", buildRows([apexFin(1, { kind: "working" })], false)), undefined)
  assert.equal(takeDiscussion("parent", work), undefined, "a missing row cannot steal focus later")
  fin.child!.delivery.actions = 2
  assert.match(text(line(fin)), /1 more action/)
  delete fin.child!.delivery
  assert.equal(buildRows([fin], false)[0]?.kind, "settled")
}

// Runtime and delivery vary independently. The fold loses neither active work nor an unfinished handoff.
{
  const mixed = Array.from({ length: 380 }, (_, index) => {
    const group = index % 5
    const fin = apexFin(0, group === 0 ? { kind: "working" } : group === 1 ? { kind: "idle" } : { kind: "ended", outcome: group === 2 ? "stopped" : "done" })
    fin.nativeId = `delivery-${index}`
    if (group === 1) fin.child!.delivery = { actions: 1, pulls: [] }
    if (group === 2) fin.child!.delivery = { actions: 0, pulls: [
      { repository: "example/app", number: 371, stage: "queued", at: 1_700_000_000_000 }, { repository: "example/api", number: 371, stage: "draft" },
    ] }
    return fin
  })
  const rows = buildRows(mixed, false)
  assert.equal(rows.filter(row => row.kind === "child").length, 228)
  assert.equal(new Set(buildRows(mixed, true).map(shiverRowKey)).size, 383)
  assert.match(text(line(mixed[1]!)), /Open handoff/)
  for (const [handoff, words] of [["sending", "Delivery pending"], ["uncertain", "Verify delivery"], ["blocked", "Delivery blocked"], ["unresolved", "Delivery unresolved"]] as const) {
    const fin = apexFin(1, { kind: "ended", outcome: "stopped" })
    fin.child!.delivery = { handoff, actions: 1, pulls: [] }
    assert.ok(text(line(fin)).includes(words))
    assert.doesNotMatch(line(fin), /queued|data-land-cancel|Private diagnostic/)
    assert.equal(buildRows([fin], false)[0]?.kind, "heading")
    delete fin.child!.delivery
    assert.equal(buildRows([fin], false)[0]?.kind, "settled")
  }
  const queued = line(mixed[2]!)
  assert.match(queued, /href="https:\/\/github.com\/example\/app\/pull\/371"/)
  assert.match(queued, /Queued · /)
  const visibleStamp = queued.match(/>Queued · [^<]+</)?.[0]
  assert.ok(visibleStamp)
  assert.doesNotMatch(visibleStamp, /\d:\d{2} [AP]M/, "the clock and day period stay together")
  assert.doesNotMatch(queued, /In merge queue/)
  const long = buildRows([...Array.from({ length: 379 }, (_, index) => ({ ...mixed[0]!, nativeId: String(index) })), mixed[2]!], false)
  const heading = openWorkIndex(long)
  assert.equal(heading, 380)
  assert.deepEqual(workJump(heading, { startIndex: 0, endIndex: 3 }), { index: heading, label: "Open work" })
  assert.equal(workJump(heading, { startIndex: 378, endIndex: 381 })?.index, 0)
  assert.equal(workJump(heading, { startIndex: 0, endIndex: 381 }), undefined)
  assert.equal(workJump(-1, { startIndex: 0, endIndex: 3 }), undefined)
  assert.match(queued, /aria-label="More pull requests"/)
  assert.doesNotMatch(queued, /data-land-cancel/)
  assert.equal(buildRows([apexFin(0, { kind: "ended", outcome: "failed", unfinished: true })], false)[0]?.kind, "heading")
}

// The other rows: a row's time is its turn's, never the Fin's age (each was spawned days ago); a time says what it means.
for (const agent of children.filter((each) => childGroup(childStateOf(each)) !== "needs"))
  assert.doesNotMatch(text(line(agent)), /\b\d+h\b/, `no row says the Fin's age: ${text(line(agent))}`)
// Half a unit past the minute or second, so the shared clock's last tick (at most a second old) reads the same.
const chips = line({ ...byName(children, "composer-chips"), since: Date.now() - 18.5 * 60_000 })
assert.match(text(chips), /Composer chips on iPad .* 18m$/, "a working row counts its turn")
assert.match(chips, /title="On this turn for 18m"/, "and says so in a sentence")
assert.match(text(line({ ...byName(children, "hunks"), since: Date.now() - 24_500 })), /\b24s$/, "under a minute stays seconds")
assert.match(line(byName(children, "swipe")), /title="Finished (\d+[smh]) ago"[^>]*>\1 ago</, "a finished row's number is how long ago, never how long it ran")
// The Fin asking the Thread that started it says so, in those words, with a turned-back arrow; no Fin's line calls it an Apex.
const asking = line(byName(children, "token-refresh"))
assert.match(text(asking), /^Push token refresh Asks the Thread that started it: Should an expired token be dropped or retried once\?/)
assert.match(asking, /lucide-corner-up-left/)
for (const agent of children) assert.doesNotMatch(text(childGroup(childStateOf(agent)) === "needs" ? needs(agent) : line(agent)), /\bApex/, `no Fin's row says Apex: ${agent.title}`)
// The mark shows activity while the words stay still.
for (const kind of ["starting", "working"] as const) {
  const row = line(apexFin(2, kind === "starting" ? { kind, step: "launching" } : { kind, step: "Read src/web-client/still-moving.tsx" }))
  assert.match(row, new RegExp(`data-live-mark="${kind}"`))
  assert.doesNotMatch(row, /shimmer-crest/)
  if (kind === "working") assert.match(text(row), /Reading still-moving\.tsx/)
}

// `childState()` drops a successful Fin's reason, so a done row has no line for the PR glyph to read; a failure keeps it.
for (const name of ["swipe", "pull-refresh"]) assert.doesNotMatch(line(byName(children, name)), /lucide-git-pull-request/, `${name}: no done Fin's line survives childState()`)
assert.doesNotMatch(line(apexFin(9, { kind: "ended", outcome: "failed", reason: "Opened PR #42, then the check failed." })), /lucide-git-pull-request/, "prose never draws a pull request")

// A quiet Fin: still working, nothing from it for 18 minutes. Its row says so, is still, and offers what to do without hover.
const quiet = line(apexFin(5, { kind: "working", step: "Shell npm run test:outbox", quiet: { since: Date.now() - 18.5 * 60_000, step: "Shell npm run test:outbox", running: true } }), APEX_CONVERSATION)
assert.match(quiet, /data-quiet-row/)
assert.match(text(quiet), /^Offline outbox retry Quiet 18m · last step: Running npm run test:outbox, still running/)
assert.match(quiet, /data-live-mark="quiet"/, "its mark is still, not working")
const actions = (html: string) => [...html.matchAll(/data-fin-action="(\w+)"/g)].map((action) => action[1])
assert.deepEqual(actions(quiet), ["message", "first", "stop"], "Message, Do this first and Stop beside opening it")
// Shown under the pointer, inside the row's own fill (`.hover-row`), unless the row keeps them in its line (`data-always`).
const hidden = (html: string) => /class="hover-row\b/.test(html) && /data-always="true"[^>]*data-fin-actions/.test(html) === false
assert.equal(hidden(quiet), false, "shown without hover")
// Every other row can be written to or stopped too, on hover.
for (const agent of children.filter((each) => childGroup(childStateOf(each)) !== "needs")) {
  const row = line(agent, APEX_CONVERSATION)
  assert.ok(actions(row).some((action) => ["message", "resume", "retry", "continue", "stop"].includes(action!)), `${agent.title} offers an action`)
  assert.equal(hidden(row), true, `${agent.title}'s actions wait for hover`)
  if (childStateOf(agent).kind === "working") assert.ok(actions(row).includes("stop"), `${agent.title} at work offers Stop`)
}
assert.equal(line(byName(children, "composer-chips")).includes("data-fin-actions"), false, "where the window can't act on its Fins (the web's), none")

// An answer goes through the Apex's host as the person's own, under its own request; the roster then moves the Fin
// out of Needs you on every surface that reads the rollup.
const said: ({ conversation: string } & AgentsRespondInput)[] = []
const bridge = { mako: { agentsRespond: async (conversation: string, input: AgentsRespondInput) => (said.push({ conversation, ...input }), { answered: true }) } }
Object.assign(globalThis, { window: bridge })
try {
  const [tone, approval] = ["push-wording", "sheet-motion"].map((name) => personAsks(children).find((ask) => ask.fin === threadOf(name))!)
  assert.equal(await answerFin(APEX_CONVERSATION, approval!, { allow: true }), true)
  assert.equal(await answerFin(APEX_CONVERSATION, tone!, { option: 0 }), true)
  const [allowed, picked] = said
  assert.deepEqual({ ...allowed, request: undefined }, { conversation: APEX_CONVERSATION, fin: threadOf("sheet-motion"), ask: approval!.ask.id, allow: true, request: undefined })
  assert.deepEqual({ ...picked, request: undefined }, { conversation: APEX_CONVERSATION, fin: threadOf("push-wording"), ask: "report:push-wording:tone", option: 0, request: undefined })
  for (const each of [allowed!, picked!]) assert.match(each.request, /^[0-9a-f-]{36}$/, "under a request ID of its own")
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
const moved = roster(scene.map((agent) => (agent.child?.name === "sheet-motion" ? apexFin(1, { kind: "working", step: "Shell npm ci" }) : agent)))
assert.equal(rollupLabel(rollup(moved)), "12 Fins: 1 needs you · 6 working · 2 queued · 1 idle · 2 done", "the rail's pips count one need now")
assert.equal(buildRows(moved, false).flatMap((row) => (row.kind === "child" && row.agent.child?.name === "sheet-motion" ? [row.group] : []))[0], "working", "and the card lists it under Working")
roster(scene)

// What changed in the Shiver outside the Apex's turns reads as lines of its own.
assert.equal(membershipLine({ kind: "moved", fin: "Composer chips on iPad", to: "Continued on work@example.com", why: "you chose it when personal@example.com hit its 5-hour limit" }).label, "Composer chips on iPad continued on work@example.com", "a move names the Fin and where")
assert.equal(membershipLine({ kind: "stopped", fin: "Haptics audit" }).label, "Haptics audit stopped by you", "the person's stop names the Fin")

// A wake of six reports is one Shiver update: what needs the person stands, as a line saying where it's answered, and
// the rest fold into one line that says what the wake carried.
const report = (name: string, status: FinReportCard["status"], more: Partial<FinReportCard> = {}): FinReportCard => ({ report: `report:${name}:${status}`, fin: threadOf(name), name: byName(scene, name).title, harness: byName(scene, name).provider, status, line: `${name} said so.`, ...more })
const wake = [
  report("push-wording", "needs-input", { report: "report:push-wording:tone", line: "Which tone for the quiet-hours notice? Plain or friendly?", options: [{ label: "Plain" }, { label: "Friendly" }], recommended: 0, forPerson: true }),
  report("swipe", "done"),
  report("haptics", "done"),
  report("share-sheet", "done"),
  report("deep-links", "done"),
  report("pull-refresh", "done", { report: "report:pull-refresh:read", line: "Ship the cached list or the fresh read on pull?", decides: "lead", options: [{ label: "Fresh read" }, { label: "Cached" }], recommended: 0 }),
]
const update = () => {
  const html = renderToStaticMarkup(<TranscriptSourceContext value={{ liveId: APEX_CONVERSATION }}><FinReports reports={wake} /></TranscriptSourceContext>)
  const at = html.indexOf("data-turn-fold=")
  const standing = html.slice(0, html.lastIndexOf("<", at))
  return {
    open: [...standing.matchAll(/data-(?:report-line|fin-report)="/g)].length,
    words: text(standing),
    fold: text(html.slice(html.indexOf(">", at) + 1)),
    closed: /data-turn-fold="closed"/.test(html),
    options: /data-fin-report-option|data-fin-answer/.test(html),
  }
}
const readWake = wakeReader(wake)
const firstWake = readWake(scene)
assert.equal(readWake(scene.map(agent => agent.child?.name === "swipe" ? { ...agent, observedAt: 1 } : agent)), firstWake)
const shiver = update()
assert.equal(shiver.open, 1, "only what needs the person stays open")
assert.match(shiver.words, /^Quiet-hours push wording asks you Which tone .* Answer below$/, `named as theirs, and where it's answered: ${shiver.words}`)
assert.equal(shiver.options, false, "the turn's line has no answer buttons of its own: the Shiver card holds them")
assert.match(shiver.fold, /^5 Fins finished/, `the rest fold into one line: ${shiver.fold}`)
assert.equal(shiver.closed, true, "closed until it's opened")
// Answered in the card, its line says it was asked and what the answer was, with nothing left to press.
// The roster says so as the host does once the answer reaches the Fin: at work on it, with who answered and what.
const onAnswer = (agent: NativeAgent): NativeAgent => ({ ...agent, state: { kind: "working" }, child: { ...agent.child!, state: { kind: "working", step: "Read your answer", answered: { by: "person", answer: "Plain" } } } })
roster(scene.map((agent) => (agent.child?.name === "push-wording" ? onAnswer(agent) : agent)))
const readAnswer = readWake(threadChildren(acpStore.get(), APEX_THREAD))
assert.equal(readAnswer[0]?.answered, "You answered: Plain")
assert.equal(readAnswer[0]?.waits, false)
assert.equal(readAnswer[1], firstWake[1], "one answer keeps the other reports")
const answered = update()
assert.match(answered.words, /^Quiet-hours push wording asked you Which tone .* You answered: Plain$/, `one line with its answer: ${answered.words}`)
// A done Fin's decision its Apex still has to make stays open among the finished ones, its options never inert buttons.
const decided = (on: "lead" | "person"): ChildState => ({ kind: "ended", outcome: "done", decision: { question: "Ship the cached list or the fresh read on pull?", on, ask: { kind: "report", id: "report:pull-refresh:read", options: [{ label: "Fresh read" }, { label: "Cached list" }], recommended: 0 } } })
roster(scene.map((agent) => (agent.child?.name === "pull-refresh" ? apexFin(11, decided("lead")) : agent)))
const pending = readWake(threadChildren(acpStore.get(), APEX_THREAD))
assert.equal(pending.at(-1)?.open, true)
assert.equal(pending.at(-1)?.card.decides, "lead")
const lead = update()
assert.equal(lead.open, 2, "the person's ask and the Apex's open decision stay open")
assert.match(lead.words, /Pull to refresh grok · finished · asks the Thread that started it/i, lead.words)
assert.equal(lead.options, false, "an Apex's decision shows no options the person can't pick")
assert.match(lead.fold, /^4 Fins finished/, "the finished ones fold without it")
// Left past its time, the decision went to the person: the report still says the Apex decides, the roster the person.
roster(scene.map((agent) => (agent.child?.name === "pull-refresh" ? apexFin(11, decided("person")) : agent)))
const passed = readWake(threadChildren(acpStore.get(), APEX_THREAD))
assert.equal(passed.at(-1)?.card.decides, "person")
assert.equal(passed.at(-1)?.waits, true)
assert.equal(readWake(scene).at(-1)?.open, false)
const escalated = update()
assert.match(escalated.words, /Pull to refresh finished · needs you/, `an escalated decision stays open, as the person's: ${escalated.words}`)
assert.equal(escalated.words.match(/asks you|needs you/g)?.length, 2, "two read as needing the person")
assert.match(escalated.fold, /^4 Fins finished/)

// A remote roster is still readable after disconnect. An answer rendered before it
// disconnected, or before another Session took over, must make no call.
{
  acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
  const snapshot = { ...apexSnapshot(), elsewhere: "Studio", order: 1 }
  applyLiveSnapshot(snapshot)
  const ask = personAsks(threadChildren(acpStore.get(), APEX_THREAD))[0]!
  const remote = () => draw(<ShiverCard thread={APEX_THREAD} />)
  assert.match(remote(), /data-stop-all/)
  const calls = said.length
  const stopped: string[] = []
  const liveStopAgent = async (key: string) => { stopped.push(key); return true }
  Object.assign(globalThis, { window: { mako: { ...bridge.mako, liveStopAgent } } })
  try {
    markLiveOwnerDisconnected([APEX_CONVERSATION])
    assert.doesNotMatch(remote(), /data-stop-all|Discuss &amp; review/)
    assert.match(remote(), /data-shiver="12"/)
    stopFins(APEX_CONVERSATION)
    assert.equal(await answerFin(APEX_CONVERSATION, ask, { allow: true }), false)
    applyLiveSnapshot(snapshot)
    const newer = { ...snapshot, order: 2, sessionId: "next", session: { ...snapshot.session, id: "new-owner" } }
    applyLiveSnapshot(newer)
    assert.equal(await answerFin(APEX_CONVERSATION, ask, { allow: true }), false)
    stopFins(APEX_CONVERSATION)
    assert.deepEqual(stopped, [])
    assert.equal(said.length, calls)
    stopFins(newer.session.id)
    assert.equal(stopped.length, 9)
    assert.ok(stopped.every(key => key === newer.session.id))
    assert.equal(await answerFin(newer.session.id, ask, { allow: true }), true)
    assert.equal(said.at(-1)?.conversation, newer.session.id)
    unlistLive([newer.session.id])
    assert.equal(await answerFin(newer.session.id, ask, { allow: true }), false)
    assert.equal(said.length, calls + 1)
  } finally {
    Reflect.deleteProperty(globalThis, "window")
  }
}

console.log("Shiver card: every Fin counted and reachable, needs-you first, rows that say their turn and who they ask, quiet Fins, answers through the host, and one Shiver update per wake")

await import("./test-shiver-conversation.ts")
