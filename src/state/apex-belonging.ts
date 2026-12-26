import { personNow } from "@/state/screen-origin"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import type { ApexBelongs, ApexElsewhere } from "@mako/host/contracts/apex-belonging"
import { parentWorkedAt } from "@/state/fin-rollup"
import { getMako, hasBridge } from "@/lib/bridge"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { filedWords, offerShown } from "@/lib/apex-offer"
import { railAcpStore, useRailAcp } from "@/state/acp-state"
import { selectAcpPresence } from "@/state/acp-presence"
import { threadsStore } from "@/state/thread-store"
import { threads } from "@/state/threads"
import { openConversation } from "@/state/window-open"
import { createHook, createStore } from "@/state/store"

/**
 * What the Thread's own host said of where it belongs (`contracts/apex-belonging.ts`), as every client reads it: the
 * desktop on its own host, the browser and the phone on the Thread's Mac through the account. Nothing here judges:
 * each answer is the host's, asked once a Thread and an Apex, and asked again after a change the person made.
 */
interface BelongingState {
  /** A Thread's offer, by Thread: null where the host offers none. */
  offers: Readonly<Record<string, ApexBelongs | null>>
  /** An Apex's latest work elsewhere, by Apex, newest first. */
  elsewhere: Readonly<Record<string, readonly ApexElsewhere[]>>
}

const belongingStore = createStore<BelongingState>({ offers: {}, elsewhere: {} })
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

/**
 * The offer as the line over the composer shows it (`offerShown`): none while a turn runs, nor for the rest of a visit
 * in which the person sent or watched a turn run, so it never appears where their next click on the composer lands.
 */
export function useShownOffer(thread: string | undefined, running: boolean): ApexBelongs | null {
  const offer = useApexOffer(thread)
  const [engaged, setEngaged] = useState<string | undefined>(undefined)
  // Kept as it's rendered: the render a turn starts in already hides the line.
  if (running && thread && engaged !== thread) setEngaged(thread)
  return offer && offerShown({ offered: true, thread, running, engaged }) ? offer : null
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
  const words = filedWords(result.name)
  toast(words.title, {
    description: words.description,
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
  return useRailAcp((state) => parentWorkedAt(state, thread, promptedAt))
}

/** Opens a Thread an Apex's Overview names: its session a terminal runs, else its conversation, else its row. */
export function openElsewhere(row: Pick<ApexElsewhere, "thread" | "capture" | "conversation">): void {
  const refs = threadsStore.get().threads
  const captured = row.capture ? refs.find((ref) => ref.path === row.capture) : undefined
  if (captured) return void threads.view(personNow(), captured)
  const presence = selectAcpPresence(railAcpStore.get()).find((each) => each.threadId === row.thread || each.key === row.conversation)
  if (presence) return openConversation(personNow(), presence)
  const ref = refs.find((each) => each.threadId === row.thread)
  if (ref) void threads.view(personNow(), ref)
}
