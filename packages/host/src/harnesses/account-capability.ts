import type {
  AccountKindInfo,
  AccountLoginKind,
  AccountRemoval,
  AccountUsage,
  AccountProviderInfo,
  HarnessAccount,
  ResetCreditOutcome,
  SelectedAccount,
} from "../contracts/accounts.js"
import type { UsageProbes } from "./usage-probes.js"
import type { DeviceAccountAdapter } from "./device-accounts.js"
import type { CloudSignInCapability } from "./cloud-sign-in.js"
import type { ProviderCapability } from "./registry.js"
import type { CredentialHold } from "./credential-revisions.js"

interface AccountCapabilityBase
  extends
    ProviderCapability,
    Pick<AccountProviderInfo, "label" | "loginCommand" | "readOnlyReason"> {
  /** Discover only public account metadata; credentials never cross this boundary. */
  listAccounts(selection: string | null): Promise<HarnessAccount[]>
  /** Apply provider-owned credential isolation to a fresh environment copy. */
  accountEnv(
    selection: string | null,
    base: NodeJS.ProcessEnv
  ): Promise<NodeJS.ProcessEnv>
  selectedAccount(
    selection: string | null,
    env: NodeJS.ProcessEnv
  ): SelectedAccount
  /** Read the effective credential source on demand. Opaque host-only equality, never IPC. */
  /**
   * `hold`: what an adapter may read its costly store through (a Keychain item a process reads), so the host can
   * keep that one read a few seconds (`CredentialRevisions`). Files are read as they are on every ask.
   * For a shared reading, confirm the login from those same bytes. Missing evidence leaves the reading local.
   */
  credentialRevision(name: string, env?: NodeJS.ProcessEnv, hold?: CredentialHold, confirm?: (proof?: string) => void): Promise<string>
  /** Reads the account's usage from its provider. Starting the harness to do it refreshes a sign-in that lapsed, as running it would. */
  accountUsage(name: string): Promise<AccountUsage>
  /** All native usage starts that could rotate a cloud-owned pair go through this gate. */
  usageProbes?: UsageProbes
  /** Inspect only this profile's local store. No login, process launch or network request. */
  renewal?: {
    leadMs: number
    inspect(name: string): Promise<{ expiresAt: number; revision: string; fingerprint: string; reusableAccess?: string } | null>
  }
  /** Give the harness a chance to renew a local sign-in near expiry before another device takes its access token. */
  refreshForExport?(name: string): Promise<void>
  /** The sign-in a cloud machine runs this harness under: read here, written there. */
  cloudSignIn?: CloudSignInCapability
  /**
   * Limits this login spends where Mako can't see it, such as the harness's
   * web app: Mako re-reads the account in use every `everyMs` while a window
   * is open, and each minute while a usage surface is shown, through `read`,
   * which must cost one request and start no process. The plan's name and
   * reset credits, where `read` can't say them, stand from the account's full
   * reading. A failed read changes nothing shown and waits twice as long.
   */
  usedElsewhere?: { everyMs: number; reason: string; read(name: string): Promise<AccountUsage> }
  /**
   * How often the account in use may be read again through `accountUsage` while a usage surface is shown (Settings ›
   * Usage, the identity menu, the meter's popover), when once a minute is dearer than a look is worth: a read that
   * starts the harness's own binary. Once a minute when unsaid. A harness with `usedElsewhere` is read through that,
   * each minute, instead.
   */
  shownReads?: { everyMs: number; reason: string }
  /**
   * Spend one of the account's reset credits to empty its windows: `credit`, a reading's `ResetCreditOption.id`, or
   * the provider's next when none is named. The same `attempt` repeated after a lost answer spends nothing more; an
   * answer that can't say whether it spent one throws, so the attempt is tried again rather than a new one.
   */
  useResetCredit?(name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome>
}

interface SelectableAccounts extends AccountCapabilityBase {
  mode: "selectable"
  deviceAccounts?: DeviceAccountAdapter
  addApiKey?(name: string, key: string): Promise<void>
  /** What its provider calls the key `addApiKey` takes, "Gemini API key": a key's account is named by it (`apiKeyLabel`). */
  keyName?: string
  /** A saved key with a narrower model catalog cannot substitute for the terminal login. */
  keyRequiresSelection?: boolean
  /**
   * Where the provider lists the models a pasted key reaches, so Settings checks a key before it's kept (Check access):
   * an OpenAI-style `/models` under `url`, asked with the key as a bearer token, or as Anthropic's API asks for it.
   * Absent where the provider lists none; its key is then kept unchecked, as before.
   */
  keyModels?: { url: string; auth: "bearer" | "anthropic" }
  /** Copy the CLI's current login into a named profile. Adapters whose logins refresh in place leave this out. */
  captureAccount?(name: string): Promise<void>
  /** Forget the profile here; a key Mako minted for it is revoked at the provider first. */
  removeAccount(name: string): Promise<AccountRemoval>
}

/** What the person can paste back into a running sign-in. */
type AccountLoginPaste = "code" | "address"

/**
 * Host-only: the native command that signs one profile in. The host runs it,
 * relays its sign-in page, any code the page asks for and anything pasted
 * back; the environment never crosses IPC.
 */
export interface AccountLoginCommand {
  kind: "command"
  executable: string
  args: readonly string[]
  env: NodeJS.ProcessEnv
  /** Exits 0 once the profile is signed in. Without it the adapter's `confirmAccountLogin` decides. */
  statusArgs?: readonly string[]
  /** The CLI reads the code its page shows, or the address the browser ended on, from its input. */
  paste?: AccountLoginPaste
  /** The page never hands back to the CLI by itself; what is pasted is the only way back. */
  pasteOnly?: true
  /** The CLI only asks through a terminal; the host gives it one. */
  terminal?: true
  /** The CLI prints its page without opening it, so the host opens it. */
  opensBrowser?: false
  /** Output meaning the pasted code was refused; the sign-in ends with that said. */
  refusedCode?: RegExp
}

/** A sign-in the adapter drives itself, such as an SDK's browser flow. Resolves once the profile is signed in. */
export interface AccountLoginTask {
  kind: "task"
  run(events: { page(url: string): void }, signal: AbortSignal): Promise<void>
}

export type AccountLoginLaunch = AccountLoginCommand | AccountLoginTask

/** Where a sign-in goes: a new empty profile, or an existing one whose login expired. */
export interface AccountLoginTarget {
  name: string
  renew: boolean
  /** The kind a new account signs in as (`loginKinds`); absent for the harness's own sign-in and for a renewal. */
  kind?: AccountLoginKind
}

interface NativeLogin {
  nativeLogin: true
  /** Only an explicit kind starts a new login. There is no generic login or in-place renewal. */
  requiresLoginKind?: true
  /**
   * The other ways it signs an account in, each a `target.kind` of `prepareAccountLogin`. A renewal names none: the
   * account keeps the kind it was added as.
   */
  loginKinds?: readonly AccountKindInfo[]
  prepareAccountLogin(target: AccountLoginTarget): Promise<AccountLoginLaunch>
  /**
   * Prove the sign-in landed and make it the profile's: a command without
   * `statusArgs` relies on this, and a renewal staged beside the profile is
   * moved into place here. Throws while it has not landed yet.
   */
  confirmAccountLogin?(target: AccountLoginTarget): Promise<void>
  /** Remove what a sign-in that will not finish staged. A new profile is removed by the host. */
  abandonAccountLogin?(target: AccountLoginTarget): Promise<void>
}

export type SelectableAccountCapability = SelectableAccounts & (
  | NativeLogin
  | { nativeLogin?: never; prepareAccountLogin?: never; confirmAccountLogin?: never; abandonAccountLogin?: never }
)

export interface ObservedAccountCapability extends AccountCapabilityBase {
  mode: "observed"
}

/**
 * An independent provider capability, rather than optional account fields on
 * another transport. Providers either register this complete contract or use
 * the host's default account/environment behavior.
 */
export type ProviderAccountCapability =
  SelectableAccountCapability | ObservedAccountCapability
