import type { HostEvent } from "@mako/host/contracts/host-events-boot"
import type { ApexSuggestions, BetweenRow } from "@mako/host/contracts/apexes"
import { describedAs, answeredLine, checkPlanItem, parsePlan, planQuestion, planText, ruleParts, RULES_BUDGET_CHARS, type ApexEntry, type ApexRulesReading, type PersonLayers, type RuleLayer } from "@mako/host/contracts/apexes"
import type { Memory } from "@mako/host/contracts/memory"
import type { MakoBridge } from "@mako/host/contracts/renderer-bridge"
import { routedAt, type ClusterProposal, type RoutingRecord } from "@mako/host/contracts/routing"
import { APEX_CONVERSATION, APEX_CWD, APEX_THREAD, APEX_TITLE, benchApex, MOCK_ELSEWHERE_PATH, MOCK_ELSEWHERE_THREAD, MOCK_ELSEWHERE_TITLE, QUIET_APEX } from "./mock-apex-thread"
import type { ApexElsewhere } from "@mako/host/contracts/apex-belonging"

/**
 * The deliberate Apexes of the mock desk (`?mock&app=apex`): the scene's Apex made one on purpose, with a purpose, a
 * plan in the six sections, its rules and its Fins' rules, and the person's layers for its folder; `&apexes=none`
 * leaves it a Thread that leads Fins, `&apexes=<n>` adds that many bench Apexes (`benchApexes`), each made one too,
 * and `&apex=new` is one made a moment ago, its plan still empty.
 */
const SEARCH = new URLSearchParams(globalThis.location?.search)
const SCENE = SEARCH.get("app") === "apex" && SEARCH.get("apexes") !== "none"
const NEW = SEARCH.get("apex") === "new"
const BENCH = Number(SEARCH.get("apexes")) || 0
/** `&memory`: Settings › Memory's scene: more lessons, a second folder's rules, and what the Apex learned. */
const MEMORY = SEARCH.has("memory")
/** The second project folder `&memory` keeps rules and lessons for. */
const MEMORY_FOLDER = "/Users/you/api"
/** The Thread whose agent saved most of `&memory`'s lessons. */
const MEMORY_SAVER = "1ead1ead-4000-4000-8000-00000000500d"
const MEMORY_TITLES: Record<string, string> = MEMORY ? { [MEMORY_SAVER]: "Tidy the release checklist" } : {}

const PLAN = `# ${APEX_TITLE}

The phone and iPad polish pass before 0.9: the quiet-hours notice, the iPad sheet, chips and dictation.

## Now

- [ ] fin:composer-chips wrap the composer's chips on an iPad, then the phone case
- [ ] fin:dictation fall back to the keyboard's dictation without an error
- [ ] fin:outbox retry the outbox once the page is back online
- [x] fin:swipe swipe to archive springs back below its threshold

## Waiting on you

- [ ] Merge word for you/mako#371 once the phone case is green
- [ ] Which TestFlight group gets the 0.9 build? [Internal | Beta testers]

## Blocked

- [ ] fin:sheet-motion waits on npm ci's approval

## Decided

- [x] Pull to refresh reads the account list again, never a cache
- [x] One Fin per surface, never two on the composer

## Files

- docs/phone-polish.md, the before and after shots
- reports/sheet-motion.md

## Revisit

- The haptics audit once the share sheet copy lands
`

const NEW_PLAN = `# ${APEX_TITLE}

## Now

## Waiting on you

## Blocked

## Decided

## Files

## Revisit
`

/** Routing's mock: records a scene adds (`window.apexScene.routed`), and with `&routing` a cluster of unowned work. */
const ROUTING = SEARCH.has("routing")
/** `&suggest`: the Inbox's suggestions about Apexes, one Thread that keeps starting Fins and one Apex working in two projects. */
const SUGGEST = SEARCH.has("suggest")
/** `&proposed`: the Apex proposed a new description, waiting for the person (`ApexProfile.proposed`). */
const PROPOSED = SEARCH.has("proposed")
/** `&health`: the Apexes hold, owe and queue some work, as their rail rows count it. */
const HEALTH = SEARCH.has("health")

/** Between Apexes rows a scene adds (`window.apexScene.between`), above the Overview's three, and the person's send-backs. */
let mockBetween: BetweenRow[] = []
const sentBackCalls: Array<{ conversation: string; request: string }> = []
export function addMockBetween(rows: BetweenRow[]): void {
  mockBetween = [...rows, ...mockBetween.filter((row) => !rows.some((each) => each.key === row.key))]
}
export function mockSentBack(): ReadonlyArray<{ conversation: string; request: string }> {
  return sentBackCalls
}
/** Move into Apex and Remove from Apex as this window asked its host, for a click-through to read. */
const gatherCalls: Array<{ apex: string; threads: string[]; confirm: boolean }> = []
const releaseCalls: string[] = []
export function mockGathers(): ReadonlyArray<{ apex: string; threads: string[]; confirm: boolean }> {
  return gatherCalls
}
export function mockReleases(): readonly string[] {
  return releaseCalls
}

/** The second Apex a routing scene has, which a routed task's line offers. */
export const MOCK_BACKEND_THREAD = "1ead1ead-3000-4000-8000-00000000b4ck"
export const mockRoutingRecords: RoutingRecord[] = []

export function mockApexes(emit: (event: HostEvent) => void): Pick<MakoBridge, "routingOf" | "routingSent" | "routingMove" | "routingClusters" | "routingMute" | "apexSuggestions" | "quietApexSuggestion" | "routingClusterDraft" | "apexes" | "routeToApex" | "draftApexDescription" | "createApex" | "promoteApex" | "updateApex" | "useApexProposal" | "dismissApexProposal" | "demoteApex" | "gatherIntoApex" | "releaseFromApex" | "apexSeen" | "apexPlan" | "apexBetween" | "apexSendBack" | "saveApexPlan" | "checkApexPlan" | "answerApexPlan" | "apexRules" | "saveRuleLayer" | "ruleLayers" | "forgetMemory" | "remembered" | "putMemory"> {
  const now = Date.now()
  let apexes: ApexEntry[] = SCENE
    ? [{
        thread: APEX_THREAD,
        name: APEX_TITLE,
        ...describedAs(NEW ? undefined : "Phone and iPad polish before 0.9: notices, sheets, chips, dictation.\nCovers: the web client's phone and iPad forms, sheets, chips and dictation.\nNot: the desk (Desk), the host (Host)."),
        createdAt: now - 3 * 86_400_000,
        from: "new",
        by: "person",
        seenAt: now - 40 * 60_000,
        handle: "mako-7f3k",
        conversation: APEX_CONVERSATION,
        folder: APEX_CWD,
        harness: "claude",
        ...(HEALTH && { health: { waiting: 1, owes: 1, queued: 2 } }),
        ...(PROPOSED && { proposed: { text: "Phone and iPad polish before 0.9: notices, sheets, chips, dictation and widgets.\nCovers: the web client's phone and iPad forms, sheets, chips, dictation and the home-screen widgets.\nNot: the desk (Desk), the host (Host).", why: "You've sent me the widget work twice and I did it.", at: now - 20 * 60_000 } }),
      }, ...(ROUTING ? [{
        thread: MOCK_BACKEND_THREAD,
        name: "Backend",
        ...describedAs("The API, its database and the billing webhooks' server side.\nCovers: api/, migrations, the orders and refunds endpoints.\nNot: the apps (Mobile polish)."),
        createdAt: now - 9 * 86_400_000,
        from: "new" as const,
        by: "person" as const,
        handle: "mako-b4ck",
        conversation: "1ead1ead-2000-4000-8000-0000000b4ck",
        folder: APEX_CWD,
        harness: "codex",
      }] : []), ...Array.from({ length: BENCH }, (_, index): ApexEntry => {
        const bench = benchApex(index)
        return { thread: bench.thread, name: bench.title, handle: `bench-${index + 1}`, createdAt: now - (index + 4) * 86_400_000, from: "new", by: "person", conversation: bench.conversation, folder: bench.cwd, harness: "claude" }
      })]
    : []
  const plans = new Map<string, string>(SCENE ? [[APEX_THREAD, NEW ? NEW_PLAN : PLAN]] : [])
  const own = new Map<string, { apex?: string; "apex-fins"?: string }>(SCENE && !NEW ? [[APEX_THREAD, {
    apex: "Report pull requests and blockers, nothing else. Never merge without my word. Run the phone and iPad cases before you call anything done.",
    "apex-fins": "Open pull requests as drafts. End with: what changed, the PR, what you need from Mobile polish, and the shots.",
    ...(MEMORY && { apex: "Report pull requests and blockers, nothing else. Never merge without my word. Run the phone and iPad cases before you call anything done.\n\n## Learned\n- 2026-11-24: The iPad sheet case needs the landscape run too; portrait alone missed the clipped footer.\n- 2026-11-29: Ask before bumping the web client's dependencies; a bump broke the phone build once." }),
  }]] : [])
  /** `&memory`'s second folder: the person's rules there, kept apart from the Apex's folder. */
  const elsewhere: { you?: string; shared?: string } = MEMORY ? { shared: "Migrations go in their own pull request. Run npm run test:db before pushing." } : {}
  let layers: PersonLayers = {
    you: "Sentence case everywhere. No emoji in copy.",
    youFolder: "",
    folder: "npm run lint before every push. UI runs go under the browser lock.",
    memories: SCENE ? [
      { id: "m1", scope: "folder", folder: APEX_CWD, topic: "phone cases", lesson: "Run npm run test:phone before a PR that touches the web client.", savedAt: now - 2 * 86_400_000, confirmedAt: now - 3_600_000 },
      { id: "m2", scope: "you", topic: "reports", lesson: "Lead with the decision, then the options.", savedAt: now - 5 * 86_400_000, confirmedAt: now - 86_400_000 },
      ...(MEMORY ? [
        { id: "m3", scope: "you", topic: "commit messages", lesson: "Write the why in the body; keep the subject under 60 characters.", savedAt: now - 9 * 86_400_000, confirmedAt: now - 9 * 86_400_000, by: MEMORY_SAVER, quote: "say why in the body, the subject is just what changed", saidBy: "person" },
        { id: "m6", scope: "you", topic: "pull request titles", lesson: "Name the outcome, not the files.", savedAt: now - 12 * 86_400_000, confirmedAt: now - 12 * 86_400_000, by: MEMORY_SAVER, saidBy: "agent", supersededBy: "m7" },
        { id: "m7", scope: "you", topic: "pull requests", lesson: "One change per pull request; its title names the outcome.", savedAt: now - 4 * 86_400_000, confirmedAt: now - 4 * 86_400_000, by: MEMORY_SAVER, kind: "decision", saidBy: "agent" },
        { id: "m4", scope: "you-folder", folder: APEX_CWD, topic: "screenshots", lesson: "Take them from a scratch profile with fixture data, light and dark.", savedAt: now - 3 * 86_400_000, confirmedAt: now - 5 * 3_600_000, by: MEMORY_SAVER },
        { id: "m5", scope: "folder", folder: MEMORY_FOLDER, topic: "test database", lesson: "Start it with npm run db:up; the tests don't start it themselves.", savedAt: now - 6 * 86_400_000, confirmedAt: now - 2 * 86_400_000, by: MEMORY_SAVER },
      ] satisfies Memory[] : []),
    ] satisfies Memory[] : [],
  }
  const tell = () => emit({ type: "apexes", apexes })
  const reading = (thread: string, as: "apex" | "fin"): ApexRulesReading => {
    const apex = apexes.find((each) => each.thread === thread)
    const kept = own.get(thread) ?? {}
    const parts = ruleParts({
      ...(layers.you && { you: layers.you }),
      ...(layers.youFolder && { youFolder: layers.youFolder }),
      ...(layers.folder && { folder: layers.folder }),
      folderName: "mako",
      memories: layers.memories,
      apex: { name: apex?.name ?? APEX_TITLE, ...(kept.apex && { rules: kept.apex }), ...(kept["apex-fins"] && { finRules: kept["apex-fins"] }) },
      as,
    })
    return { as, parts, budget: RULES_BUDGET_CHARS, texts: { you: layers.you, "you-folder": layers.youFolder, folder: layers.folder, apex: kept.apex ?? "", "apex-fins": kept["apex-fins"] ?? "" }, folder: APEX_CWD, folderName: "mako", memories: layers.memories }
  }
  let clusters: ClusterProposal[] = ROUTING ? [{
    key: "billing alerts",
    cluster: "billing alerts",
    count: 4,
    since: now - 5 * 86_400_000,
    titles: ["Stripe hooks: invoice.payment_failed for acct 3", "Stripe hooks: charge.dispute.created", "Stripe hooks: invoice.payment_failed for acct 9", "Stripe hooks: customer.subscription.deleted"],
    folder: APEX_CWD,
  }] : []
  let suggestions: ApexSuggestions = SUGGEST ? {
    leads: [{ key: `lead:${MOCK_ELSEWHERE_THREAD}`, thread: MOCK_ELSEWHERE_THREAD, conversation: MOCK_ELSEWHERE_THREAD, title: "Release prep", days: 4, fins: ["Changelog for 4.2", "Store screenshots", "Version bump"] }],
    splits: [{ key: `split:${APEX_THREAD}:/Users/you/web`, apex: APEX_THREAD, name: APEX_TITLE, areas: [{ folder: APEX_CWD, name: "mako", fins: 7 }, { folder: "/Users/you/web", name: "web", fins: 4 }] }],
  } : { leads: [], splits: [] }
  return {
    routingOf: async (conversation) => mockRoutingRecords.filter((record) => routedAt(record, conversation)),
    routingSent: async (send) => {
      const record: RoutingRecord = { key: `compose:${send.request ?? crypto.randomUUID()}`, at: Date.now(), source: "composer", sourceKey: `composer:${send.folder ?? ""}`, title: send.text.slice(0, 200), level: send.level, why: send.why, owners: [{ to: send.to ?? "thread", at: Date.now(), by: "router" }], ...(send.conversation && { conversation: send.conversation }), ...(send.request && { request: send.request }), ...(send.folder && { folder: send.folder }) }
      mockRoutingRecords.push(record)
      return record
    },
    routingMove: async (key, move) => {
      const at = mockRoutingRecords.findIndex((record) => record.key === key)
      const record = mockRoutingRecords[at]
      if (!record) return { refused: "Mako has no record of that task here." }
      const target = apexes.find((apex) => apex.thread === move.to)
      const next: RoutingRecord = { ...record, ...(record.conversation && { was: [...(record.was ?? []), { conversation: record.conversation, ...(record.request && { request: record.request }) }] }), owners: [...record.owners, { to: move.to, ...(target && { name: target.name }), at: Date.now(), by: "person" }], ...(target?.conversation && { conversation: target.conversation }), ...(move.to === "thread" && { conversation: crypto.randomUUID() }) }
      mockRoutingRecords[at] = next
      return { record: next }
    },
    routingClusters: async () => clusters,
    apexSuggestions: async () => suggestions,
    quietApexSuggestion: async (key) => {
      suggestions = { leads: suggestions.leads.filter((each) => each.key !== key), splits: suggestions.splits.filter((each) => each.key !== key) }
    },
    routingMute: async (key) => {
      clusters = clusters.filter((cluster) => cluster.key !== key)
    },
    routingClusterDraft: async () => "Billing alerts: failed payments, disputes and cancelled subscriptions from Stripe.\nCovers: the Stripe webhooks, dunning emails, the billing dashboard.\nNot: pricing pages (Web).",
    apexes: async () => apexes,
    draftApexDescription: async () => "Release trains and the changelog.\nCovers: release branches, CHANGELOG.md, store submissions.",
    // The router, as the mock scene answers it: TestFlight or crash work is the polish Apex's clearly, a sheet likely.
    routeToApex: async ({ text }) => {
      const words = text.toLowerCase()
      const apex = apexes.find((each) => each.description)
      if (!apex) return { level: "none", why: "no Apex says what it handles" }
      if (/testflight|crash/.test(words)) return { level: "clear", to: apex.thread, why: "TestFlight crash fixes are its area" }
      if (/sheet|chip/.test(words)) return { level: "likely", to: apex.thread, why: "phone sheets and chips" }
      return { level: "none", why: "nothing fits" }
    },
    createApex: async (input) => {
      const thread = crypto.randomUUID()
      const conversation = crypto.randomUUID()
      apexes = [...apexes, { thread, name: input.name, ...describedAs(input.description ?? input.purpose), createdAt: Date.now(), from: "new", by: "person", handle: `mako-${thread.slice(0, 4)}`, conversation, folder: input.cwd, harness: input.harness }]
      plans.set(thread, NEW_PLAN.replace(APEX_TITLE, input.name))
      tell()
      return { thread, conversation, name: input.name }
    },
    promoteApex: async (conversation, change) => {
      const thread = conversation === APEX_CONVERSATION ? APEX_THREAD : crypto.randomUUID()
      const entry: ApexEntry = { thread, name: change.name ?? "Apex", ...describedAs(change.description ?? change.purpose ?? undefined), createdAt: Date.now(), from: "thread", by: "person", handle: `mako-${thread.slice(0, 4)}`, conversation, folder: APEX_CWD }
      apexes = [...apexes.filter((apex) => apex.thread !== thread), entry]
      tell()
      return { apex: entry }
    },
    updateApex: async (thread, change) => {
      const before = apexes.find((apex) => apex.thread === thread)
      if (!before) return { refused: "not-apex", why: "That Thread isn't a deliberate Apex." }
      const next: ApexEntry = { ...before, ...(change.name && { name: change.name }) }
      if (change.description === null || change.purpose === null) {
        delete next.purpose
        delete next.description
      } else if (change.description !== undefined || change.purpose !== undefined) Object.assign(next, describedAs(change.description ?? change.purpose ?? undefined))
      apexes = apexes.map((apex) => (apex.thread === thread ? next : apex))
      tell()
      return { apex: next }
    },
    useApexProposal: async (thread) => {
      const before = apexes.find((apex) => apex.thread === thread)
      if (!before?.proposed) return { refused: "invalid", why: "Nothing is proposed for this Apex." }
      const { proposed, ...rest } = before
      const next: ApexEntry = { ...rest, ...describedAs(proposed.text) }
      apexes = apexes.map((apex) => (apex.thread === thread ? next : apex))
      tell()
      return { apex: next }
    },
    dismissApexProposal: async (thread) => {
      const before = apexes.find((apex) => apex.thread === thread)
      if (!before) return { refused: "not-apex", why: "That Thread isn't a deliberate Apex." }
      const next: ApexEntry = { ...before }
      delete next.proposed
      apexes = apexes.map((apex) => (apex.thread === thread ? next : apex))
      tell()
      return { apex: next }
    },
    demoteApex: async (thread) => {
      apexes = apexes.filter((apex) => apex.thread !== thread)
      tell()
      return { released: [] }
    },
    gatherIntoApex: async (apex, threads, confirm) => {
      gatherCalls.push({ apex, threads: [...threads], confirm: confirm === true })
      return {
        moved: confirm ? threads.map((thread) => ({ thread, title: "Moved Thread", name: "moved" })) : [],
        stayed: confirm ? [] : threads.map((thread) => ({ thread, title: "Refresh icons", refused: "access-wider" as const, why: `“Refresh icons” runs on Full access, more than ${APEX_TITLE}'s Auto. Moving it in lowers it to Auto.`, confirmable: true as const })),
      }
    },
    releaseFromApex: async (thread) => {
      releaseCalls.push(thread)
      return { released: { thread, title: "Released Fin", apex: APEX_THREAD, name: "released" } }
    },
    apexSeen: async (thread) => {
      apexes = apexes.map((apex) => (apex.thread === thread ? { ...apex, seenAt: Date.now() } : apex))
      tell()
    },
    apexBetween: async (thread) => {
      const now = Date.now()
      return thread !== apexes[0]?.thread ? [] : [
        ...mockBetween,
        { key: "m1", at: now - 25 * 60_000, way: "out" as const, peer: "Backend", kind: "handoff" as const, text: "/v2/orders returns 100× prices since #412", task: "github:acme/app#431", state: "held" as const },
        { key: "m2", at: now - 2 * 3_600_000, way: "in" as const, peer: "Web", kind: "ask" as const, text: "Which token for the widget's accent?", state: "answered" as const, answeredAt: now - 100 * 60_000 },
        // Yesterday at noon, so it reads "Yest." at any hour: 26 hours back read as two days ago before 2 am, and
        // test:surfaces-ui failed on a runner just past midnight UTC.
        { key: "m3", at: new Date(now).setHours(0, 0, 0, 0) - 12 * 3_600_000, way: "in" as const, peer: "Backend", kind: "fyi" as const, text: "Merged /v2/orders", state: "delivered" as const },
      ]
    },
    // The person sends a handoff back: its row says when, as the host's `markApexSentBack` would.
    apexSendBack: async (conversation, request) => {
      const row = mockBetween.find((each) => each.key === request && each.way === "in" && each.kind === "handoff")
      if (!row) return { refused: "conflict", why: "That isn't a task another Apex handed this one." }
      sentBackCalls.push({ conversation, request })
      if (row.sentBack !== undefined) return { to: row.peer, at: row.sentBack, deduped: true }
      const at = Date.now()
      mockBetween = mockBetween.map((each) => (each === row ? { ...each, sentBack: at } : each))
      return { to: row.peer, at }
    },
    apexPlan: async (thread) => {
      const text = plans.get(thread) ?? ""
      return { text, chars: text.length }
    },
    saveApexPlan: async (thread, text) => {
      plans.set(thread, text)
      emit({ type: "apex-plan", thread, plan: text })
      return { text, chars: text.length }
    },
    answerApexPlan: async (thread, section, item, answer) => {
      const plan = parsePlan(plans.get(thread) ?? "")
      const line = plan.sections.find((each) => each.name === section)?.items[item]
      const asked = line ? planQuestion(line.text) : undefined
      if (!line || !asked) return { refused: "invalid", why: "That question was answered or changed meanwhile." }
      line.done = true
      line.text = answeredLine(asked.question, answer)
      const next = planText(plan)
      plans.set(thread, next)
      emit({ type: "apex-plan", thread, plan: next })
      return { text: next, chars: next.length }
    },
    checkApexPlan: async (thread, section, item, done) => {
      const next = checkPlanItem(plans.get(thread) ?? "", section, item, done)
      if (next === undefined) return { refused: "invalid", why: `${section} has no item ${item}.` }
      plans.set(thread, next)
      emit({ type: "apex-plan", thread, plan: next })
      return { text: next, chars: next.length }
    },
    apexRules: async (thread, as) => reading(thread, as),
    saveRuleLayer: async (layer: RuleLayer, text, at) => {
      if ((layer === "apex" || layer === "apex-fins") && at.thread) own.set(at.thread, { ...own.get(at.thread), [layer]: text })
      else if (at.folder === MEMORY_FOLDER && layer === "you-folder") elsewhere.you = text
      else if (at.folder === MEMORY_FOLDER && layer === "folder") elsewhere.shared = text
      else if (layer === "you") layers = { ...layers, you: text }
      else if (layer === "you-folder") layers = { ...layers, youFolder: text }
      else if (layer === "folder") layers = { ...layers, folder: text }
      emit({ type: "apex-rules", ...(at.thread && { thread: at.thread }) })
      return { chars: text.length }
    },
    ruleLayers: async () => layers,
    remembered: async () => ({
      layers: [
        ...(layers.you ? [{ layer: "you" as const, text: layers.you, at: now - 12 * 86_400_000 }] : []),
        ...(layers.youFolder ? [{ layer: "you-folder" as const, folder: APEX_CWD, text: layers.youFolder }] : []),
        ...(layers.folder ? [{ layer: "folder" as const, folder: APEX_CWD, text: layers.folder, at: now - 4 * 86_400_000 }] : []),
        ...(elsewhere.you ? [{ layer: "you-folder" as const, folder: MEMORY_FOLDER, text: elsewhere.you }] : []),
        ...(elsewhere.shared ? [{ layer: "folder" as const, folder: MEMORY_FOLDER, text: elsewhere.shared, at: now - 20 * 86_400_000 }] : []),
      ],
      memories: layers.memories,
      notes: apexes.flatMap((apex) => {
        const kept = own.get(apex.thread)
        if (!kept?.apex && !kept?.["apex-fins"]) return []
        return [{ thread: apex.thread, name: apex.name, deliberate: true, ...(apex.folder && { folder: apex.folder }), ...(kept.apex && { rules: kept.apex, rulesAt: now - 26 * 3_600_000 }), ...(kept["apex-fins"] && { finRules: kept["apex-fins"], finRulesAt: now - 3 * 86_400_000 }) }]
      }),
      titles: MEMORY_TITLES,
    }),
    putMemory: async (memory) => {
      layers = { ...layers, memories: [...layers.memories.filter((each) => each.id !== memory.id), memory] }
      emit({ type: "apex-rules" })
      return true
    },
    forgetMemory: async (id) => {
      layers = { ...layers, memories: layers.memories.filter((memory) => memory.id !== id) }
      emit({ type: "apex-rules" })
      return true
    },
  }
}

/**
 * Where `&apex=quiet`'s terminal session belongs, as its host's router judged it: under the Apex, until the person files
 * it there or says it isn't. Each call answers as the host does, from what was done since.
 */
export function mockBelonging(): Pick<MakoBridge, "apexBelongs" | "apexElsewhere" | "fileUnderApex" | "unfileFromApex" | "dismissApexBelongs"> {
  let filed = false
  let dismissed = false
  const open = () => QUIET_APEX && !filed && !dismissed
  const row = (): ApexElsewhere => ({ thread: MOCK_ELSEWHERE_THREAD, title: MOCK_ELSEWHERE_TITLE, harness: "claude", workedAt: Date.now() - 2 * 60 * 60_000, capture: MOCK_ELSEWHERE_PATH })
  return {
    apexBelongs: async (thread) => (open() && thread === MOCK_ELSEWHERE_THREAD ? { apex: APEX_THREAD, name: APEX_TITLE, why: "Phone sheets and chips are Mobile polish's" } : null),
    apexElsewhere: async (apex) => (open() && apex === APEX_THREAD ? [row()] : []),
    fileUnderApex: async (thread, apex) => {
      if (thread !== MOCK_ELSEWHERE_THREAD || apex !== APEX_THREAD) return { refused: "not-own", why: "That Thread isn't on this device." }
      filed = true
      return { filed: true, apex, name: APEX_TITLE, thread, fin: "sheets-follow-up" }
    },
    unfileFromApex: async (thread) => {
      if (!filed) return { refused: "not-filed", why: "Only a Thread you filed under another goes back." }
      filed = false
      return { unfiled: true, thread }
    },
    dismissApexBelongs: async () => {
      dismissed = true
    },
  }
}
