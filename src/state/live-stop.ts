import type { NativeAgent } from "@mako/host/contracts/native-agents"
import { cloudHold, holdCloud } from "./cloud-recovery"
import { hostInterruption } from "@mako/host/contracts/host-connection"
import { ACTION_TOAST_MS } from "@/lib/toast-duration"
import { toast } from "sonner"
import { getMako, hasBridge } from "@/lib/bridge"
import { updateLive } from "./acp-live"
import { acpStore, actionableFins, conversationWork, stopRequest, type LiveStop } from "./acp-state"
import { refreshAfterStop } from "./live-recovery"

/** Capture the dispatch before notifying subscribers. A second press on the same turn joins the first.
 * Only the owner's next state says what actually ended. A late reply has no say over the next turn. */
export function stopLive(key: string, background: boolean): Promise<boolean> {
  const state = acpStore.get()
  const current = state.conversations[key]
  if (current?.kind !== "live" || !hasBridge() || cloudHold(key)) return Promise.resolve(false)
  const stop = current.stop
  if (stop?.phase === "pending") return stop.answer
  if (current.canceling || (background ? !conversationWork(state, current) : current.session.status !== "running" && !current.permission)) return Promise.resolve(false)

  const expected = stopRequest(current, background)
  const target = { background, expected }
  const result = Promise.withResolvers<boolean>()
  const pending: LiveStop = { phase: "pending", answer: result.promise, ...target }
  updateLive(key, live => ({ ...live, stop: pending, canceling: true }))
  const finish = (next: LiveStop) => {
    updateLive(key, live => live.stop === pending ? { ...live, stop: next, canceling: next.phase !== "refused" } : live)
    result.resolve(next.phase === "requested")
  }
  async function request() {
    try {
      const accepted = expected !== undefined && await getMako().liveCancelRequest?.(key, expected)
      finish({ phase: accepted === true ? "requested" : "unknown", ...target })
    } catch (error) {
      const live = acpStore.get().conversations[key]
      if (live?.kind === "live" && live.stop === pending && holdCloud(key, { error }, true)) {
        updateLive(key, current => ({ ...current, stop: undefined, canceling: false }))
        result.resolve(false)
        return
      }
      const issue = error instanceof Error ? hostInterruption(error) : undefined
      if (issue?.unconfirmed || (error instanceof Error && /newer shared host|Unknown Mako host method/.test(error.message)))
        finish({ phase: "unknown", ...target })
      else finish({ phase: "refused", ...target, reason: issue ? undefined : error instanceof Error ? error.message : String(error) })
    }
  }
  void request()
  return result.promise
}

export async function checkStop(key: string, stop: LiveStop): Promise<void> {
  const current = acpStore.get().conversations[key]
  if (current?.kind !== "live" || current.stop !== stop || stop.phase === "pending" || stop.phase === "checking") return
  const checking: LiveStop = { phase: "checking", background: stop.background, expected: stop.expected }
  updateLive(key, live => ({ ...live, stop: checking, canceling: true }))
  const heard = await refreshAfterStop(key)
  updateLive(key, live => live.stop !== checking ? live : {
    ...live, stop: heard ? undefined : stop, canceling: !heard && stop.phase !== "refused",
  })
}

export function retryStop(key: string, stop: LiveStop): void {
  const live = acpStore.get().conversations[key]
  if (stop?.phase === "refused" && live?.kind === "live" && live.stop === stop &&
      stop.expected !== undefined && stopRequest(live, stop.background) === stop.expected) void stopLive(key, stop.background)
}

/** Stop only the Fins still owned by the Session that offered the action. */
export function stopFins(key: string): void {
  const children = actionableFins(acpStore.get(), key)
  if (!children) return
  for (const agent of children) if (agent.stoppable) void stopTask(key, agent)
}

// The Agents panel and an Apex's Stop all can ask for the same provider task at once.
const stoppingTasks = new Map<string, Promise<boolean>>()
export function stopTask(key: string, entry: Pick<NativeAgent, "nativeId" | "child">): Promise<boolean> {
  const nativeId = entry.child?.stopId ?? entry.nativeId
  if (!hasBridge() || cloudHold(key)) return Promise.resolve(false)
  const current = acpStore.get().conversations[key]
  const target = JSON.stringify([key, current?.epoch, current?.sessionId, nativeId])
  const pending = stoppingTasks.get(target)
  if (pending) return pending
  const here = () => {
    const live = acpStore.get().conversations[key]
    return acpStore.get().activeKey === key && current?.epoch === live?.epoch && current?.sessionId === live?.sessionId
  }
  const answer = getMako().liveStopAgent(key, nativeId).then(stopped => {
    if (!stopped && here()) toast("That task already ended. Nothing else was stopped.")
    return stopped
  }, (error: Error) => {
    if (here() && !holdCloud(key, { error }, true)) {
      const issue = hostInterruption(error)
      toast.error(issue?.unconfirmed ? "The task may still be running" : "The task couldn’t be stopped", {
        id: target, duration: ACTION_TOAST_MS, description: issue ? undefined : error instanceof Error ? error.message : String(error),
        action: { label: "Check status", onClick: () => { if (here()) void refreshAfterStop(key) } },
      })
    }
    return false
  }).finally(() => stoppingTasks.delete(target))
  stoppingTasks.set(target, answer)
  return answer
}
