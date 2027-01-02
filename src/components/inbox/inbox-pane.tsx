import { inTidyInbox } from "@/lib/tidy-selection"
import { personNow } from "@/state/screen-origin"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { threadName } from "@mako/host/contracts/thread-names"
import { byCause, type InboxRow } from "@/components/inbox/inbox-causes"
import { AskRow, AutomationFailRow, ClusterRow, DescriptionProposalRow, PlanRow, ReadRow } from "@/components/inbox/inbox-rows"
import type { AutomationRunReport } from "@mako/host/contracts/automations"
import { FindingsReview } from "./automation-review"
import { TidyDesk } from "./tidy-desk"
import { useLocalTidyStorage } from "@/state/tidy-storage"
import { useTidyProposals } from "@/state/tidy"
import { ListPage, ListRow, ListSection } from "@/components/ui/list"
import { useListBulk } from "@/components/ui/use-list-bulk"
import { markInboxRead } from "@/state/thread-status"
import { useListKeys, walkedRows } from "@/components/ui/use-list-keys"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import type { ThreadRef } from "@/lib/types"
import { everyWhileShown } from "@/lib/window-shown"
import { acp } from "@/state/acp"
import { planKey, useApexList, useApexPlanAsks, type PlanAsk } from "@/state/apexes"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import { unreadAutomation, useAutomations } from "@/state/automations"
import { showAutomation } from "@/state/automations-view"
import { forgetRead, readToday, useInboxRead, type ReadEntry } from "@/state/inbox-read"
import { inboxListStore, useInboxList } from "@/state/inbox-view"
import { usePrefs } from "@/state/prefs"
import { loadApexSuggestions, loadClusters, useRouting } from "@/state/routing"
import { LeadSuggestionRow, SplitSuggestionRow } from "@/components/inbox/apex-suggestion-rows"
import { markThreadReviewed, setThreadAttention } from "@/state/threads"
import { useThreads } from "@/state/thread-store"
import { useThreadTitleLookup } from "@/state/thread-titles"

/** The fields an agent's ask for values takes, drawn over the composer from this chunk too (`VariablesAskSlot`). */
export { VariablesAsk } from "@/components/composer/variables-ask"
import {
  inboxCount,
  inboxView,
  openInboxItem,
  sameItems,
  useInbox,
  type InboxModel,
  type ReadInboxItem,
} from "@/state/inbox"

function sameModel(left: InboxModel, right: InboxModel): boolean {
  return sameItems(left.asks, right.asks) && sameItems(left.toRead, right.toRead)
}

/** Ages in minutes: the Inbox repaints once a minute, never per token. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => everyWhileShown(60_000, () => setNow(Date.now())), [])
  return now
}

/** An automation with a new finding or failure, as a line to read. */
interface FailedAutomation {
  key: string
  project: string
  id: string
  name: string
  report?: AutomationRunReport
  kind: "failed" | "finished"
  at: number
}

function useFailedAutomations(): FailedAutomation[] {
  const seenAt = usePrefs((prefs) => prefs.automationsSeenAt)
  const projects = useAutomations((state) => state.projects)
  return useMemo(
    () =>
      projects.flatMap((reading) =>
        reading.automations.flatMap((view) => {
          const notice = unreadAutomation(view.lastRun, seenAt)
          if (!notice) return []
          return [{ key: `automation:${view.project}#${view.definition.id}`, project: view.project, id: view.definition.id, name: view.definition.name, report: notice.kind === "finished" ? view.lastRun?.report : undefined, ...notice }]
        })
      ),
    [projects, seenAt]
  )
}

type TodayItem = ReadInboxItem & { path: string; entry: ReadEntry }

/** Today's reads as rows, each its Thread as the catalog has it, past what's still to read. */
function useReadToday(toRead: readonly ReadInboxItem[], now: number): TodayItem[] {
  const titleOf = useThreadTitleLookup()
  const entries = useInboxRead((state) => state.entries)
  const refs = useThreads((state) => state.threads)
  return useMemo(() => {
    const pending = new Set(toRead.map((item) => item.key))
    const byPath = new Map<string, ThreadRef>(refs.map((ref) => [ref.path, ref]))
    return readToday(entries, now).flatMap((entry): TodayItem[] => {
      const ref = byPath.get(entry.path)
      if (!ref || pending.has(`read:${entry.path}`)) return []
      return [{ kind: entry.kind, key: `today:${entry.path}`, path: entry.path, entry, title: threadName(titleOf(ref.threadId, ref.path), ref, harnessLabel), harness: ref.harness, at: entry.readAt, ...(entry.detail && { detail: entry.detail }), open: { kind: "ref", ref } }]
    })
  }, [entries, refs, toRead, now, titleOf])
}

function summary(asks: number, toRead: number, proposed: number): string {
  const parts = [asks ? `${asks} need${asks === 1 ? "s" : ""} you` : undefined, toRead ? `${toRead} to read` : undefined, proposed ? `${proposed} proposed` : undefined].filter(Boolean)
  return parts.length ? parts.join(" · ") : "Nothing waits on you"
}

/**
 * Everything waiting on the person, from every Thread and Fin, answerable where it stands; then what's to read; then
 * what was read today, folded. The keyboard walks it: j/k, 1–9 answer the selected ask, Enter opens, e settles a line
 * to read and u puts back one read today. Escape goes back to the conversation. Its code loads when it opens (`inbox-view.tsx`).
 */
export function InboxPane() {
  useHarnessIdentity()
  const model = useInbox((next) => next, sameModel)
  const now = useMinute()
  const planAsks = useApexPlanAsks()
  const failedAutomations = useFailedAutomations()
  const tidy = useTidyProposals().filter(inTidyInbox)
  const [reviewing, setReviewing] = useState(false)
  const storage = useLocalTidyStorage(true)
  const showTidy = reviewing || tidy.length > 0 || storage?.choice?.inbox === true || storage?.attention?.inbox === true
  const clusters = useRouting((state) => state.clusters)
  const suggestions = useRouting((state) => state.suggestions)
  const proposing = useApexList().filter((apex) => apex.proposed)
  // Unowned work that proposes a new Apex: counted on the host, read as the Inbox shows and every few minutes after.
  useEffect(() => {
    void loadClusters()
    void loadApexSuggestions()
    return everyWhileShown(5 * 60_000, () => {
      void loadClusters()
      void loadApexSuggestions()
    })
  }, [])
  const today = useReadToday(model.toRead, now)
  const selected = useInboxList((state) => state.selected)
  const readFolded = useInboxList((state) => state.readFolded)
  const root = useRef<HTMLDivElement>(null)
  const select = useCallback((key: string | undefined) => inboxListStore.set({ selected: key }), [])

  const rows = byCause(model.asks)
  const asks = useMemo(() => new Map<string, InboxRow>(rows.map((item) => [item.key, item])), [rows])
  const plans = useMemo(() => new Map<string, PlanAsk>(planAsks.map((ask) => [planKey(ask), ask])), [planAsks])
  const reads = useMemo(() => new Map<string, ReadInboxItem>([...model.toRead, ...today].map((item) => [item.key, item])), [model.toRead, today])
  const failures = useMemo(() => new Map(failedAutomations.map((each) => [each.key, each])), [failedAutomations])

  const openPlan = (ask: PlanAsk) => {
    if (!ask.apex.conversation) return
    inboxView.close()
    acp.open(personNow(), ask.apex.conversation)
  }
  const openApexOverview = (apex: ApexEntry) => {
    if (!apex.conversation) return
    inboxView.close()
    acp.open(personNow(), apex.conversation)
  }
  const openAutomation = (each: FailedAutomation) => {
    inboxView.close()
    showAutomation(personNow(), each.project, each.id)
  }
  const settle = (key: string) => {
    if (key.startsWith("read:")) markThreadReviewed(key.slice("read:".length))
  }
  const unsettle = (key: string) => {
    const item = today.find((each) => each.key === key)
    if (!item) return
    setThreadAttention(item.path, item.kind === "failed" ? { kind: "failed", at: item.entry.at, ...(item.detail && { detail: item.detail }) } : { kind: "review", at: item.entry.at, unread: true })
    forgetRead(item.path)
  }

  const bulk = useListBulk(root, {
    label: "Mark read",
    scope: "inbox",
    run: (rows) => markInboxRead(rows.flatMap(({ key }) => reads.get(key) ?? [])),
  })
  useListKeys({
    root,
    enabled: true,
    selected,
    onSelect: select,
    onBack: () => inboxView.close(),
    onOpen: (key) => {
      const failure = failures.get(key)
      if (key === "tidy" || failure?.report?.items) {
        const row = walkedRows(root.current).find(each => each.dataset.listRow === key)
        return row?.querySelector<HTMLButtonElement>("[data-automation-review]")?.click()
      }
      const ask = asks.get(key)
      const item = ask?.kind === "cause" ? ask.members[0] : (ask ?? reads.get(key))
      if (item) return openInboxItem(item)
      const plan = plans.get(key)
      if (plan) return openPlan(plan)
      if (failure) openAutomation(failure)
    },
    onKey: (event, key, typing) => {
      if (key === undefined) return false
      const row = walkedRows(root.current).find((each) => each.dataset.listRow === key)
      const press = (selector: string) => {
        const button = row?.querySelector<HTMLButtonElement>(selector)
        if (!button || button.disabled) return false
        button.click()
        return true
      }
      // A question form's answers go with ⌘↩, from its field too.
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey) return press("[data-ask-send]")
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return false
      if (/^[1-9]$/.test(event.key)) return press(`[data-inbox-choice="${event.key}"], [data-ask-choice="${event.key}"]`)
      // A run of asks steps with its arrows; a question form, by the tab beside the one on screen.
      if (event.key === "ArrowLeft") return press('[data-ask-step="prev"], [data-question-tab]:has(+ [data-question-tab][aria-selected=true])')
      if (event.key === "ArrowRight") return press('[data-ask-step="next"], [data-question-tab][aria-selected=true] + [data-question-tab]')
      if (event.key === "a") return press('[data-inbox-answer="allow"], [data-inbox-answer="allow_once"]')
      if (event.key === "d") return press('[data-inbox-answer="refuse"], [data-inbox-answer="reject_once"]')
      if (event.key === "r" || (event.key === "Tab" && !event.shiftKey)) {
        const field = row?.querySelector<HTMLInputElement>("[data-fin-typed] input")
        if (!field) return false
        field.focus()
        return true
      }
      if (event.key === "e" && key.startsWith("read:")) {
        settle(key)
        return true
      }
      if (event.key === "u" && key.startsWith("today:")) {
        unsettle(key)
        return true
      }
      return false
    },
  })

  const needs = inboxCount(model, planAsks)
  const toRead = model.toRead.length + failedAutomations.length
  const proposed = Number(showTidy) + clusters.length + proposing.length + suggestions.leads.length + suggestions.splits.length
  const empty = !needs && !toRead && !today.length && !proposed
  return (
    <section data-inbox aria-label="Inbox" className="absolute inset-0 z-30 flex min-h-0 flex-col bg-surface">
      <ListPage bulk={bulk} className="[&_[data-ask-answers]]:max-w-[88ch] [&_[data-ask-question]]:max-w-[88ch]" scrollRef={root} title="Inbox" summary={!empty && <span data-inbox-summary>{summary(needs, toRead, proposed)}</span>} summaryTone={needs && !toRead && !proposed ? "attention" : "faint"}>
        {empty ? (
          <p data-inbox-empty className="pt-24 text-center text-ui text-faint">
            Nothing needs you
          </p>
        ) : null}
        {needs ? (
          <ListSection label="Decisions" attention data-inbox-section="needs">
            {rows.map((item) => (
              <AskRow key={item.key} item={item} selected={selected === item.key} onSelect={select} />
            ))}
            {planAsks.map((ask) => (
              <PlanRow key={planKey(ask)} ask={ask} selected={selected === planKey(ask)} onSelect={select} onOpen={() => openPlan(ask)} />
            ))}
          </ListSection>
        ) : null}
        {proposed ? (
          <ListSection label="Proposed" count={proposed} data-inbox-section="proposed">
            {showTidy ? (
              <ListRow rowKey="tidy" data-inbox-item="tidy" selected={selected === "tidy"} onFocus={() => select("tidy")}>
                <TidyDesk proposals={tidy} storage={storage} onOpenChange={setReviewing} />
              </ListRow>
            ) : null}
            {proposing.map((apex) => (
              <DescriptionProposalRow key={apex.thread} apex={apex} selected={selected === `described:${apex.thread}`} onSelect={select} onOpen={() => openApexOverview(apex)} />
            ))}
            {clusters.map((proposal) => (
              <ClusterRow key={proposal.key} proposal={proposal} now={now} selected={selected === `cluster:${proposal.key}`} onSelect={select} />
            ))}
            {suggestions.leads.map((suggestion) => (
              <LeadSuggestionRow key={suggestion.key} suggestion={suggestion} selected={selected === suggestion.key} onSelect={select} />
            ))}
            {suggestions.splits.map((suggestion) => (
              <SplitSuggestionRow key={suggestion.key} suggestion={suggestion} selected={selected === suggestion.key} onSelect={select} />
            ))}
          </ListSection>
        ) : null}
        {toRead ? (
          <ListSection label="To read" count={toRead} data-inbox-section="read">
            {failedAutomations.map((each) => each.report?.items ? (
              <ListRow key={each.key} rowKey={each.key} data-inbox-item={each.key} data-inbox-kind="automation" selected={selected === each.key} onFocus={() => select(each.key)}>
                <FindingsReview key={each.at} name={each.name} report={each.report} onOpen={() => openAutomation(each)} />
              </ListRow>
            ) : (
              <AutomationFailRow key={each.key} rowKey={each.key} name={each.name} kind={each.kind} at={each.at} selected={selected === each.key} onSelect={select} onOpen={() => openAutomation(each)} />
            ))}
            {model.toRead.map((item) => (
              <ReadRow key={item.key} item={item} selected={selected === item.key} onSelect={select} onSettle={() => settle(item.key)} />
            ))}
          </ListSection>
        ) : null}
        {today.length ? (
          <ListSection label="Read today" count={today.length} folded={readFolded} onFold={() => inboxListStore.set({ readFolded: !readFolded })} data-inbox-section="today">
            {today.map((item) => (
              <ReadRow key={item.key} item={item} read selected={selected === item.key} onSelect={select} onSettle={() => unsettle(item.key)} />
            ))}
          </ListSection>
        ) : null}
      </ListPage>
    </section>
  )
}
