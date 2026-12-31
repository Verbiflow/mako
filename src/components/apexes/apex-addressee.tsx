import { useEffect, useState } from "react"
import { XIcon } from "lucide-react"
import { ApexMark } from "@/components/ui/apex-mark"
import type { ApexEntry } from "@mako/host/contracts/apexes"
import type { RouteAnswer } from "@mako/host/contracts/routing"
import { KeptRoutes, ROUTE_STILL_MS, chipStep, routeWanted } from "@/lib/apex-route-chip"
import { addressApex, dismissRoute, forgetRoute, routeDraft, unaddressApex, useApexAddressee, useApexList, useRouteDismissed } from "@/state/apexes"
import { keepRoutedSend } from "@/state/routing"
import { useWorktrees } from "@/state/worktrees"

/**
 * "To Mobile": the Apex a message from `@` goes to, above the draft, until it's sent or cleared. Its × on a chip the
 * router set is the person's correction, which the router reads next time (`keepRoutedSend`).
 */
export function ApexAddresseeNote({ draft, text, folder }: { draft: string; text?: string; folder?: string }) {
  const apex = useApexAddressee((state) => state.to[draft])
  if (!apex) return null
  const remove = () => {
    if (apex.routed || apex.projectId) {
      dismissRoute(draft, apex.thread)
      if (apex.route && text?.trim()) keepRoutedSend({ routed: apex.thread, level: apex.route.level, why: apex.route.why, ...(apex.route.cluster && { cluster: apex.route.cluster }), text, ...(folder && { folder }) })
    }
    unaddressApex(draft)
  }
  if (apex.projectId) return (
    <div data-apex-addressee={apex.name} data-apex-routed="" className="flex flex-wrap items-center gap-x-2 px-4 pt-1 text-label text-muted-foreground">
      <span role="status" className="flex min-w-0 flex-wrap items-center gap-x-1.5" title={apex.routed}>
        Auto-matched to existing Apex
        <span className="flex min-w-0 items-center gap-1">
          <ApexMark />
          <span className="truncate font-medium text-foreground">{apex.name}</span>
        </span>
      </span>
      <button type="button" className="pressable h-6 shrink-0 underline underline-offset-2 hover:text-foreground"
        onClick={remove}>Use new thread</button>
    </div>
  )
  return (
    <div data-apex-addressee={apex.name} data-apex-routed={apex.routed ? "" : undefined} className="flex min-w-0 items-center gap-1.5 px-4 pt-2.5 text-label text-faint">
      <span title={apex.routed ? `Why ${apex.name}: ${apex.routed}` : undefined} className="flex h-6 min-w-0 shrink items-center gap-1.5 bg-fill-hover pr-0.5 pl-2 text-ui text-foreground">
        <ApexMark className="text-muted-foreground" />
        <span className="min-w-0 truncate">To {apex.name}</span>
        <button
          type="button"
          aria-label="Write here instead"
          title="Write here instead"
          onClick={remove}
          className="pressable flex size-5 shrink-0 items-center justify-center text-faint hover:text-foreground"
        >
          <XIcon className="size-3" />
        </button>
      </span>
      {apex.routed ? <span className="min-w-0 truncate">{apex.routed}</span> : null}
    </div>
  )
}

/** What this window's drafts were routed to, for words typed again (`KeptRoutes`). */
const keptRoutes = new KeptRoutes()

/**
 * A new Thread's draft that one of the person's Apexes handles, as the router judged it (`mako:apex-route`): on
 * `clear` the draft is addressed to that Apex (the "To" chip above, its × keeping it here); on `likely` it's offered,
 * one tap, with the second Apex that could be it beside; on doubt, nothing. It asks once the draft has six words and
 * has been still `ROUTE_STILL_MS`, and again as it changes; words it was answered for already show at once.
 */
export function ApexRouteNote({ draft, draftKey, folder, active }: { draft: string; draftKey: string; folder?: string; active: boolean }) {
  const apexes = useApexList()
  const addressed = useApexAddressee((state) => state.to[draftKey])
  const dismissed = useRouteDismissed((state) => state.drafts[draftKey])
  const project = useWorktrees((state) => (folder ? state.folderMap(folder) ?? folder : undefined))
  const [answer, setAnswer] = useState<{ text: string; route: RouteAnswer } | undefined>(undefined)
  const [offerClosed, setOfferClosed] = useState<string | null>(null)
  // The draft as it is: the ask waits for it to be still a moment anyway, and a deferred copy drew this note again in
  // a second commit after every key.
  const text = draft.trim()
  const wanted = active && routeWanted(text, apexes)
  const kept = wanted ? keptRoutes.get(project, text) : undefined
  useEffect(() => {
    if (!wanted || kept) return
    let current = true
    const timer = setTimeout(() => {
      void routeDraft(text, project).then((route) => {
        keptRoutes.keep(project, text, route)
        if (current) setAnswer({ text, route })
      })
    }, ROUTE_STILL_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [wanted, kept, text, project])
  // A draft sent or emptied starts over: what the person took off it was for those words.
  useEffect(() => {
    if (!draft.trim() && dismissed) forgetRoute(draftKey)
  }, [draft, dismissed, draftKey])
  const route = !wanted ? undefined : answer?.text === text ? answer.route : kept
  const to = route && "to" in route ? apexes.find((apex) => apex.thread === route.to && apex.conversation) : undefined
  const also = route && "also" in route ? apexes.find((apex) => apex.thread === route.also && apex.conversation) : undefined
  // What the router says of the words in the draft now, once it has said it: a stale answer moves nothing.
  const settled = !wanted || answer?.text === text || kept !== undefined
  // Clear: addressed to it, unless the person took it off this draft already or chose an Apex themselves. A chip the
  // router set goes again once the words no longer say so; one the person chose stays.
  useEffect(() => {
    if (!settled) return
    const fits = route?.level === "clear" && to?.conversation ? to : undefined
    const step = chipStep(fits?.thread, addressed, dismissed)
    if (step.unaddress) unaddressApex(draftKey)
    if (!fits || !step.address) return
    addressApex(draftKey, { thread: fits.thread, name: fits.name, conversation: fits.conversation!, routed: route!.why, route: { level: "clear", why: route!.why, ...(route!.cluster && { cluster: route!.cluster }) } })
  }, [settled, route, to, addressed, dismissed, draftKey])
  if (route?.level !== "likely" || !to || addressed) return null
  const key = [to.thread, also?.thread].filter(Boolean).join(",")
  if (offerClosed === key) return null
  const fits = also ? [to, also] : [to]
  const send = (apex: ApexEntry) => {
    // The other one it offered is what it may also be.
    const other = fits.find((each) => each.thread !== apex.thread)
    if (apex.conversation) addressApex(draftKey, { thread: apex.thread, name: apex.name, conversation: apex.conversation, route: { level: "likely", why: route.why, ...(other && { also: other.thread }), ...(route.cluster && { cluster: route.cluster }) } })
  }
  return (
    <div data-apex-route="likely" title={route.why} className="flex min-w-0 flex-wrap items-center gap-1.5 px-4 pt-2.5 text-label text-faint">
      <ApexMark className="size-3" />
      <span>{also ? `${to.name} or ${also.name} handles this` : `${to.name} handles this`}</span>
      {fits.map((apex) => (
        <button key={apex.thread} type="button" data-apex-route-to={apex.name} title={apex.purpose} onClick={() => send(apex)} className="pressable flex h-6 items-center bg-fill-hover px-2 text-ui text-foreground hover:bg-fill-selected">
          Send to {apex.name}
        </button>
      ))}
      <button type="button" aria-label="Keep it a new Thread" title="Keep it a new Thread" onClick={() => setOfferClosed(key)} className="pressable flex size-5 items-center justify-center text-faint hover:text-foreground">
        <XIcon className="size-3" />
      </button>
    </div>
  )
}
