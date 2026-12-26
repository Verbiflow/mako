import assert from "node:assert/strict"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TREE_BUDGET, type AgentsDirectInput } from "@mako/host/contracts/agents"
import { agentWords, BRIEF_CLOSE, briefIntro, fromAgent, PASSED_ON_NOTE, passedOn, YOUR_LEAD } from "@mako/host/contracts/children"
import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { StopApexCard } from "@/components/composer/stop-apex-card"
import { FinsReadout } from "@/components/settings/diagnostics-section"
import { OpenFinTab } from "@/components/stage/child-tabs"
import { ChildBreadcrumb, ChildComposerNote } from "@/components/stage/child-view"
import { AgentWordsCard } from "@/components/transcript/agent-words"
import { RoutedLine } from "@/components/transcript/routed-line"
import { TranscriptSourceContext } from "@/components/transcript/source-context"
import { APEX_CONVERSATION, APEX_THREAD, APEX_TITLE, apexFins, apexSummaries } from "@/dev/mock-apex-thread"
import { acp } from "@/state/acp"
import { acpStore, threadChildren } from "@/state/acp-state"
import { address, addresseeOf, addresseeStore, apexViewStore, finMentionHint, finPick, pickedFin, sendDirect, stopCounts } from "@/state/apex-fins"
import { applyLiveBatch, listLive } from "@/state/live-recovery"
import { personNow } from "@/state/screen-origin"

/**
 * An Apex's front door and its Fins' names, drawn without a window from the mock desk's Apex scene ("Mobile polish"
 * and its twelve Fins): where the Apex passed the person's message stands as one line naming the Fin, with Reply and
 * a way to send it elsewhere; Reply or `@` addresses the next message to a Fin, which goes straight to it through the
 * host with no turn of the Apex's; a Fin opened in place says whose it is in its breadcrumb, its brief and the
 * message passed on to it in cards of their own; Stop in the Apex's composer asks about the Apex alone or every Fin a
 * stop reaches; Diagnostics counts where the person's messages and the Fins' asks went. Was `test-orch-ui.mjs` in a
 * window; the rail's hung Fins and the views a Fin opens and closes are `test-apex-row-fins.ts` and
 * `test-fin-roster-view.ts`.
 */

// A harness's mark reads as its initials until the host describes it; it isn't words on the row.
const text = (html: string) => html.replace(/<span[^>]*aria-hidden="true">[a-z]{1,3}<\/span>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim()
const inTranscript = (liveId: string, node: ReactNode) => renderToStaticMarkup(<TranscriptSourceContext value={{ liveId }}>{node}</TranscriptSourceContext>)
const inApex = (node: ReactNode) => inTranscript(APEX_CONVERSATION, node)

acpStore.set({ activeKey: null, conversations: {}, threadSessions: {} })
listLive(apexSummaries())
applyLiveBatch({ id: APEX_CONVERSATION, revision: 2, updates: [], nativeAgents: { agents: apexFins(), limited: false } })
acp.activate(personNow(), APEX_CONVERSATION, false)
const fins = threadChildren(acpStore.get(), APEX_THREAD)
assert.equal(fins.length, 12)
const fin = (name: string): NativeAgent => fins.find((agent) => agent.child?.name === name)!

// Where the Apex passed the person's message: one line, the Fin by name and when it gets it, Reply, and Send elsewhere.
const passed = inApex(<RoutedLine routed={{ to: "Sheet motion on iPad", forward: true }} landed={{ child: fin("sheet-motion").child!.thread, request: "1ead1ead-8100-4000-8000-000000000002", delivery: "steer" }} />)
assert.match(text(passed), /^Passed your message to Sheet motion on iPad at its next step Reply Send elsewhere$/, text(passed))
assert.match(passed, /data-routed-elsewhere/, "the person can send it to another Fin")
assert.match(text(inApex(<RoutedLine routed={{ to: "Sheet motion on iPad", forward: false }} />)), /^Sent a message to Sheet motion on iPad Reply$/, "one the Apex sent of its own has no elsewhere")

// Reply and `@` address the next message to a Fin: the note over the composer names it, × takes it back to the Apex.
const dictation = addresseeOf(fin("dictation"))!
assert.deepEqual(dictation, { fin: fin("dictation").child!.thread, name: "dictation", title: "Dictation fallback", provider: "codex" })
assert.equal(renderToStaticMarkup(<ChildComposerNote />), "", "no hint line over the composer until a Fin is addressed")
address(APEX_CONVERSATION, dictation)
const note = renderToStaticMarkup(<ChildComposerNote />)
assert.match(note, /data-child-note="direct" data-addressee="dictation"/)
assert.match(text(note), /^Note to Dictation fallback$/)
assert.match(note, /aria-label="Write to Mobile polish instead"/)
// `@` offers each Fin with its name and that a pick writes to it; the pick addresses the message, never a mention in it.
assert.equal(finMentionHint(addresseeOf(fin("token-refresh"))!), "Fin · token-refresh · straight to it")
assert.equal(finMentionHint({ name: "docs", title: "docs" }), "Fin · straight to it", "a Fin named as its title isn't named twice")
assert.equal(pickedFin(finPick(fin("token-refresh").child!.thread)), fin("token-refresh").child!.thread)
assert.equal(pickedFin("src/app.ts"), undefined, "a file picked is a mention")

// Sent, it goes to the Fin through the host by its Thread under the message's own ID, with no turn of the Apex's, and
// the next message goes to the Apex again.
const calls: { call: string; conversation: string; input?: AgentsDirectInput }[] = []
const bridge = {
  mako: {
    agentsDirect: async (conversation: string, input: AgentsDirectInput) => (calls.push({ call: "agentsDirect", conversation, input }), { child: input.to, name: "dictation", request: input.request, delivery: "turn" }),
    livePrompt: async (conversation: string) => void calls.push({ call: "livePrompt", conversation }),
  },
}
Object.assign(globalThis, { window: bridge })
try {
  const request = crypto.randomUUID()
  assert.ok(await sendDirect(APEX_CONVERSATION, dictation, request, "Retry once, then drop it.", []))
  assert.deepEqual(calls, [{ call: "agentsDirect", conversation: APEX_CONVERSATION, input: { to: dictation.fin, request, text: "Retry once, then drop it." } }], "straight to the Fin, and nothing asked of the Apex")
} finally {
  Reflect.deleteProperty(globalThis, "window")
}
assert.equal(addresseeStore.get().to[APEX_CONVERSATION], undefined, "the next message goes to the Apex")

// Stop in the Apex's composer asks first: the Apex alone, or it and every Fin a stop reaches.
assert.deepEqual(stopCounts(fins), { working: 5, reached: 9 })
const stop = renderToStaticMarkup(<StopApexCard thread={APEX_THREAD} onApex={() => undefined} onAll={() => undefined} onClose={() => undefined} />)
assert.match(text(stop), /^12 Fins · 2 need you · 5 working · 2 queued · 1 idle · 2 done Stop the Thread only Stop all$/, text(stop))
assert.match(stop, /title="Stop the Thread and 9 Fins"/)

// No Fin has a tab in the Apex's strip, however many it has, until one is opened in place: then that one, selected, with
// a breadcrumb that says whose it is and Stop while it works; closed, the tab and the crumb go.
const sheet = fin("sheet-motion")
assert.equal(renderToStaticMarkup(<OpenFinTab thread={APEX_THREAD} />), "", "twelve Fins add nothing to the strip")
acp.activate(personNow(), sheet.child!.conversation!, false)
apexViewStore.set({ open: { apex: APEX_THREAD, apexTitle: APEX_TITLE, child: sheet.child!.thread, shown: true } })
const crumb = renderToStaticMarkup(<ChildBreadcrumb />)
assert.match(text(crumb), /^Mobile polish \/ Sheet motion on iPad .* Stop$/, text(crumb))
assert.match(crumb, /title="Back to Mobile polish"/)
const tab = renderToStaticMarkup(<OpenFinTab thread={APEX_THREAD} />)
assert.equal([...tab.matchAll(/data-child-tab=/g)].length, 1, "the Fin opened has the one tab")
assert.match(tab, new RegExp(`aria-selected="true"[^>]*data-child-tab="${sheet.child!.thread}"|data-child-tab="${sheet.child!.thread}"[^>]*aria-selected="true"`))
apexViewStore.set({ open: null })
assert.equal(renderToStaticMarkup(<OpenFinTab thread={APEX_THREAD} />), "", "going back gives the Fin's tab up")
assert.equal(renderToStaticMarkup(<ChildBreadcrumb />), "", "none once the Fin isn't open in place")
acp.activate(personNow(), APEX_CONVERSATION, false)

// In the Fin's own transcript: its brief from the Apex first, without the lines that are the Fin's alone, and the message the Apex passed on as the
// person's own, with what the Apex added under it.
const briefText = [fromAgent(YOUR_LEAD), briefIntro("sheet-motion"), "", "Make the sheet's open and close motion match the iPad's split view.", "", BRIEF_CLOSE].join("\n")
const brief = inTranscript(sheet.child!.conversation!, <AgentWordsCard words={agentWords(briefText)!} raw={briefText} />)
assert.match(brief, /data-agent-words="Brief"/)
assert.match(text(brief), /^From Mobile polish · Brief Make the sheet's open and close motion match the iPad's split view\.$/, text(brief))
assert.doesNotMatch(text(brief), /agents_report|You're (fin|child):/, "the brief's lines for the Fin alone stay out of the card")
const keptBrief = briefText.replace("call agents_report.", "call agents_report (from a shell, `mako agents report`).")
assert.notEqual(keptBrief, briefText)
assert.equal(agentWords(keptBrief)!.body, agentWords(briefText)!.body, "nor do an older brief's")
const passedText = `${passedOn(YOUR_LEAD)}\nThe sheet still jumps when the keyboard opens in split view.\n\n${PASSED_ON_NOTE}\nIt shows on the 11-inch iPad in landscape, after your last change.`
const passedCard = inTranscript(sheet.child!.conversation!, <AgentWordsCard words={agentWords(passedText)!} raw={passedText} />)
assert.match(passedCard, /data-agent-words="Passed on"/)
assert.match(text(passedCard), /^Your message, passed on by Mobile polish The sheet still jumps when the keyboard opens in split view\. Mobile polish added It shows on the 11-inch iPad/, text(passedCard))

// Diagnostics counts the Fins and where the person's messages and the Fins' asks went.
const diagnostics = text(renderToStaticMarkup(<FinsReadout agents={{ fins: 7, running: 4, followed: 1, queued: 1, notices: 2, budget: TREE_BUDGET, trees: [{ apex: "a", running: 3, started: 5 }], routes: { forwarded: 9, sent: 2, redirected: 1, direct: 4 }, answers: { apex: 3, passed: 1, refused: 1, person: 2 } }} />))
assert.match(diagnostics, /^Fins 7 Fins · 4 running \(1 in a process Mako didn't start\) · 1 queued · 2 reports not yet delivered/)
assert.match(diagnostics, /the person wrote 4 messages straight to a Fin/)
assert.match(diagnostics, /Threads answered 3 asks of their Fins and left 1 ask to the person · 1 approval was refused to a Thread below full access/)

console.log("Orchestration surfaces: the routing line, Reply and @ writing straight to a Fin, Stop's question, a Fin's crumb, brief and passed-on card, and Diagnostics' counts")
