import { createHash } from "node:crypto"
import type { BillingRoute } from "../contracts/account-usage.js"
import { confirmAccount, type ExecutionContext } from "../contracts/execution-context.js"

/** Only a known plan on the same device and login. Store an equality check, never the login details. */
export function modelGrantLogin(input: {
  device?: string
  context: ExecutionContext
  pin?: string
  principal?: string
  route: BillingRoute
  selected: string
  credential: string
}): string {
  const { device, context, pin, principal, route, selected, credential } = input
  if (route !== "subscription" || confirmAccount(context.identity, principal)?.kind !== "matches")
    throw new Error("Delegate on a subscription where the harness confirms your login.")
  if (!device || context.account.kind !== "configured" || selected !== context.account.name || (pin && pin !== selected))
    throw new Error("Use the account active on this device to delegate model choices.")
  return createHash("sha256").update(JSON.stringify([device, selected, principal, credential])).digest("hex")
}
