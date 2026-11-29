import { useState } from "react"
import { apexWorkedAt } from "@mako/host/contracts/apex-belonging"
import { finsAsChildren, rollup } from "@mako/host/contracts/children"
import { listedPromptedAt } from "@mako/host/contracts/listed-conversations"
import { ApexQuiet } from "@/components/apexes/apex-quiet"
import { threadChildren, useAcp } from "@/state/acp-state"
import { useWebClient } from "./client"
import { goTo } from "./route"
import type { WebThread } from "./threads"

/**
 * An Apex's quiet lines under its bar on the phone and the iPad, as the desk's Overview says them (`ApexQuiet`): when
 * the person last worked it, from its Mac's word on its rows (their last message, its Fins' starts; never a Fin's
 * report waking it), and where its latest work is, which its Mac's router says. Any Apex, made one on purpose or by its
 * Fins; nothing for a Thread that leads none.
 */
export function PhoneApexQuiet({ thread }: { thread: WebThread }) {
  const client = useWebClient()
  const held = useAcp((state) => threadChildren(state, thread.id))
  const listed = thread.sessions.find((session) => session.summary.fins)?.summary.fins
  const roster = held.length ? held : finsAsChildren(listed)
  const [now] = useState(Date.now)
  if (!roster.length && !thread.sessions.some((session) => session.row.apex)) return null
  const prompted = Math.max(-Infinity, ...thread.sessions.flatMap((session) => listedPromptedAt(session.row) ?? []))
  const workedAt = rollup(roster).working ? undefined : apexWorkedAt(Number.isFinite(prompted) ? prompted : undefined, roster)
  return <ApexQuiet thread={thread.id} name={thread.title} workedAt={workedAt} now={now} onOpen={(row) => goTo({ kind: "thread", thread: row.thread }, client.options.base)} className="shrink-0 bg-raised/60 px-4 py-2" />
}
