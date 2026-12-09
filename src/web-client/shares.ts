import { SHARES_PATH, ShareAudienceSchema, ShareListSchema, ShareListingSchema, sharePath, type ShareListing } from "@mako/protocol/shares"
import type { Gateway } from "./gateway"

/** The share calls a desk asks of its host (`mako:shares`, `-share-thread`, `-share-stop`), which a browser asks of its account. */
export const SHARE_CALLS: ReadonlySet<string> = new Set(["mako:shares", "mako:share-thread", "mako:share-change", "mako:share-stop"])

/** One share call, answered by the account as the desk's host answers it (`@mako/protocol/shares`). */
export async function answerShareCall(gateway: Pick<Gateway, "rest">, channel: string, args: readonly unknown[]): Promise<ShareListing | ShareListing[]> {
  if (channel === "mako:shares") return ShareListSchema.parse(await gateway.rest("GET", SHARES_PATH)).shares
  if (channel === "mako:share-thread") {
    const audience = args[1] === undefined ? undefined : ShareAudienceSchema.parse(args[1])
    return ShareListingSchema.parse(await gateway.rest("POST", SHARES_PATH, { conversation: String(args[0]), ...(audience && { audience }) }))
  }
  if (channel === "mako:share-change") return ShareListingSchema.parse(await gateway.rest("PATCH", sharePath(String(args[0])), { audience: ShareAudienceSchema.parse(args[1]) }))
  return ShareListingSchema.parse(await gateway.rest("DELETE", sharePath(String(args[0]))))
}
