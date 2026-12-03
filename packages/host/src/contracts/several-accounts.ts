/**
 * Several accounts of one harness as a capability each harness declares (`docs/multiple-accounts.md`): whether the
 * person can keep more than one and how they're kept apart, how a session goes on under another of them, and how
 * its limits are seen. The person switches with a click; nothing here moves work by itself.
 */

/**
 * How a harness's session goes on under another of the person's accounts of it, as a click on "Continue on work"
 * asks (`ProviderLiveDriver.accountContinuation`):
 * - `resumes`: the same native session reopens on the other account's credentials, both accounts reading one session
 *   store. `verified` names what showed it. Should the provider still refuse the transcript there, the switch hands
 *   the visible history to a new session of its own (the switch rule), so a refusal is never a dead end.
 * - `handoff`: another account starts a session of its own, handed the conversation's visible history
 *   (`prepareLiveContext`); `reason` says why the native session can't go on there.
 * - `unsupported`: the harness has no other account to go to, so none is ever offered.
 */
export type AccountContinuation =
  | { kind: "resumes"; via: string; verified?: string }
  | { kind: "handoff"; reason: string; verified?: string }
  | { kind: "unsupported"; reason: string }

/** How one account's login is kept apart from another's. */
export interface AccountIsolation {
  /**
   * `login-only`: only the sign-in is per account; sessions and history are one store (a shadow home whose entries
   * link the person's own). `key`: an API key per account, given in the environment, over one store.
   * `separate-stores`: each account keeps sessions of its own.
   */
  kind: "login-only" | "key" | "separate-stores"
  /** Where each account's login lives and what it shares, in words. */
  via: string
}

/** Whether the person can keep several accounts of the harness, and how they're kept apart. */
export type SeveralAccounts =
  | { kind: "supported"; isolation: AccountIsolation }
  | { kind: "unsupported"; reason: string }

/** How the harness's limits are seen, each in words: what the person's account runs out of, and when it's back. */
export interface LimitDetection {
  /** How a turn refused at a limit is recognized, and whether its reset time is read. */
  refusal: string
  /** How each account's windows are read (`accountUsage`), or why they can't be. */
  reading: string
  /** Which limits are the whole account's and which one model's. */
  scopes: string
  /** How a short throttle (requests or tokens per minute) is told apart from a plan's limit. */
  throttle: string
}

/** What a harness declares of several accounts, beside its usage (`HarnessDefinition.severalAccounts`). */
export interface SeveralAccountsDeclaration {
  several: SeveralAccounts
  limits: LimitDetection
}

/** Whether a switch to another account of the harness is ever offered: anything but `unsupported`. */
export const switchesAccounts = (continuation: AccountContinuation | undefined): boolean => continuation?.kind !== "unsupported"
