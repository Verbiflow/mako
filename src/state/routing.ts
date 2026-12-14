import type { ApexSuggestions } from "@mako/host/contracts/apexes"
import { routedAt, type ClusterProposal, type RouteMove, type RoutedSend, type RoutingRecord } from "@mako/host/contracts/routing"
import { useEffect } from "react"
import { getMako, hasBridge } from "@/lib/bridge"
import { projectDraftKey, rememberDraft } from "@/state/drafts"
import { actions } from "@/state/session"
import { createHook, createStore } from "@/state/store"
import { windowRoutesStore } from "@/state/window-routes"

/**
 * Where routed tasks came from and went (`mako:routing-*`, design §7 and §27): each conversation's records, read once
 * its transcript shows and again after the person moves one, the clusters of unowned work that propose a new Apex,
 * and the suggestions about Apexes (`ApexSuggestions`).
 */
interface RoutingState {
  byConversation: Readonly<Record<string, readonly RoutingRecord[]>>
  clusters: readonly ClusterProposal[]
  suggestions: ApexSuggestions
}

export const routingStore = createStore<RoutingState>({ byConversation: {}, clusters: [], suggestions: { leads: [], splits: [] } })
export const useRouting = createHook(routingStore)

const asked = new Set<string>()
/** When each conversation's records were last read: a message newer than that may have one since. */
const readAt = new Map<string, number>()

/** Reads a conversation's records, once until something moves. */
export async function loadRouting(conversation: string, again = false): Promise<void> {
  if (!hasBridge() || (!again && asked.has(conversation))) return
  asked.add(conversation)
  readAt.set(conversation, Date.now())
  const records = await getMako().routingOf(conversation).catch(() => undefined)
  if (records) routingStore.set((state) => ({ byConversation: { ...state.byConversation, [conversation]: records } }))
}

/** The record of the routed task a message carries, by its request. */
export function routedOf(state: RoutingState, conversation: string | undefined, request: string | undefined): RoutingRecord | undefined {
  if (!conversation || !request) return undefined
  return state.byConversation[conversation]?.find((record) => routedAt(record, conversation, request))
}

/** The composer's routed send, or a chip the person took off: kept by the host; nothing to show for it here. */
export function keepRoutedSend(send: RoutedSend): void {
  if (!hasBridge()) return
  void getMako().routingSent(send).then((record) => {
    if (record?.conversation) void loadRouting(record.conversation, true)
  }, () => undefined)
}

/** The person sends a routed task elsewhere. Its conversation and the one it went to read their records again; why it couldn't, if it couldn't. */
export async function moveRouted(record: RoutingRecord, move: RouteMove): Promise<string | undefined> {
  const moved = await getMako().routingMove(record.key, move).catch((error: Error) => ({ refused: error.message }))
  if (record.conversation) await loadRouting(record.conversation, true)
  if ("refused" in moved) return moved.refused
  if (moved.record.conversation && moved.record.conversation !== record.conversation) await loadRouting(moved.record.conversation, true)
  return undefined
}

/** The clusters of unowned work that propose a new Apex, as the host counts them now. */
export async function loadClusters(): Promise<void> {
  if (!hasBridge()) return
  const clusters = await getMako().routingClusters().catch(() => undefined)
  if (clusters) routingStore.set({ clusters })
}

/** Threads that keep starting Fins, offered as Apexes, and Apexes whose Fins work in several projects, as the host reads them now. */
export async function loadApexSuggestions(): Promise<void> {
  if (!hasBridge()) return
  const suggestions = await getMako().apexSuggestions().catch(() => undefined)
  if (suggestions) routingStore.set({ suggestions })
}

/** × on a suggestion's card, or its Apex made: quiet for good. */
export function quietApexSuggestion(key: string): void {
  routingStore.set(({ suggestions }) => ({ suggestions: { leads: suggestions.leads.filter((each) => each.key !== key), splits: suggestions.splits.filter((each) => each.key !== key) } }))
  if (hasBridge()) void getMako().quietApexSuggestion(key).catch(() => undefined)
}

/** × on a cluster's card, or its Apex made: quiet for 30 days. */
export function muteCluster(key: string): void {
  routingStore.set((state) => ({ clusters: state.clusters.filter((cluster) => cluster.key !== key) }))
  if (hasBridge()) void getMako().routingMute(key).catch(() => undefined)
}

/** A description for the Apex a cluster proposes, from the utility model; undefined without one. */
export async function draftForCluster(key: string): Promise<string | undefined> {
  if (!hasBridge()) return undefined
  return (await getMako().routingClusterDraft(key).catch(() => null)) ?? undefined
}

/**
 * "Move to a Thread" on a message the person sent an Apex through the router: its words become a new Thread's draft
 * in its folder, which the person sends as their own.
 */
export function openAsThread(text: string, folder: string | undefined): void {
  if (!folder) return
  rememberDraft(projectDraftKey(folder), text)
  const { routes } = windowRoutesStore.get()
  if (routes) routes.newThreadIn(folder)
  else void actions.newConversationIn(folder)
}

/** The routing record of the message at `request` in `conversation`, read once its transcript shows. */
export function useRoutedRecord(conversation: string | undefined, request: string | undefined, at?: number): RoutingRecord | undefined {
  const record = useRouting((state) => routedOf(state, conversation, request))
  useEffect(() => {
    if (!conversation) return
    // A message that came after its conversation's records were read is asked about once more: it may have one now.
    const key = `${conversation}\n${request}`
    const late = Boolean(request) && !record && at !== undefined && at >= (readAt.get(conversation) ?? Number.POSITIVE_INFINITY) && !missing.has(key)
    if (late) missing.add(key)
    void loadRouting(conversation, late)
  }, [conversation, request, record, at])
  return record
}

/** Messages asked about once more, each only once. */
const missing = new Set<string>()
