import type { TaskHeader } from "@mako/host/contracts/automation-task-words"
import { ROUTED_TO_THREAD, ownerNow, type RoutingRecord } from "@mako/host/contracts/routing"

/**
 * What the router's lines in a transcript say and offer (`routing-lines.tsx`), apart from the component so
 * `test-routing-lines.ts` reads them without a window. `apexes` are the person's, by Thread and name.
 */
type Apex = { thread: string; name: string }

/** Where the person sent the task since, when that isn't here: "You sent it to Backend". */
export function movedWords(record: RoutingRecord, here: string | undefined): string | undefined {
  const owner = ownerNow(record)
  if (!owner || owner.by !== "person" || record.conversation === here) return undefined
  return owner.to === ROUTED_TO_THREAD ? "You moved it to a Thread of its own" : `You sent it to ${owner.name ?? "another Apex"}`
}

/**
 * A run of an automation where the Apex it went to reads it: "why here" when the router placed it (or "you sent it
 * here"), else where the person sent it since; while it's still here, "Send to Backend instead" for each other Apex the
 * router named and Move to a Thread (`here`, the record those move).
 */
export function automationTaskLine(words: Pick<TaskHeader, "via" | "why" | "moved">, record: RoutingRecord | undefined, conversation: string | undefined, apexes: readonly Apex[]) {
  const moved = record ? movedWords(record, conversation) : undefined
  const owner = record ? ownerNow(record) : undefined
  const here = record && owner && !moved ? record : undefined
  const sendTo = here ? (here.also ?? []).flatMap((thread) => apexes.find((apex) => apex.thread === thread && thread !== owner?.to) ?? []) : []
  const why = words.moved ? "you sent it here" : words.via === "named" ? undefined : words.why
  return { why, moved, here, sendTo }
}

/**
 * The line over a message the router placed: where the person moved it since (`moved`); in a Thread of its own the
 * router was unsure of, the Apexes it could be (`unsure`), each a Send to; in an Apex's Thread, "Sent to Mobile ·
 * why" (`sent`), with Move to a Thread for the person's own message. Nothing for a message no router touched.
 */
export type RoutedHere =
  | { kind: "moved"; words: string }
  | { kind: "unsure"; words: string; could: Apex[] }
  | { kind: "sent"; words: string; own: boolean }

export function routedHere(record: RoutingRecord, conversation: string | undefined, apexes: readonly Apex[], ownWords: boolean): RoutedHere | undefined {
  const moved = movedWords(record, conversation)
  if (moved) return { kind: "moved", words: moved }
  const owner = ownerNow(record)
  if (owner?.to === ROUTED_TO_THREAD) {
    const could = (record.also ?? []).flatMap((thread) => apexes.find((apex) => apex.thread === thread) ?? [])
    if (record.level !== "unsure" || !could.length) return undefined
    return { kind: "unsure", words: `Could be ${could.map((apex) => `${apex.name}'s`).join(" or ")}`, could }
  }
  const name = owner?.name ?? apexes.find((apex) => apex.thread === owner?.to)?.name
  if (!name) return undefined
  return { kind: "sent", words: `Sent to ${name} · why: ${record.why}`, own: record.source === "composer" && ownWords }
}

/** "Billing alerts" from the router's "billing alerts": a cluster's words as a name, its first letter up. */
export function clusterName(cluster: string): string {
  const words = cluster.trim().replace(/\s+/g, " ")
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The Inbox's proposal from a cluster of unowned work: "New Apex: Billing alerts?". */
export function clusterTitle(cluster: string): string {
  return `New Apex: ${clusterName(cluster)}?`
}
