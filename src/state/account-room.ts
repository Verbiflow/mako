import { useEffect, useState } from "react"
import { toast } from "sonner"
import type { AccountRoom } from "@mako/host/contracts/agents"
import { getMako, hasBridge } from "@/lib/bridge"
import { everyWhileShown } from "@/lib/window-shown"
import { acpStore, useAcp } from "@/state/acp"
import { scopedAcp, useConversationScope } from "@/state/conversation-scope"
import { readLive } from "@/state/live-recovery"
import { readLiveSnapshot } from "@/state/live-history"
import { providers } from "@/state/providers"
import { accounts, useAccounts } from "@/state/accounts"
import { chooseStartAccount, useStartAccount } from "@/state/start-account"
import { shallowEqual } from "@/state/store"
import { useThreads } from "@/state/thread-store"
import { usageLimitWait } from "@/state/usage-limit-wait"

/**
 * Before a message goes, the account it would run on is out of usage (`agentsAccountRoom`): the composer says so first,
 * with the one click to an account that has room. A new Thread starts there (`chooseStartAccount`); an idle Thread moves
 * there and stays (`agentsSwitchAccount`). Read again as the harness, the pin or the accounts' readings change.
 */
export interface AccountRoomLine extends AccountRoom {
  harness: string
  /** No Thread yet: the click picks where the next one starts. */
  starting: boolean
  busy: boolean
  go(): void
}

const READ_AGAIN_MS = 60_000

export function useAccountRoom(): AccountRoomLine | null {
  const scope = useConversationScope()
  const live = useAcp((state) => {
    const active = scopedAcp(state, scope)
    if (!active) return null
    const control = active.kind === "live" ? active.control : undefined
    const pinned = control?.bindings.find((binding) => binding.id === control.activeBindingId)?.account
    const waiting = active.kind === "live" && Boolean(usageLimitWait(active.requests ?? []))
    return { remote: Boolean(active.elsewhere || active.copy), key: active.key, harness: active.harness, kind: active.kind, running: active.kind === "live" && active.session.status === "running", waiting, ...(pinned && { pinned }) }
  }, shallowEqual)
  const composer = useThreads((state) => state.composerHarness)
  const harness = live?.harness ?? composer
  const starting = !live || live.kind !== "live"
  const chosen = useStartAccount((state) => harness ? state.chosen[harness] : undefined)
  // The readings behind the answer: a reset or a refusal lands here, and the question is asked again.
  const readings = useAccounts((state) => harness ? Object.entries(state.usage).filter(([name]) => name.startsWith(`${harness}:`)).map(([name, usage]) => `${name}:${usage.status}:${"readAt" in usage ? usage.readAt ?? "" : ""}`).join("|") : "")
  const [found, setFound] = useState<{ ask: string; room: AccountRoom | null }>()
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const selected = useAccounts((state) => state.accounts.find((account) => account.harness === harness && account.active)?.name)
  const ask = `${live?.key ?? ""}:${harness}:${live?.pinned ?? selected ?? ""}:${readings}:${tick}`
  const quiet = !harness || live?.remote || (starting && chosen !== undefined) || live?.running || live?.waiting
  useEffect(() => {
    if (quiet || !hasBridge()) return
    let current = true
    void getMako().agentsAccountRoom(harness, live?.pinned).then((room) => { if (current) setFound({ ask, room }) }, () => undefined)
    // Asked again each minute while the window shows, and as it's shown again: a hidden one asked its host for a line
    // nobody could see.
    const again = everyWhileShown(READ_AGAIN_MS, () => setTick((value) => value + 1))
    return () => { current = false; again() }
  }, [ask, quiet, harness, live?.pinned])
  const room = found?.ask === ask ? found.room : undefined
  if (quiet || !room || passed(room.until)) return null
  const conversation = live?.kind === "live" ? live.key : undefined
  const instead = room.instead
  return {
    ...room,
    harness,
    starting,
    busy,
    go: () => {
      if (!instead || busy) return
      if (!conversation) return chooseStartAccount(harness, instead)
      setBusy(true)
      void switchThreadAccount(conversation, instead.name).finally(() => setBusy(false))
    },
  }
}

/** A reset already behind us: the reading was older than the room it says is gone. */
function passed(until: number | null, now = Date.now()): boolean {
  return until !== null && until <= now
}

const switching = new Set<string>()

/** The person's click: this Thread moves to `account` of its harness and stays there. False, with a toast, when it didn't. */
export async function switchThreadAccount(conversation: string, account: string): Promise<boolean> {
  const current = acpStore.get().conversations[conversation]
  if (current?.kind !== "live" || current.copy || switching.has(conversation)) return false
  switching.add(conversation)
  try {
    const went = await getMako().agentsSwitchAccount(conversation, crypto.randomUUID(), account)
    if (!went) {
      toast("This Thread can’t switch accounts now. Try again between turns.")
      return false
    }
    if (!current.elsewhere) {
      accounts.load(true)
      void providers.refreshAccount(current.harness).catch(() => {})
    }
    // The reply can beat the binding event. Use the normal revision checks without resending the move.
    const updated = acpStore.get().conversations[conversation]
    const control = updated?.control
    if (updated && control?.bindings.find((item) => item.id === control.activeBindingId)?.account !== account)
      await readLive(conversation, () => readLiveSnapshot(conversation)).catch(() => undefined)
    return went
  } catch (error) {
    toast.error("Couldn’t confirm the account switch", { description: error instanceof Error ? error.message : String(error) })
    return false
  } finally {
    switching.delete(conversation)
  }
}
