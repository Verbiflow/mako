import type { ListedSession } from "@mako/protocol/thread-listing"
import { markOwner } from "@mako/host/contracts/thread-marks"
import { reviewTidyBatch } from "@/lib/tidy-review"
import type { reviewTidy } from "@/state/tidy"
import { accountListStore } from "./account-list"
import type { WebClient } from "./client"

/** Bind every decision, including Undo, to the current listing of the account that opened the review. */
export function reviewOnOwner(client: WebClient, account: string | undefined): typeof reviewTidy {
  return (rows, action, deselected = []) => reviewTidyBatch(rows, action, deselected, async ({ thread, id }, choice) => {
    const conversations = await client.conversations()
    const list = accountListStore.get()
    if (!account || list.accountId !== account || list.phase !== "live") return false
    const source = list.rows.filter(row => row.thread === thread).reduce<ListedSession | null | undefined>(markOwner, undefined)
    if (!source || source.runsOn.kind !== "device" || list.quiet.has(source.runsOn.deviceId)) return false
    if (choice !== "undo" && source.tidy?.id !== id) return false
    const reply = await conversations.call(source.conversation, "mako:thread-mark", [crypto.randomUUID(), thread, { review: { id, action: choice } }], source)
    if (accountListStore.get().accountId !== account || !reply || typeof reply !== "object" || Array.isArray(reply) || reply.thread !== thread || reply.tidy) return false
    return choice === "approve" ? reply.status === "done" && reply.by === "person" && !!reply.doneRequest : reply.status === null
  })
}
