import { isDeepStrictEqual } from "node:util"
import { writableSource } from "../device-accounts.js"
import { unheld, type CredentialHold } from "../credential-revisions.js"
import { fileStamps } from "../sign-in-watch.js"
import type { SignInStores } from "../profile-loader.js"
import { HostFailureError } from "../../contracts/provider-failure.js"
import { hostFetch } from "../../base/host-fetch.js"
import { z } from "zod"
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk"
import { UsageProbes } from "../usage-probes.js"
import { claudeProbeUsage } from "./usage-probe.js"
import { claimClaudeReset, ClaudeResetSignedOut, parseCedarEmber } from "./reset-credits.js"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
} from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import type {
  AccountRemoval,
  AccountUsage,
  HarnessAccount,
  ResetCreditOutcome,
  UsageBalance,
  UsageWindow,
} from "../../contracts/accounts.js"
import {
  loginPending,
  managedAccountHome,
  recordAccountHome,
  credentialFingerprint,
  principalFingerprint,
  portableIdentity,
  readOptionalFile,
  cleanAccountName,
  deleteKeychain,
  shareEntries,
  jsonFields,
  keychainUnchangedSince,
  keychainItemWrittenAt,
  keychainWrittenAt,
  numberValue,
  parseUsageReset,
  readKeychain,
  stringValue,
  valueFields,
  writeKeychain,
  type AccountRoot,
  type SharedEntry,
} from "../accounts-common.js"
import { childProcessEnv } from "../../base/child-environment.js"
import type { JsonValue } from "../../contracts/json.js"
import { orderWindows } from "../../contracts/account-usage.js"
import type { AccountLoginLaunch, AccountLoginTarget, SelectableAccountCapability } from "../account-capability.js"
import { chainFingerprint, changeJsonFile, instant, objectValue, placeSecret, removeSecret, replaceFile, withFolderLock, without, type CloudSignInCapability, type CloudSignInMirror } from "../cloud-sign-in.js"
import { claudeRuntime } from "./runtime.js"
import { readAccountFile, windowsAccountFile } from "../windows-account-files.js"
import { onMac, onWindows } from "../../base/platform.js"
import { publishFile } from "../../base/published-files.js"
import { localWords } from "@mako/protocol/computer-words"

/**
 * Env vars that would override file credentials and cross accounts: keys and tokens, and where Claude Code 2.1.337
 * reads one from (a file descriptor, a workload identity token).
 */
const AUTH_ENV = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
  "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
  "ANTHROPIC_IDENTITY_TOKEN",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
]
const ROUTING_ENV = [
  "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_SECURESTORAGE_CONFIG_DIR",
]

/** The CLI's ordinary login, whatever the shell exported: no config-dir override, token or alternate backend. */
function nativeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const key of [...AUTH_ENV, ...ROUTING_ENV, "CLAUDE_CONFIG_DIR"]) delete env[key]
  return env
}

/** Everything except credentials stays shared across accounts. */
const HOME = ".claude"
function defaultHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), HOME)
}
/** The config folder an account's sessions are kept under: the CLI's ordinary one for `default`. */
export function claudeConfigDir(root: AccountRoot, account: string): string {
  return account === "default" ? join(homedir(), HOME) : root.dir("claude", account)
}
function homeSettings(home: string) {
  const at = join(home, "settings.json")
  return onWindows() ? readAccountFile(at) : readOptionalFile(at)
}

// A warm session must notice a change in the original before the next launch
// refreshes its snapshot. Inspecting a revision never installs the new settings.
async function revisionSettings(env: NodeJS.ProcessEnv) {
  const dir = env.CLAUDE_CONFIG_DIR
  if (!onWindows() || !dir || !existsSync(dir)) return homeSettings(defaultHome(env))
  const home = await managedAccountHome(dir, join(homedir(), HOME), "projects")
  return windowsAccountFile(join(home, "settings.json"), join(dir, "settings.json"), { inspect: true })
}

async function assertProfileSettings(home: string): Promise<void> {
  const contents = await homeSettings(home)
  if (contents !== null) checkSettings(contents)
}

function checkSettings(contents: string): void {
  const fields = jsonFields(contents)
  const env = valueFields(fields.get("env"))
  const reserved = [...AUTH_ENV, ...ROUTING_ENV, "CLAUDE_CONFIG_DIR"]
  if (stringValue(fields.get("apiKeyHelper")) || [...env ?? []].some(([key, value]) =>
    reserved.includes(onWindows() ? key.toUpperCase() : key) && stringValue(value)))
    throw new Error("Claude home settings override this profile's authentication or backend. Remove those overrides or use the default account instead.")
}
function hasCredentials(contents: string): boolean {
  try {
    return Boolean(parseCredential(contents).accessToken)
  } catch {
    return false
  }
}

/**
 * What every account's config folder links to the real `~/.claude`, so only the login is the account's own
 * (`.credentials.json` or its scoped Keychain item, and `.claude.json`, which names who signed in). `projects` is the
 * session store: a session another account wrote resumes here because its file is the same file. `file-history` keeps a
 * session's file checkpoints with it, so Rewind still works after it went on under another account; `todos` keeps its
 * task list, and `plans` its plan files. Those four are made in the real home when it has none yet (a fresh machine), so an account never starts a
 * store of its own.
 *
 * Not `CLAUDE_SECURESTORAGE_CONFIG_DIR` with the config folder itself shared: on Claude Code 2.1.335 in a scratch home
 * (2026-12-03), with `CLAUDE_CONFIG_DIR` one folder and the secure-storage folder one per account, each account's
 * requests did carry its own token, but `auth status` named the shared `.claude.json`'s account for both, and that file
 * is where a sign-in writes who signed in. It splits the credentials only, not the identity beside them, so two
 * accounts would read as one and a second sign-in would rename the first. The per-account config folder keeps both.
 */
export const CLAUDE_SHARED_ENTRIES: readonly SharedEntry[] = [
  { name: "projects", store: true },
  { name: "file-history", store: true },
  { name: "todos", store: true },
  // A session's plan files (plan mode), which it reads back where it goes on.
  { name: "plans", store: true },
  { name: "skills" },
  { name: "agents" },
  { name: "commands" },
  { name: "workflows" },
  { name: "plugins" },
  { name: "hooks" },
  // What Claude Code reads into every prompt: CLAUDE.md, the always-on rules beside it, and the person's own memory.
  { name: "CLAUDE.md", textFile: {} },
  { name: "rules" },
  { name: "memory" },
  { name: "output-styles" },
  { name: "settings.json", textFile: { check: checkSettings } },
]

/** Who signed in, from the state file: the email, and the organization and account that tell two orgs under it apart. */
function parseClaudeLogin(contents: string): Pick<HarnessAccount, "email" | "identity" | "portableIdentity"> {
  const account = valueFields(jsonFields(contents).get("oauthAccount"))
  const email = stringValue(account?.get("emailAddress"))
  const organization = stringValue(account?.get("organizationUuid"))
  const user = stringValue(account?.get("accountUuid"))
  return {
    ...(email !== undefined && { email }),
    ...claudeIdentity(user, organization),
    ...((organization ?? user) !== undefined && { identity: `claude:${organization ?? ""}:${user ?? ""}` }),
  }
}

function claudeIdentity(user?: string, organization?: string) {
  return user?.trim() && organization?.trim() ? { portableIdentity: portableIdentity("claude", user, organization) } : {}
}

interface ClaudeCredential {
  expiresAt?: number
  revision?: string
  fingerprint?: string
  accessToken?: string
  /** "pro", "max", "team" — Claude writes the plan beside the token. */
  plan?: string
}

function parseCredential(contents: string): ClaudeCredential {
  const oauth = valueFields(jsonFields(contents).get("claudeAiOauth"))
  const credential: ClaudeCredential = {}
  const refresh = stringValue(oauth?.get("refreshToken"))
  const accessToken = stringValue(oauth?.get("accessToken"))
  const plan = stringValue(oauth?.get("subscriptionType"))
  if (accessToken && refresh) {
    const expiry = instant(oauth?.get("expiresAt"))
    if (expiry) credential.expiresAt = Date.parse(expiry)
    credential.revision = credentialFingerprint([accessToken, refresh])
    credential.fingerprint = chainFingerprint(refresh)
  }
  if (accessToken !== undefined) credential.accessToken = accessToken
  if (plan !== undefined) credential.plan = plan
  return credential
}

function parseUsageWindow(
  value: JsonValue | undefined,
  windowMinutes: number,
  scope?: string
): UsageWindow | null {
  const fields = valueFields(value)
  if (!fields) return null
  const used =
    numberValue(fields.get("utilization")) ??
    numberValue(fields.get("used_percentage"))
  if (used === undefined || !Number.isFinite(used)) return null
  // The same share to a tenth (Claude 0.3.335's `/usage`), for the room a row shows and "Warn at N% left". Only
  // `utilization` says the limit is reached: a blocked account can read just under 100 here, so it's used only below.
  const precise = numberValue(fields.get("utilization_precise"))
  const window: UsageWindow = {
    usedPercent: used < 100 && precise !== undefined && precise >= 0 && precise < 100 ? precise : used,
    windowMinutes,
    resetsAt: parseUsageReset(fields.get("resets_at")),
  }
  if (scope !== undefined) window.scope = scope
  return window
}

/** Pay-as-you-go spend past the plan; Claude reports it in cents. */
function parseExtraUsage(value: JsonValue | undefined): UsageBalance | null {
  const fields = valueFields(value)
  if (!fields || fields.get("is_enabled") !== true) return null
  const limit = numberValue(fields.get("monthly_limit"))
  if (limit === undefined || limit <= 0) return null
  const used = numberValue(fields.get("used_credits")) ?? 0
  return {
    label: "Extra usage",
    remaining: Math.max(0, limit - used) / 100,
    total: limit / 100,
    unit: "usd",
  }
}

/** A money amount as the usage API's `spend` block gives one: minor units and their exponent. */
const MoneySchema = z.lazy(() => z.object({ amount_minor: z.number(), exponent: z.number().int().min(0).max(6), currency: z.string().nullish() }))
const SpendSchema = z.lazy(() => z.object({ enabled: z.boolean().nullish(), balance: MoneySchema.nullish() }))

/**
 * Usage credits bought ahead (`spend.balance`), which Claude spends by itself once the plan's limits are reached: the
 * account has room while any are left. Only while spending them is on; extra usage billed afterwards is never this.
 */
function parsePrepaidCredits(value: JsonValue | undefined): UsageBalance | null {
  const spend = SpendSchema.safeParse(value)
  if (!spend.success || spend.data.enabled !== true || !spend.data.balance) return null
  const remaining = spend.data.balance.amount_minor / 10 ** spend.data.balance.exponent
  if (!Number.isFinite(remaining) || remaining <= 0) return null
  return { label: "Usage credits", remaining, unit: "usd", prepaid: true }
}

/** One model's own weekly cap in the usage API's `limits` list. */
const ScopedLimitSchema = z.lazy(() => z.object({
  kind: z.literal("weekly_scoped"),
  percent: z.number(),
  resets_at: z.string().nullish(),
  scope: z.object({ model: z.object({ display_name: z.string().min(1) }) }),
}))

/**
 * The model caps `limits` names that no field of their own carries: on
 * 2026-10-13 the API reported a weekly "Fable" cap only there, with
 * `seven_day_opus` and `seven_day_sonnet` null, and Claude Code's `/usage`
 * showed it as "Current week (Fable)".
 */
function parseScopedLimits(value: JsonValue | undefined, known: readonly UsageWindow[]): UsageWindow[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const limit = ScopedLimitSchema.safeParse(entry)
    if (!limit.success || !Number.isFinite(limit.data.percent)) return []
    const scope = limit.data.scope.model.display_name
    if (known.some((window) => window.scope === scope)) return []
    return [{ usedPercent: limit.data.percent, windowMinutes: 10_080, resetsAt: parseUsageReset(limit.data.resets_at ?? undefined), scope }]
  })
}

/** Claude's OAuth usage API; each window is its own field, null when unused, and model caps are also in `limits`. */
export function parseClaudeUsage(
  contents: string,
  now = Date.now()
): Extract<AccountUsage, { status: "ok" }> {
  const fields = jsonFields(contents)
  const windows = [
    parseUsageWindow(fields.get("five_hour"), 300),
    parseUsageWindow(fields.get("seven_day"), 10_080),
    parseUsageWindow(fields.get("seven_day_opus"), 10_080, "Opus"),
    parseUsageWindow(fields.get("seven_day_sonnet"), 10_080, "Sonnet"),
  ].filter((window): window is UsageWindow => window !== null)
  windows.push(...parseScopedLimits(fields.get("limits"), windows))
  const usage: Extract<AccountUsage, { status: "ok" }> = {
    status: "ok",
    windows: orderWindows(windows),
  }
  const balances = [parsePrepaidCredits(fields.get("spend")), parseExtraUsage(fields.get("extra_usage"))].filter((balance) => balance !== null)
  if (balances.length) usage.balances = balances
  const resets = parseCedarEmber(fields.get("cedar_ember"), usage.windows, now)
  if (resets) usage.resetCredits = resets
  return usage
}

/** The windows a streamed `rate_limit_event` can name, as `parseClaudeUsage` names them. */
function streamedWindow(type: SDKRateLimitInfo["rateLimitType"]): [number, string?] | undefined {
  switch (type) {
    case "five_hour": return [300]
    case "seven_day": return [10_080]
    case "seven_day_opus": return [10_080, "Opus"]
    case "seven_day_sonnet": return [10_080, "Sonnet"]
    default: return undefined
  }
}

/**
 * A turn's `rate_limit_event`: one window, its use as a 0–1 fraction and
 * its reset in Unix seconds. Buckets the usage reading doesn't show are left out.
 */
export function claudeRateLimitWindow(info: SDKRateLimitInfo): UsageWindow | null {
  const known = streamedWindow(info.rateLimitType)
  // Past a window on extra usage the window is spent, whatever fraction the event leaves out.
  const utilization = info.utilization ?? (info.isUsingOverage ? 1 : undefined)
  if (!known || utilization === undefined || !Number.isFinite(utilization)) return null
  const [windowMinutes, scope] = known
  const window: UsageWindow = {
    usedPercent: utilization * 100,
    windowMinutes,
    resetsAt: info.resetsAt ? info.resetsAt * 1000 : null,
  }
  if (scope !== undefined) window.scope = scope
  // Billed past its plan: another account with room is worth offering (`AccountLimitOffer.because` "overage").
  if (info.isUsingOverage) window.overage = true
  return window
}

/** Where a Claude account dir keeps its state file. */
function identityDir(dir: string): string {
  // The default "dir" is ~/.claude but .claude.json sits beside it in the
  // home; captured accounts keep the same shape inside their own root.
  return join(dir, "..")
}

async function accountLogin(dir: string): Promise<Pick<HarnessAccount, "email" | "identity" | "portableIdentity">> {
  try {
    return parseClaudeLogin(await readFile(join(dir, ".claude.json"), "utf8"))
  } catch {
    return {}
  }
}

async function listAccounts(
  root: AccountRoot,
  selection: string | null
): Promise<HarnessAccount[]> {
  const accounts: HarnessAccount[] = []
  const home = join(homedir(), HOME)
  accounts.push({
    harness: "claude",
    name: "default",
    ...await accountLogin(identityDir(home)),
    dir: home,
    active: !selection,
    source: "cli",
    route: "native",
  })
  try {
    for (const name of await readdir(root.provider("claude"))) {
      if (name.startsWith(".")) continue
      const dir = root.dir("claude", name)
      if (loginPending(dir)) continue
      accounts.push({
        harness: "claude",
        name,
        ...await accountLogin(dir),
        dir,
        active: selection === name,
        source: "mako",
        route: "managed",
      })
    }
  } catch {
    // No Claude accounts added in Mako yet.
  }
  return accounts
}

/** Claude Code 2.1+ scopes its Keychain entry by the config dir it runs in. */
function scopedService(configDir: string): string {
  const suffix = createHash("sha256")
    .update(configDir.normalize("NFC"))
    .digest("hex")
    .slice(0, 8)
  return `Claude Code-credentials-${suffix}`
}

interface CredentialScope {
  dir: string
  service: string
  account: string
  scoped: boolean
}

interface CredentialSource {
  store: "keychain" | "file"
  contents: string
}

function credentialScope(env: NodeJS.ProcessEnv): CredentialScope {
  const configured = env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR
  const dir = (configured || join(homedir(), HOME)).normalize("NFC")
  const username = env.USER || userInfo().username
  return {
    dir,
    service: configured ? scopedService(dir) : "Claude Code-credentials",
    account: /^[a-zA-Z0-9._-]+$/.test(username) ? username : "claude-code-user",
    scoped: Boolean(configured),
  }
}

/**
 * Where Claude Code keeps the sign-in `env` runs on, for a login or logout made in a terminal (`SignInWatch`): its
 * Keychain item on a Mac, by the item's write date, and `.credentials.json` in the config folder elsewhere, by its
 * size and time. A token Claude Code renews in place moves them too, which reads the models once more.
 */
export const claudeSignInStores: SignInStores = {
  where: "Its Keychain item (`Claude Code-credentials`, or the config folder's own) on a Mac, by its write date, and `.credentials.json` in its config folder, by size and time.",
  async stamp(env) {
    const scope = credentialScope(env)
    return JSON.stringify([await keychainItemWrittenAt(scope.service, scope.account), await fileStamps([join(scope.dir, ".credentials.json")])])
  },
}

/** Follow native secure-storage precedence; a stale file must not shadow Keychain. */
async function readCredentialSource(scope: CredentialScope): Promise<CredentialSource | null> {
  const keychain = await readKeychain(scope.service, scope.account, "required")
  if (keychain !== null) return { store: "keychain", contents: keychain }
  try {
    return { store: "file", contents: await readFile(join(scope.dir, ".credentials.json"), "utf8") }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null
    throw error
  }
}

/**
 * Who the sign-in `env` reads is for, as `credentialRevision` compares it (`readCredentialSource`'s precedence). The
 * Keychain item costs a `security` process to read, so that read alone goes through `hold`, kept as the fingerprint
 * and never the tokens; the file read without one is read every time.
 */
async function signedInPrincipal(env: NodeJS.ProcessEnv, hold: CredentialHold): Promise<string> {
  const scope = credentialScope(env)
  const stored = await hold(`keychain\0${scope.service}\0${scope.account}`, async () => {
    const keychain = await readKeychain(scope.service, scope.account, "required")
    return keychain === null ? null : principalFingerprint(keychain, ClaudePrincipal)
  }, (fingerprint, readAt) => keychainUnchangedSince(scope.service, scope.account, fingerprint !== null, readAt))
  return stored ?? principalFingerprint(await readOptionalFile(join(scope.dir, ".credentials.json")), ClaudePrincipal)
}

async function readCredentials(env: NodeJS.ProcessEnv): Promise<string | null> {
  return (await readCredentialSource(credentialScope(env)))?.contents ?? null
}

interface ClaudeStoreMissing {
  store: "none"
  scoped: boolean
}

interface ClaudeStoreUnreadable {
  store: "unreadable"
  scoped: boolean
}

interface ClaudeStoreHeld {
  store: "keychain" | "file"
  scoped: boolean
  access: boolean
  refresh: "present" | "empty" | "missing"
  expiresAt?: string
  refreshExpiresAt?: string
  writtenAt?: string
}

/** The store native Claude reads for this environment, described without its secrets. */
export type ClaudeCredentialState = ClaudeStoreMissing | ClaudeStoreUnreadable | ClaudeStoreHeld

export async function claudeCredentialState(env: NodeJS.ProcessEnv): Promise<ClaudeCredentialState> {
  const scope = credentialScope(env)
  let source: CredentialSource | null
  try {
    source = await readCredentialSource(scope)
  } catch {
    return { store: "unreadable", scoped: scope.scoped }
  }
  if (!source) return { store: "none", scoped: scope.scoped }
  let oauth: Map<string, JsonValue> | null = null
  try { oauth = valueFields(jsonFields(source.contents).get("claudeAiOauth")) } catch { /* Unparseable reads as signed out. */ }
  const refresh = stringValue(oauth?.get("refreshToken"))
  const state: ClaudeStoreHeld = {
    store: source.store,
    scoped: scope.scoped,
    access: Boolean(stringValue(oauth?.get("accessToken"))),
    refresh: refresh === undefined ? "missing" : refresh ? "present" : "empty",
  }
  const instant = (key: string) => {
    const value = numberValue(oauth?.get(key))
    // Claude writes 0 when it clears a store.
    return value === undefined || value <= 0 ? undefined : new Date(value).toISOString()
  }
  const expiresAt = instant("expiresAt")
  const refreshExpiresAt = instant("refreshTokenExpiresAt")
  if (expiresAt) state.expiresAt = expiresAt
  if (refreshExpiresAt) state.refreshExpiresAt = refreshExpiresAt
  if (source.store === "keychain") {
    const writtenAt = await keychainWrittenAt(scope.service, scope.account)
    if (writtenAt) state.writtenAt = writtenAt
  }
  return state
}

/**
 * Capture the CLI's current login as a named account. Credentials are copied,
 * never invented; browser OAuth remains the CLI's job.
 */
async function captureAccount(root: AccountRoot, name: string): Promise<void> {
  const clean = cleanAccountName(name)
  const env = nativeEnv(process.env)
  const realHome = join(homedir(), HOME)
  await assertProfileSettings(realHome)
  const dir = root.dir("claude", clean)
  await mkdir(root.provider("claude"), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  let scopedLoginSaved = false

  try {
    // Sessions and skills remain in the one watched store for every account, linked before anything runs in it.
    await recordAccountHome(dir, realHome)
    await shareEntries(realHome, dir, CLAUDE_SHARED_ENTRIES)
    // Credentials are required — an account with no keys is nothing.
    let captured = false
    const credentials = await readCredentials(env)
    if (credentials) {
      if (!hasCredentials(credentials))
        throw new Error(
          "The Claude Code login is invalid. Sign in with the CLI and capture it again."
        )
      await publishFile(join(dir, ".credentials.json"), credentials, { mode: 0o600 })
      await chmod(join(dir, ".credentials.json"), 0o600)
      await writeKeychain(scopedService(dir), credentials)
      scopedLoginSaved = onMac()
      captured = true
    }

    // The CLI's onboarding/config state is copied, not linked: it embeds
    // account state and prevents first-time setup from running again.
    const config = join(homedir(), ".claude.json")
    if (existsSync(config)) await publishFile(join(dir, ".claude.json"), await readFile(config))

    if (!captured) {
      throw new Error(
        "No claude login found to capture — sign in with the CLI first"
      )
    }
  } catch (error) {
    if (scopedLoginSaved) await deleteKeychain(scopedService(dir))
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

/**
 * The runtime's own subscription sign-in: into an empty profile, or over the
 * expired login of one Mako keeps, which Claude replaces in place.
 */
async function prepareAccountLogin(root: AccountRoot, { name, renew }: AccountLoginTarget): Promise<AccountLoginLaunch> {
  const runtime = claudeRuntime()
  if (!runtime) throw new Error("Claude Code isn't installed. Install it, then sign in.")
  const command = (dir: string): AccountLoginLaunch => {
    const env = childProcessEnv(process.env)
    for (const key of [...AUTH_ENV, ...ROUTING_ENV]) delete env[key]
    env.CLAUDE_CONFIG_DIR = dir
    return {
      kind: "command",
      executable: runtime.executable,
      args: ["auth", "login", "--claudeai"],
      statusArgs: ["auth", "status"],
      env,
      paste: "code",
    }
  }
  if (renew) {
    const dir = await root.renewal("claude", name, "Claude Code")
    await shareEntries(await managedAccountHome(dir, join(homedir(), HOME), "projects"), dir, CLAUDE_SHARED_ENTRIES)
    return command(dir)
  }
  const home = join(homedir(), HOME)
  await assertProfileSettings(home)
  return root.started("claude", name, async (dir) => {
    await recordAccountHome(dir, home)
    await shareEntries(home, dir, CLAUDE_SHARED_ENTRIES)
    return command(dir)
  })
}

async function removeAccount(root: AccountRoot, name: string): Promise<AccountRemoval> {
  if (name === "default")
    throw new Error("The default account is the CLI's own login")
  const dir = root.dir("claude", name)
  await deleteKeychain(scopedService(dir))
  await rm(dir, { recursive: true, force: true })
  return {}
}

async function accountEnv(
  root: AccountRoot,
  selection: string | null,
  base: NodeJS.ProcessEnv
): Promise<NodeJS.ProcessEnv> {
  if (!selection) return nativeEnv(base)
  const env = nativeEnv(base)
  const dir = root.dir("claude", selection)
  if (!existsSync(dir))
    throw new Error(
      "The selected Claude Code account no longer exists. Choose another account in Settings → Agents."
    )
  env.CLAUDE_CONFIG_DIR = dir
  await shareEntries(await managedAccountHome(dir, join(homedir(), HOME), "projects"), dir, CLAUDE_SHARED_ENTRIES)
  const credentials = await readCredentials(env)
  if (!credentials || !hasCredentials(credentials))
    throw new HostFailureError("auth",
      "The selected Claude Code account is signed out. Sign in again in Settings → Agents."
    )
  if (!onWindows()) await assertProfileSettings(dir)
  return env
}

async function usageCredential(env: NodeJS.ProcessEnv): Promise<ClaudeCredential> {
  const raw = await readCredentials(env)
  try {
    return raw ? parseCredential(raw) : {}
  } catch {
    return {}
  }
}

// Claude takes its own refresh lock. A device export, a reset and a look at usage can all want the same start.
async function probeUsage(probes: UsageProbes, env: NodeJS.ProcessEnv, rejected?: string): Promise<AccountUsage | null> {
  const current = await usageCredential(env)
  if (!current.revision || !current.fingerprint || (rejected && current.accessToken !== rejected)) return null
  const pair = { revision: current.revision, fingerprint: current.fingerprint, expiresAt: current.expiresAt }
  return probes.nativeUsage(credentialScope(env).dir, pair, claim => claudeProbeUsage(childProcessEnv(env), parseClaudeUsage, claim),
    () => usageCredential(env))
}

/** Background reads never start Claude. Only a direct refusal warrants a probe on demand. */
async function usageForEnv(env: NodeJS.ProcessEnv, probes?: UsageProbes): Promise<AccountUsage> {
  let credential = await usageCredential(env)
  const token = credential.accessToken
  if (!token) return { status: "missing-credentials" }
  if (credential.fingerprint && credential.expiresAt && credential.expiresAt <= Date.now()) {
    const recovery = await probes?.signIn(credential.fingerprint)
    if (recovery) return recovery
  }
  let usage = await claudeOAuthUsage(token, "Claude Code")
  if (usage.status === "stale-token" && probes) {
    const reading = credential.revision ? await probeUsage(probes, env, token) : null
    // Startup can rotate the pair even when the experimental control request fails or reports no limits.
    credential = await usageCredential(env)
    if (!credential.accessToken) return { status: "missing-credentials" }
    if (reading?.status === "ok") usage = reading
    else if (credential.accessToken !== token) usage = await claudeOAuthUsage(credential.accessToken, "Claude Code")
    if (usage.status === "stale-token") {
      if (!credential.fingerprint) return { status: "missing-credentials" }
      return await probes.signIn(credential.fingerprint) ?? usage
    }
  }
  return usage.plan === undefined && credential.plan !== undefined
    ? { ...usage, plan: credential.plan }
    : usage
}

/** Claude's usage API for any Claude subscription token, OpenCode's included. */
export async function claudeOAuthUsage(
  token: string,
  harnessLabel: string
): Promise<AccountUsage> {
  try {
    // `cedar_ember=1` asks for the account's resets beside its limits, as Claude Code's own `/usage` does.
    const response = await hostFetch("https://api.anthropic.com/api/oauth/usage?cedar_ember=1", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code/2.1.0",
      },
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status === 401) {
      // Claude rotates the token itself; this is a wait, not a failure.
      return {
        status: "stale-token",
        detail: `Usage returns after this account’s next ${harnessLabel} run`,
      }
    }
    if (!response.ok)
      return { status: "error", detail: `HTTP ${response.status}` }
    return parseClaudeUsage(await response.text())
  } catch (error) {
    return {
      status: "error",
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Claim one of the account's resets: `credit`, a grant its reading listed, else the first it lists now. The sign-in
 * Claude stores is used as its usage read uses it; one Claude has let lapse is refreshed by a short Claude start, as
 * that read does, and the claim is sent once more with the same attempt.
 */
async function useResetCredit(root: AccountRoot, probes: UsageProbes, name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome> {
  const env = accountBase(root, name)
  const organization = stringValue(valueFields(jsonFields(await readOptionalFile(claudeState(env)) ?? "{}").get("oauthAccount"))?.get("organizationUuid"))
  if (!organization) throw new Error("Claude Code's sign-in names no organization. Sign in to this account again in Settings → Agents.")
  const grant = credit ?? await firstGrant(env, probes)
  if (!grant) return "no-credit"
  const token = async () => {
    const raw = await readCredentials(env)
    const value = raw ? parseCredential(raw).accessToken : undefined
    if (!value) throw new Error("This Claude Code account is signed out. Sign in again in Settings → Agents.")
    return value
  }
  try {
    return await claimClaudeReset(await token(), organization, grant, attempt)
  } catch (error) {
    if (!(error instanceof ClaudeResetSignedOut)) throw error
    // Claude rotates its token itself: a short start refreshes the stored one, and the claim goes again.
    await probeUsage(probes, env)
    try {
      return await claimClaudeReset(await token(), organization, grant, attempt)
    } catch (again) {
      if (again instanceof ClaudeResetSignedOut) throw new Error("Claude didn't accept this account's sign-in. Sign in again in Settings → Agents.", { cause: again })
      throw again
    }
  }
}

/** The reset a claim with none chosen spends: the first kind the account's reading offers. */
async function firstGrant(env: NodeJS.ProcessEnv, probes: UsageProbes): Promise<string | undefined> {
  const usage = await usageForEnv(env, probes)
  return usage.status === "ok" ? usage.resetCredits?.options?.[0]?.id : undefined
}

function accountBase(root: AccountRoot, name: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = nativeEnv(base)
  if (name !== "default") env.CLAUDE_CONFIG_DIR = root.dir("claude", name)
  return env
}

function claudeState(env: NodeJS.ProcessEnv): string {
  return env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(homedir(), ".claude.json")
}

const ClaudeOauthSchema = z.lazy(() => z.object({ accessToken: z.string().min(1) }).catchall(z.json()))
const ClaudeAccountSchema = z.lazy(() => z.object({ emailAddress: z.string().optional() }).catchall(z.json()))
const ClaudeCredentialsSchema = z.lazy(() => z.object({ claudeAiOauth: ClaudeOauthSchema }))
const ClaudeStateSchema = z.lazy(() => z.object({ oauthAccount: ClaudeAccountSchema }))
const DeviceAccess = z.lazy(() => z.object({
  oauth: z.object({
    accessToken: z.string().regex(/^[^\s\0]+$/),
    expiresAt: z.number().positive().optional(),
    scopes: z.array(z.string()).optional(),
    subscriptionType: z.string().nullish(),
    rateLimitTier: z.string().nullish(),
  }),
  account: z.object({
    accountUuid: z.string().min(1).optional(),
    emailAddress: z.string().min(1).optional(),
    organizationUuid: z.string().min(1).optional(),
  }),
}))

const ClaudeSignInSchema = z.lazy(() => z.object({ oauth: ClaudeOauthSchema, account: ClaudeAccountSchema.nullish() }))

/**
 * Claude's subscription sign-in, without the refresh token or the MCP
 * servers' tokens kept beside it; who signed in comes from Claude's state
 * file. On Linux Claude reads `~/.claude/.credentials.json`.
 */
async function readSignIn(env: NodeJS.ProcessEnv) {
  const raw = await readCredentials(env)
  if (!raw) return null
  const credentials = ClaudeCredentialsSchema.safeParse(JSON.parse(raw))
  if (!credentials.success) return null
  const state = await readOptionalFile(claudeState(env))
  const parsedState = state === null ? null : ClaudeStateSchema.safeParse(JSON.parse(state))
  return { oauth: credentials.data.claudeAiOauth, account: parsedState?.success ? parsedState.data.oauthAccount : null }
}

/** What the mirror reads of Claude's sign-in shape, `{ oauth, account }`: its refresh token and who it is. */
const ClaudeChainTokenSchema = z.lazy(() => z.object({ oauth: z.object({ refreshToken: z.string().min(1) }).loose() }).loose())
const ClaudeChainAccountSchema = z.lazy(() => z.object({ account: z.object({ accountUuid: z.string().min(1).optional(), emailAddress: z.string().min(1).optional() }).loose() }).loose())

/** The refresh token in Claude's sign-in shape; Claude writes it empty when it gives up. */
function claudeRefreshToken(payload: Record<string, JsonValue>): string | null {
  const parsed = ClaudeChainTokenSchema.safeParse(payload)
  return parsed.success ? parsed.data.oauth.refreshToken : null
}

/**
 * Claude's own store, written as Claude writes it: under its refresh lock, so no refresh of its own is in flight,
 * and its storage lock, read again and changed in place, every other field kept (MCP servers' tokens share the item).
 * Claude refreshes only under that lock and reads the store again once it has it: one that finds it held waits a few
 * seconds, refreshes nothing, and runs on a newer pair it finds there afterwards (Claude Code 2.1.283).
 */
const claudeMirror: CloudSignInMirror = {
  token: claudeRefreshToken,
  principal(payload) {
    const parsed = ClaudeChainAccountSchema.safeParse(payload)
    return parsed.success ? (parsed.data.account.accountUuid ?? parsed.data.account.emailAddress ?? null) : null
  },
  async hold(env, work, waitMs) {
    const scope = credentialScope(env)
    await mkdir(scope.dir, { recursive: true, mode: 0o700 })
    return withFolderLock(join(scope.dir, ".oauth_refresh.lock"), 60_000, work, waitMs)
  },
  async write(env, chain, expected, held) {
    const oauth = objectValue(chain.payload.oauth)
    if (!oauth || !claudeRefreshToken(chain.payload)) throw new Error("Claude's sign-in from Mako Cloud has no refresh token")
    const scope = credentialScope(env)
    await mkdir(scope.dir, { recursive: true, mode: 0o700 })
    const refreshing = (work: () => Promise<boolean>) => (held ? work() : withFolderLock(join(scope.dir, ".oauth_refresh.lock"), 60_000, work))
    const written = await refreshing(async () =>
      (await withFolderLock(join(scope.dir, ".storage-write.lock"), 15_000, async () => {
        const source = await readCredentialSource(scope)
        const current = source ? (objectValue(JSON.parse(source.contents)) ?? {}) : {}
        const held = claudeRefreshToken({ oauth: current.claudeAiOauth ?? null })
        if ((held ? chainFingerprint(held) : null) !== expected) return false
        const next = JSON.stringify({ ...current, claudeAiOauth: { ...objectValue(current.claudeAiOauth), ...oauth } })
        // Claude reads the Keychain first and its file only without one, so the pair goes where it will be read.
        if (onMac() && source?.store !== "file") await writeKeychain(scope.service, next, scope.account)
        else await replaceFile(join(scope.dir, ".credentials.json"), next)
        return true
      })) ?? false)
    return written ?? false
  },
}

/** A device copy can run Claude, but only its source renews the login. Preserve unrelated Keychain entries. */
async function writeDeviceAccess(env: NodeJS.ProcessEnv, oauth: JsonValue | undefined): Promise<void> {
  const scope = credentialScope(env)
  const source = await readCredentialSource(scope)
  const existing = source ? objectValue(JSON.parse(source.contents)) : {}
  if (!existing || claudeRefreshToken({ oauth: existing.claudeAiOauth ?? null })) throw new Error("Claude's sign-in changed.")
  const next = JSON.stringify({ ...existing, claudeAiOauth: oauth })
  if (onMac() && source?.store !== "file") await writeKeychain(scope.service, next, scope.account)
  else await replaceFile(join(scope.dir, ".credentials.json"), next)
}

export const claudeCloudSignIn: CloudSignInCapability = {
  mirror: claudeMirror,
  async export(env) {
    const signIn = await readSignIn(env)
    if (!signIn) return null
    const { oauth, account } = signIn
    return {
      label: account?.emailAddress ?? null,
      expiresAt: instant(oauth.expiresAt),
      payload: { oauth: without(oauth, "refreshToken", "refreshTokenExpiresAt"), account },
    }
  },
  async chain(env) {
    const signIn = await readSignIn(env)
    if (!signIn) return null
    return { label: signIn.account?.emailAddress ?? null, payload: { oauth: signIn.oauth, account: signIn.account } }
  },
  remove: (place) => removeSecret(place, join(HOME, ".credentials.json")),
  async install(payload, place) {
    const signIn = ClaudeSignInSchema.safeParse(payload)
    if (!signIn.success) throw new Error("Claude's sign-in has no access token")
    const { oauth, account } = signIn.data
    await placeSecret(place, join(HOME, ".credentials.json"), JSON.stringify({ claudeAiOauth: oauth }))
    // A first run asks for a theme and a sign-in; a machine has nobody to answer, so it's told both are done.
    await changeJsonFile(place, ".claude.json", (current) => {
      const onboarded = { ...current, hasCompletedOnboarding: true }
      return account ? { ...onboarded, oauthAccount: account } : onboarded
    })
  },
}

/** Claude Code's accounts: its own login, and those Mako keeps in `root`. */
export function claudeAccountCapability(root: AccountRoot): SelectableAccountCapability {
  const probes = new UsageProbes("claude", root)
  return {
    provider: "claude",
    mode: "selectable",
    nativeLogin: true,
    label: "Claude Code",
    keyName: "Anthropic API key",
    keyModels: { url: "https://api.anthropic.com/v1", auth: "anthropic" },
    loginCommand: "claude auth login",
    listAccounts: (selection) => listAccounts(root, selection),
    captureAccount: (name) => captureAccount(root, name),
    prepareAccountLogin: (target) => prepareAccountLogin(root, target),
    removeAccount: (name) => removeAccount(root, name),
    accountEnv: (selection, base) => accountEnv(root, selection, base),
    selectedAccount: (selection, env) =>
      ({ name: selection ?? "default", dir: defaultHome(env) }),
    accountUsage: (name) => usageForEnv(accountBase(root, name), probes),
    usageProbes: probes,
    renewal: {
      leadMs: 5 * 60_000,
      async inspect(name) {
        const { expiresAt, revision, fingerprint } = await usageCredential(accountBase(root, name))
        return expiresAt && revision && fingerprint ? { expiresAt, revision, fingerprint } : null
      },
    },
    refreshForExport: async (name) => { await probeUsage(probes, accountBase(root, name)) },
    useResetCredit: (name, attempt, credit) => useResetCredit(root, probes, name, attempt, credit),
    usedElsewhere: {
      everyMs: 5 * 60_000,
      reason: localWords("Claude on the web, the desktop app and the phone spend the same plan limits and leave nothing on this Mac."),
      read: (name) => usageForEnv(accountBase(root, name)),
    },
    deviceAccounts: {
      read: name => claudeCloudSignIn.export(accountBase(root, name)),
      identity(payload) {
        const signIn = DeviceAccess.safeParse(payload)
        const principal = claudeMirror.principal(payload)
        if (!signIn.success || !principal || claudeRefreshToken(payload)) return null
        const organization = stringValue(signIn.data.account?.organizationUuid)
        return { kind: "chain", principal: JSON.stringify([organization, principal]), ...claudeIdentity(signIn.data.account?.accountUuid, organization), payload: signIn.data, expiresAt: instant(signIn.data.oauth.expiresAt) }
      },
      offlineEligible(payload) {
        const account = DeviceAccess.safeParse(payload).data?.account
        return !!account?.accountUuid?.trim() && !!account.organizationUuid?.trim()
      },
      async writeAccess(name, expected, next) {
        if (!await writableSource(root, "claude", name)) return false
        const scope = credentialScope(accountBase(root, name))
        const replacement = this.identity(next.payload)
        if (replacement?.kind !== "chain") return false
        return await withFolderLock(join(scope.dir, ".oauth_refresh.lock"), 60_000, async () =>
          await withFolderLock(join(scope.dir, ".storage-write.lock"), 15_000, async () => {
            const env = accountBase(root, name)
            const source = await readCredentialSource(scope)
            if (!source) return false
            const current = objectValue(JSON.parse(source.contents))
            const oauth = objectValue(current?.claudeAiOauth)
            const state = await readOptionalFile(claudeState(env))
            const account = state && ClaudeStateSchema.safeParse(JSON.parse(state)).data?.oauthAccount
            if (!oauth || !account || !isDeepStrictEqual({ oauth, account }, expected.payload)) return false
            const owner = this.identity({ oauth: without(oauth, "refreshToken", "refreshTokenExpiresAt"), account })
            if (owner?.principal !== replacement.principal) return false
            const saved = JSON.stringify({ ...current, claudeAiOauth: replacement.payload.oauth })
            if (source.store === "file") await replaceFile(join(scope.dir, ".credentials.json"), saved)
            else await writeKeychain(scope.service, saved, scope.account)
            return true
          }) ?? false) ?? false
      },
      create: (name, signIn) => root.imported("claude", name, async dir => {
        const env = accountBase(root, name)
        // A scoped Keychain item can outlive its folder. Never take it over.
        if (await readCredentials(env) !== null) throw new Error("Claude already has a sign-in here.")
        await recordAccountHome(dir, join(homedir(), HOME))
        await replaceFile(join(dir, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: signIn.payload.account }))
        await writeDeviceAccess(env, signIn.payload.oauth)
      }),
      access: payload => payload.oauth,
      update: (name, signIn) => writeDeviceAccess(accountBase(root, name), signIn.payload.oauth),
    },
    cloudSignIn: claudeCloudSignIn,
    credentialRevision: async (name, base = process.env, hold = unheld, confirm) => {
      const env = accountBase(root, name, base)
      const state = await readOptionalFile(claudeState(env))
      confirm?.(state ? parseClaudeLogin(state).portableIdentity : undefined)
      return credentialFingerprint([defaultHome(env), env.USER ?? null,
        await signedInPrincipal(env, hold),
        // A first startup creates non-auth state; absent identity and an empty projection are the same principal.
        principalFingerprint(state ?? "{}", ClaudeAccount),
        // Not the preferences Claude Code writes there itself: a theme written by a CLI run by hand had refused every
        // live session's next prompt as another account. An absent file and an empty one are the same sign-in.
        principalFingerprint(await revisionSettings(env) ?? "{}", ClaudeSettingsSignIn)])
    },
  }
}

/**
 * Claude rewrites its OAuth tokens and their expiry on every refresh, and keeps
 * MCP servers' tokens beside them; who signed in is in its state file.
 */
const ClaudePrincipal = z.lazy(() => z.object({
  claudeAiOauth: z.object({ subscriptionType: z.string().nullable().optional(), scopes: z.array(z.string()).optional() }).optional(),
}))
/**
 * The preferences written to Claude Code's settings by its own commands and first start (`/theme`, `/model`, `/effort`,
 * `/output-style`, `/statusline`, `/hooks`, `/plugin`, `/permissions`, `/config`, the bypass-permissions prompt) and by
 * Mako's hook editor. None chooses who it signs in as or where its requests go. Everything else counts, `env` whole:
 * the env keys, helpers, login policy and gateway settings that do are many, and a key a later Claude Code adds still
 * counts.
 */
const CLAUDE_PREFERENCES = new Set([
  "theme", "model", "effortLevel", "outputStyle", "alwaysThinkingEnabled", "autoUpdatesChannel", "statusLine", "hooks",
  "enabledPlugins", "extraKnownMarketplaces", "pluginConfigs", "permissions", "autoMode",
  "skipDangerousModePermissionPrompt", "spinnerTipsEnabled", "feedbackSurveyState", "agentPushNotifEnabled",
  "awaySummaryEnabled", "preferredNotifChannel", "tui",
])
/** A rewrite that only reorders keys is the same settings. */
function sortedKeys(value: JsonValue): JsonValue {
  const fields = valueFields(value)
  if (!fields) return value
  return Object.fromEntries([...fields].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, each]) => [key, sortedKeys(each)]))
}
const ClaudeSettingsSignIn = z.lazy(() => z.record(z.string(), z.json())
  .transform((settings) => sortedKeys(Object.fromEntries(Object.entries(settings).filter(([key]) => !CLAUDE_PREFERENCES.has(key))))))
const ClaudeAccount = z.lazy(() => z.object({
  oauthAccount: z.object({ accountUuid: z.string().optional(), organizationUuid: z.string().optional() }).optional(),
}))

/** An explicit Anthropic key uses Claude Code's public API endpoint. */
export async function claudeKeyEnvironment(key: string, base: NodeJS.ProcessEnv, dir: string): Promise<NodeJS.ProcessEnv> {
  const env = nativeEnv(base)
  const home = defaultHome(env)
  await assertProfileSettings(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await shareEntries(home, dir, CLAUDE_SHARED_ENTRIES)
  return { ...env, CLAUDE_CONFIG_DIR: dir, ANTHROPIC_API_KEY: key, ANTHROPIC_BASE_URL: "https://api.anthropic.com" }
}
