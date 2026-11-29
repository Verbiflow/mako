import { useEffect } from "react"
import { toast } from "sonner"
import { apexWorkedAt, type ApexBelongs, type ApexElsewhere } from "@mako/host/contracts/apex-belonging"
import { rollup } from "@mako/host/contracts/children"
import { getMako, hasBridge } from "@/lib/bridge"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { railAcpStore, threadChildren, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence } from "@/state/acp-presence"
import { threadsStore } from "@/state/thread-store"
import { threads } from "@/state/threads"
import { openConversation } from "@/state/window-routes"
import { createHook, createStore } from "@/state/store"

/**
 * What the Thread's own host said of where it belongs (`contracts/apex-belonging.ts`), as every client reads it: the
 * desktop on its own host, the browser and the phone on the Thread's Mac through the account. Nothing here judges:
 * each answer is the host's, asked once a Thread and an Apex, and asked again after a change the person made.
 */
export interface BelongingState {
  /** A Thread's offer, by Thread: null where the host offers none. */
  offers: Readonly<Record<string, ApexBelongs | null>>
  /** An Apex's latest work elsewhere, by Apex, newest first. */
  elsewhere: Readonly<Record<string, readonly ApexElsewhere[]>>
}

export const belongingStore = createStore<BelongingState>({ offers: {}, elsewhere: {} })
const useBelonging = createHook(belongingStore)

/** What's been asked, so a Thread's offer is asked once however many components show it. */
const asked = { offers: new Set<string>(), elsewhere: new Set<string>() }

function setOffer(thread: string, offer: ApexBelongs | null): void {
  belongingStore.set((state) => ({ ...state, offers: { ...state.offers, [thread]: offer } }))
}

function loadOffer(thread: string): void {
  if (!hasBridge() || asked.offers.has(thread)) return
  asked.offers.add(thread)
  void getMako().apexBelongs(thread).then((offer) => setOffer(thread, offer), () => setOffer(thread, null))
}

function loadElsewhere(apex: string, again = false): void {
  if (!hasBridge() || (asked.elsewhere.has(apex) && !again)) return
  asked.elsewhere.add(apex)
  void getMako().apexElsewhere(apex).then(
    (rows) => belongingStore.set((state) => ({ ...state, elsewhere: { ...state.elsewhere, [apex]: rows } })),
    () => undefined,
  )
}

/** The Apex the host says this Thread belongs to, or null: asked once a Thread. */
export function useApexOffer(thread: string | undefined): ApexBelongs | null | undefined {
  useEffect(() => {
    if (thread) loadOffer(thread)
  }, [thread])
  return useBelonging((state) => (thread ? state.offers[thread] : undefined))
}

/** The Threads the host places under this Apex that were worked in since it was, newest first. */
export function useApexElsewhere(apex: string | undefined): readonly ApexElsewhere[] {
  useEffect(() => {
    if (apex) loadElsewhere(apex)
  }, [apex])
  return useBelonging((state) => (apex ? state.elsewhere[apex] : undefined)) ?? NONE
}
const NONE: readonly ApexElsewhere[] = []

/**
 * "Part of <Apex>": the Thread becomes one of the Apex's Fins, history and all, and a toast offers Undo. Its offer
 * goes at once; a refusal says why in the toast, the offer back.
 */
export async function fileUnderApex(thread: string, apex: { thread: string; name: string }): Promise<boolean> {
  const before = belongingStore.get().offers[thread]
  setOffer(thread, null)
  const result = await getMako().fileUnderApex(thread, apex.thread).catch((error: Error) => ({ refused: "failed", why: error.message }))
  if ("refused" in result) {
    setOffer(thread, before ?? null)
    toast(result.why)
    return false
  }
  dropElsewhere(apex.thread, thread)
  toast(`Filed under ${result.name}`, {
    duration: ACTION_TOAST_MS,
    action: {
      label: "Undo",
      onClick: () => {
        void getMako().unfileFromApex(result.thread).then((undone) => {
          if ("refused" in undone) toast(undone.why)
          else loadElsewhere(apex.thread, true)
        })
      },
    },
  })
  return true
}

/** It isn't the Apex's: the offer goes, here and wherever the host is asked again. */
export function dismissApexOffer(thread: string, apex?: string): void {
  setOffer(thread, null)
  if (apex) dropElsewhere(apex, thread)
  void getMako().dismissApexBelongs(thread).catch(() => undefined)
}

function dropElsewhere(apex: string, thread: string): void {
  belongingStore.set((state) => ({ ...state, elsewhere: { ...state.elsewhere, [apex]: (state.elsewhere[apex] ?? NONE).filter((row) => row.thread !== thread) } }))
}

/**
 * When the person last worked an Apex this window holds (`apexWorkedAt`): their last message to it, or a Fin of it
 * starting, never a Fin's report waking it. Undefined while a Fin of it is at work: it's being worked now.
 */
export function useApexWorkedAt(thread: string | undefined, promptedAt: number | undefined): number | undefined {
  const fins = useRailAcp((state) => threadChildren(state, thread))
  const working = useRailAcp((state) => rollup(threadChildren(state, thread)).working > 0)
  return working ? undefined : apexWorkedAt(promptedAt, fins)
}

/** Opens a Thread an Apex's Overview names: its session a terminal runs, else its conversation, else its row. */
export function openElsewhere(row: Pick<ApexElsewhere, "thread" | "capture" | "conversation">): void {
  const refs = threadsStore.get().threads
  const captured = row.capture ? refs.find((ref) => ref.path === row.capture) : undefined
  if (captured) return void threads.view(captured)
  const presence = selectAcpPresence(railAcpStore.get()).find((each) => each.threadId === row.thread || each.key === row.conversation)
  if (presence) return openConversation(presence)
  const ref = refs.find((each) => each.threadId === row.thread)
  if (ref) void threads.view(ref)
}
