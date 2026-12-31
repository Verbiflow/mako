import type { LoginRecovery } from "@mako/host/contracts/limit-policy"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import type { AccountRoom } from "@mako/host/contracts/agents"
import { getMako, hasBridge } from "@/lib/bridge"
import { everyWhileShown } from "@/lib/window-shown"
import { useRunPlace } from "@/state/run-place"
import { acpStore, type LiveAcpConversation } from "@/state/acp-state"
import { useThreadAccount } from "@/state/thread-account"
import { readLive } from "@/state/live-recovery"
import { readLiveSnapshot } from "@/state/live-history"
import { providers } from "@/state/providers"
import { accounts, accountsStore, useAccounts } from "@/state/accounts"
import { chooseStartAccount } from "@/state/start-account"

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
  const { harness, conversation, unavailable, elsewhere, running, waiting, account } = useThreadAccount()
  const starting = !conversation
  const device = useRunPlace((state) => starting ? state.device : undefined)
  const name = account?.name
  // Two readings can have the same timestamp but different credits or windows. A login can
  // also disappear without a final reading, changing the alternatives the host can offer.
  const readings = useAccounts((state) => {
    const prefix = harness + ":"
    return JSON.stringify([
      state.accounts.filter((each) => each.harness === harness),
      Object.entries(state.usage).filter(([key]) => key.startsWith(prefix)),
      Object.entries(state.cooldowns).filter(([key]) => key.startsWith(prefix)),
    ])
  })
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)
  const quiet = !harness || !account || account.removing || account.signedOut || unavailable || Boolean(elsewhere || device || running || waiting)
  // Returning to A after B asks again. A reply from the earlier visit cannot stand in for it.
  const ask = useMemo(() => ({ conversation, harness, name, readings, tick, quiet }), [conversation, harness, name, readings, tick, quiet])
  const [found, setFound] = useState<{ ask: typeof ask; room: AccountRoom | null }>()
  useEffect(() => {
    if (ask.quiet || !hasBridge()) return
    let current = true
    void getMako().agentsAccountRoom(ask.harness, ask.name).then((room) => { if (current) setFound({ ask, room }) }, () => undefined)
    return () => { current = false }
  }, [ask])
  useEffect(() => {
    if (quiet || !hasBridge()) return
    return everyWhileShown(READ_AGAIN_MS, () => {
      accounts.spent(harness, name)
      setTick((value) => value + 1)
    })
  }, [harness, name, quiet])
  const room = found?.ask === ask ? found.room : undefined
  if (quiet || !room || room.account !== name || passed(room.until)) return null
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

const switching = new Map<string, Promise<boolean>>()

export function pendingAccountSwitch(conversation: string): Promise<boolean> | undefined {
  return switching.get(conversation)
}

/** The person's click: this Thread moves to `account` of its harness and stays there. False, with a toast, when it didn't. */
export async function switchThreadAccount(conversation: string, account: string, recovery?: LoginRecovery): Promise<boolean> {
  const current = acpStore.get().conversations[conversation]
  if (current?.kind !== "live" || current.copy || switching.has(conversation)) return false
  const move = moveAccount(current, account, recovery)
  switching.set(conversation, move)
  try {
    return await move
  } finally {
    switching.delete(conversation)
  }
}

async function moveAccount(current: LiveAcpConversation, account: string, recovery?: LoginRecovery): Promise<boolean> {
  const conversation = current.key
  try {
    const went = await getMako().agentsSwitchAccount(conversation, crypto.randomUUID(), account, recovery)
    if (!went) {
      toast(recovery ? "This login couldn’t resume the same model. Choose another login in the model picker." : "This Thread can’t switch accounts now. Try again between turns.")
      return false
    }
    if (!current.elsewhere) {
      accounts.spent(current.harness, account)
      const selected = accountsStore.get().accounts.find((each) => each.harness === current.harness && each.active)
      void providers.load(current.harness, false, current.cwd, selected?.name === account ? undefined : account).catch(() => {})
    }
    // The reply can beat the binding event. Use the normal revision checks without resending the move.
    const updated = acpStore.get().conversations[conversation]
    const control = updated?.control
    if (updated && control?.bindings.find((item) => item.id === control.activeBindingId)?.account !== account)
      await readLive(conversation, () => readLiveSnapshot(conversation)).catch(() => undefined)
    const confirmed = acpStore.get().conversations[conversation]?.control
    if (confirmed?.bindings.find((item) => item.id === confirmed.activeBindingId)?.account !== account) {
      toast.error("Couldn’t confirm the account switch. Check the account before sending.")
      return false
    }
    return true
  } catch (error) {
    toast.error("Couldn’t confirm the account switch", { description: error instanceof Error ? error.message : String(error) })
    return false
  }
}
