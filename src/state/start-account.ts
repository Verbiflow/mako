import { z } from "zod"
import { clientStorageScope } from "@/lib/client-storage-scope"
import { readDraftStorage, storageKey, writeDraftStorage } from "@/lib/draft-persistence"
import { createHook, createStore } from "@/state/store"

/**
 * The account the person chose for the next new Thread of a harness, from the line before sending ("personal is out
 * until 5:00 PM · Start on work"): that Thread starts pinned there (`LiveStartOptions.account`) and stays, and the
 * choice is used once. Settings' selection is untouched; it still says where new Threads start.
 */
interface StartAccount {
  name: string
  label: string
}

interface StartAccountState {
  chosen: Readonly<Record<string, StartAccount & { draftKey?: string }>>
}

export const startAccountStore = createStore<StartAccountState>({ chosen: {} })
export const useStartAccount = createHook(startAccountStore)

export function startAccountFor(harness: string, draftKey: string, state = startAccountStore.get()) {
  const choice = state.chosen[harness]
  return choice?.draftKey === undefined || choice.draftKey === draftKey ? choice : undefined
}

// Only the last picker start may return its choice, even after reopening the desk.
// Explicit starts have an account in the outbox too, but never own this claim.
const Claim = z.object({ conversation: z.string(), label: z.string() })
function claimKey(harness: string): string {
  return `mako.start-account.v1.${JSON.stringify([clientStorageScope(), harness])}`
}

function readClaim(harness: string) {
  const raw = readDraftStorage(claimKey(harness))
  if (!raw) return
  try {
    return Claim.parse(JSON.parse(raw))
  } catch {
    return undefined
  }
}

function releaseClaim(harness: string): void {
  if (readClaim(harness)) writeDraftStorage(claimKey(harness), "")
}

export function chooseStartAccount(harness: string, account: StartAccount): void {
  releaseClaim(harness)
  startAccountStore.set({ chosen: { ...startAccountStore.get().chosen, [harness]: account } })
}

// Write first so a crash cannot leave a saved start without its claim. If saving
// the command fails, this ID has nothing to settle and the picker still owns it.
export function reserveStartAccount(harness: string, conversation: string, label: string): void {
  globalThis.localStorage.setItem(storageKey(claimKey(harness)), JSON.stringify({ conversation, label }))
}

/** The outbox now holds the choice. Another draft starts on the default again. */
export function consumeStartAccount(harness: string, account: StartAccount | undefined): void {
  if (!account) return releaseClaim(harness)
  const rest = { ...startAccountStore.get().chosen }
  delete rest[harness]
  startAccountStore.set({ chosen: rest })
}

export function settleStartAccount(harness: string, conversation: string, refused?: { name: string; draftKey: string }): void {
  const claim = readClaim(harness)
  if (claim?.conversation !== conversation) return
  writeDraftStorage(claimKey(harness), "")
  if (!refused || startAccountStore.get().chosen[harness]) return
  startAccountStore.set(({ chosen }) => ({ chosen: { ...chosen, [harness]: { ...refused, label: claim.label } } }))
}
