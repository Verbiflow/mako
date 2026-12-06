import type { AccountUsage } from "@/lib/types"
import type { ProviderAccount } from "@/state/accounts"

/** How an account is named wherever it is listed or chosen: the host's one rule, which its own lines use too. */
export { accountIdentity, authName, providerName } from "@mako/host/contracts/accounts"

/** A login Mako keeps that no longer signs in: gone from its profile, or refused for its usage. */
export function isSignedOut(account: ProviderAccount, usage: AccountUsage | undefined): boolean {
  if (account.missing) return false
  return account.signedOut === true || usage?.status === "missing-credentials"
}
