import type { ListedSession } from "@mako/protocol/thread-listing"
import { markOwner } from "@mako/host/contracts/thread-marks"
import type { TidyProposal, TidyReview } from "@mako/host/contracts/tidy"
import type { reviewTidy } from "@/state/tidy"
import { accountListStore } from "./account-list"
import type { WebClient } from "./client"

/** Use only an online owner from this account. A dropped reply never grants an Undo or a retry. */
export function reviewOnOwner(client: WebClient, account: string | undefined): typeof reviewTidy {
  async function send({ thread, id }: TidyProposal, action: TidyReview["action"]) {
    try {
      const conversations = await client.conversations()
      const list = accountListStore.get()
      if (!account || list.accountId !== account || list.phase !== "live") return false
      const source = list.rows.filter(row => row.thread === thread).reduce<ListedSession | null | undefined>(markOwner, undefined)
      if (!source || source.runsOn.kind !== "device" || list.quiet.has(source.runsOn.deviceId)) return false
      if (action !== "undo" && source.tidy?.id !== id) return false
      const reply = await conversations.call(source.conversation, "mako:thread-mark", [crypto.randomUUID(), thread, { review: { id, action } }], source)
      if (accountListStore.get().accountId !== account || !reply || typeof reply !== "object" || Array.isArray(reply) || reply.thread !== thread || reply.tidy) return false
      return action === "approve" ? reply.status === "done" && reply.by === "person" : reply.status === null
    } catch {
      return false
    }
  }

  return async (rows, action, deselected = []) => {
    const accepted: TidyProposal[] = []
    let unconfirmed = 0
    for (const row of rows) {
      if (await send(row, action)) accepted.push(row)
      else unconfirmed++
    }
    if (action === "approve") for (const row of deselected) if (!await send(row, "dismiss")) unconfirmed++
    return {
      confirmed: accepted.length, unconfirmed,
      undo: action === "approve" && accepted.length ? async () => {
        let count = 0
        for (const row of accepted) if (await send(row, "undo")) count++
        return count
      } : undefined,
    }
  }
}
