import { useEffect } from "react"
import type { ThreadMachineNotice } from "@mako/host/contracts/cloud-threads"
import type { ComposerNotice } from "@/extend/notices"
import { formatSpan, formatTime } from "@/lib/format"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { activeAcp, useAcp } from "@/state/acp"
import { dismissMachineNotice, machineNoticeTurned, useCloudMachines } from "@/state/cloud-machines"

/** Why the newest changes couldn't be kept, as the person reads it; nothing when no save said why. */
function reasonWords(reason: ThreadMachineNotice["reason"]): string {
  switch (reason) {
    case "too-large":
      return " They were too large to keep: over 96 MB of changed files, counting what Git doesn't ignore."
    case "conflicts":
      return " A merge was still in progress, so they couldn't be kept."
    default:
      return ""
  }
}

/**
 * What an interruption's save left out, in the person's terms and never naming a machine: how old the save was when
 * the Thread was interrupted, and the step its save says was under way, which didn't finish. Older clouds say neither,
 * and the words say what they can.
 */
export function lossWords(notice: ThreadMachineNotice, agent: string) {
  const unfinished = notice.running ? `${notice.running} didn't finish` : undefined
  if (notice.savedAt === undefined)
    return {
      title: "Changes not yet pushed weren't kept",
      ...unfinished && { description: unfinished },
      detail: `This Thread was interrupted before anything of it was saved, so it came back from what's pushed${notice.running ? `, and ${notice.running}, which was running, didn't finish` : ""}.${reasonWords(notice.reason)} The conversation is all there; ${agent} goes on from it.`,
    }
  const at = formatTime(notice.savedAt)
  const age = notice.lostAt !== undefined && notice.lostAt > notice.savedAt ? formatSpan(notice.lostAt - notice.savedAt) : undefined
  return {
    title: age ? `Changes in its last ${age} weren't kept` : `Changes after ${at} weren't kept`,
    description: [`Back from its save of ${at}`, unfinished].filter(Boolean).join(" · "),
    detail: `This Thread was interrupted and came back from its save of ${at}${age ? `, ${age} before` : ""}. Files changed after that couldn't be brought back${notice.running ? `, and ${notice.running}, which was running, didn't finish` : ""}.${reasonWords(notice.reason)} The conversation is all there; ${agent} goes on from the save and checks what it was in the middle of.`,
  }
}

/**
 * Above the composer of a cloud Thread, on every device, only when the person's own work is affected (the gateway's
 * `cloud-machine-notice`): what a lost machine's save left out, said with the save's age; or a Thread that can't carry
 * on until they send a message. Everything else of the Thread's machine is routine and never shown. A lost machine's
 * notice goes by itself once the Thread's next turn has run and ended, since its agent went on from the save; a
 * put-away word stays away; a newer one shows.
 */
export function useMachineNotice(): ComposerNotice | null {
  useHarnessIdentity()
  const key = useAcp((state) => activeAcp(state)?.key)
  const harness = useAcp((state) => (key ? state.conversations[key]?.harness : undefined))
  const running = useAcp((state) => {
    const conversation = key ? state.conversations[key] : undefined
    return conversation?.kind === "live" && conversation.session.status === "running"
  })
  const held = useCloudMachines((state) => (key ? state.notices[key] : undefined))
  const lost = held && !held.dismissed && held.notice.state === "changes-lost"
  useEffect(() => {
    if (key && lost) machineNoticeTurned(key, running)
  }, [key, lost, running])
  if (!key || !held || held.dismissed) return null
  const { notice } = held
  const agent = harness ? harnessLabel(harness) : "the agent"
  if (notice.state === "changes-lost") {
    const words = lossWords(notice, agent)
    return {
      id: "cloud-machine",
      tone: "caution",
      title: words.title,
      ...words.description && { description: words.description },
      detail: <p>{words.detail}</p>,
      onDismiss: () => dismissMachineNotice(key),
      data: { "data-cloud-machine": "changes-lost" },
    }
  }
  return {
    id: "cloud-machine",
    tone: "danger",
    title: "This Thread couldn't start again",
    description: notice.savedAt !== undefined ? `Your work up to ${formatTime(notice.savedAt)} is safe` : "Your conversation is safe",
    detail: <p>Mako tried several times after an interruption and couldn't start it. Send a message to try again.</p>,
    data: { "data-cloud-machine": "failed" },
  }
}
