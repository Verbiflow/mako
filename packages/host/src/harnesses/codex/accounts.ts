import { isDeepStrictEqual } from "node:util"
import { writableSource } from "../device-accounts.js"
import { ProbeDeferred, UsageProbes } from "../usage-probes.js"
import { isApiKeyAccount } from "../api-key-accounts.js"
import { HostFailureError } from "../../contracts/provider-failure.js"
import { z } from "zod"
import { existsSync } from "node:fs"
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  symlink,
} from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { apiKeyLabel, type AccountRemoval, type AccountUsage, type HarnessAccount, type ResetCreditOutcome } from "../../contracts/accounts.js"
import {
  KeyTokens,
  credentialFingerprint,
  loginPending,
  principalFingerprint,
  portableIdentity,
  clearLoginPending,
  markLoginPending,
  managedAccountHome,
  recordAccountHome,
  cleanAccountName,
  ensureSharedLinks,
  jsonFields,
  jwtClaims,
  type JwtClaims,
  stringValue,
  valueFields,
  writeKeychain,
  readKeychain,
  keychainUnchangedSince,
  type AccountRoot,
} from "../accounts-common.js"
import { unheld, type CredentialHold } from "../credential-revisions.js"
import { onWindows } from "../../base/platform.js"
import { removeWindowsAccount, shareWindowsStores } from "./windows-stores.js"
import { childProcessEnv } from "../../base/child-environment.js"
import { publishFile, publisherFile } from "../../base/published-files.js"
import type { JsonValue } from "../../contracts/json.js"
import type { AccountLoginLaunch, AccountLoginTarget, SelectableAccountCapability } from "../account-capability.js"
import { chatGptUsage, CODE_REVIEW_SCOPE } from "../chatgpt-usage.js"
import { chainFingerprint, jwtExpiry, objectValue, placeSecret, removeSecret, replaceFile, withFolderLock, WITHHELD, type CloudSignInCapability, type CloudSignInMirror } from "../cloud-sign-in.js"
import { runDiscovery, withDiscoveryRpc } from "../profile-transport.js"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { resolveCodexExecutable, type CodexExecutables } from "./executable.js"
import { parseCodexRateLimits, parseResetOutcome } from "./rate-limits.js"
import { codexCredentialStore, codexModelProvider, managedCodexConfig, readCodexCredentials } from "./credentials.js"

/** Env vars that would override file credentials and cross accounts: keys, Codex 0.174.0's access token and workload identity. */
const AUTH_ENV = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_IDENTITY_TOKEN_FILE", "OPENAI_IDENTITY_TOKEN_SOURCE"]
const ROUTING_ENV = ["OPENAI_BASE_URL"]
function nativeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base }
  for (const key of [...AUTH_ENV, ...ROUTING_ENV, "CODEX_HOME"]) delete env[key]
  return env
}

/** Settings and stores retain their origin; auth and its storage policy stay private. */
const HOME = ".codex"
const CODEX_KEY_NAME = "OpenAI API key"
export function codexHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CODEX_HOME || join(homedir(), HOME)
}
function hasCredentials(contents: string): boolean {
  try {
    const fields = jsonFields(contents)
    return Boolean(
      stringValue(fields.get("OPENAI_API_KEY")) ||
      parseCodexAuth(contents).accessToken
    )
  } catch {
    return false
  }
}

/** An account's own entries in its Codex home; every other entry links to the real home. */
function isPrivateEntry(name: string): boolean {
  return (
    name.startsWith("auth.json") ||
    publisherFile(name) ||
    [".mako-account.json", "config.toml", "models_cache.json", "log", "memories", "tmp"].includes(name)
  )
}
/**
 * Codex creates these on first use, which inside an account would split them
 * from the watched store: an archive would move its rollout out of Mako's
 * sight and a rename would land in the account's own log.
 */
const SHARED_DIRECTORIES = ["sessions", "archived_sessions", "thread-writer-locks", "mcp-oauth-locks", "skills"]
/**
 * The databases Codex keeps beside its sessions on its tested build (0.173.0): which threads it has and their names,
 * goals and queues, their history, memories and logs. Each is made in the person's home before an account's Codex
 * could make one of its own, so every account reads and writes the one; a resume under another account finds the
 * thread's goal, queue and name where it left them. SQLite opens an empty file as a new database, and follows the
 * link to keep its journal beside the one file.
 */
const SHARED_STORES = ["state_5.sqlite", "goals_1.sqlite", "queue_1.sqlite", "thread_history_1.sqlite", "memories_1.sqlite", "logs_2.sqlite"]
const SQLITE_COMPANIONS = ["-wal", "-shm"]
/**
 * Where Codex keeps one writer per thread: a file lock per thread, which a second process resuming the thread finds
 * held ("already has an active writer"). An account with a folder of its own here wouldn't see another account's
 * lock, and two accounts would write one rollout at once (0.173.0, `scripts/prove-codex-account-switch.ts`).
 */
const WRITER_LOCKS = "thread-writer-locks"
const NAME_LOG = "session_index.jsonl"

/** Links an account's Codex home to the real one, adopting what it archived or named on its own. */
async function shareHome(realHome: string, dir: string): Promise<void> {
  await Promise.all(
    SHARED_DIRECTORIES.map((name) =>
      mkdir(join(realHome, name), { recursive: true })
    )
  )
  if (onWindows()) return shareWindowsStores(realHome, dir, SHARED_DIRECTORIES, NAME_LOG, mergeNames)
  await appendFile(join(realHome, NAME_LOG), "")
  await adoptStores(realHome, dir)
  for (const store of SHARED_STORES)
    if (!existsSync(join(realHome, store))) await publishFile(join(realHome, store), "", { mode: 0o600, exclusive: true, foreignFolder: true }).catch(() => undefined)
  await shareWriterLocks(dir)
  await adoptArchive(realHome, dir)
  await adoptNameLog(realHome, dir)
  const entries = await readdir(realHome)
  await ensureSharedLinks(
    realHome,
    dir,
    entries.filter((name) => !isPrivateEntry(name))
  )
}

/**
 * A database an account's Codex made of its own while the person's home had none (before these were made there
 * first, or one a newer Codex adds) moves there with its journal, and is linked: the next account to run finds it.
 * One the person's home has too stays the account's own; the two can't be merged.
 */
async function adoptStores(realHome: string, dir: string): Promise<void> {
  for (const name of await readdir(dir).catch((): string[] => [])) {
    if (!name.endsWith(".sqlite") || isPrivateEntry(name)) continue
    const own = join(dir, name)
    if (!(await lstat(own).catch(() => null))?.isFile() || existsSync(join(realHome, name))) continue
    for (const suffix of SQLITE_COMPANIONS)
      if ((await lstat(own + suffix).catch(() => null))?.isFile()) await rename(own + suffix, join(realHome, name + suffix))
    await rename(own, join(realHome, name))
  }
}

/**
 * An account that made its own writer locks before they were shared gives them up for the shared folder: a lock held
 * there stays held by the process that holds it, which keeps its file open, until it ends.
 */
async function shareWriterLocks(dir: string): Promise<void> {
  const own = join(dir, WRITER_LOCKS)
  if (!(await lstat(own).catch(() => null))?.isDirectory()) return
  const aside = join(dir, `${WRITER_LOCKS}.before-shared`)
  await rm(aside, { recursive: true, force: true })
  await rename(own, aside)
}

/** A rollout archived while the account's own folder stood keeps it until the next launch. */
async function adoptArchive(realHome: string, dir: string): Promise<void> {
  const own = join(dir, "archived_sessions")
  if (!(await lstat(own).catch(() => null))?.isDirectory()) return
  const shared = join(realHome, "archived_sessions")
  for (const name of await readdir(own)) {
    if (!existsSync(join(shared, name)))
      await rename(join(own, name), join(shared, name))
  }
  await rmdir(own).catch(() => {})
}

/** Appends only the names the real log lacks or holds older, so adopting twice adds nothing. */
async function adoptNameLog(realHome: string, dir: string): Promise<void> {
  const own = join(dir, NAME_LOG)
  if (!(await lstat(own).catch(() => null))?.isFile()) return
  const shared = join(realHome, NAME_LOG)
  await mergeNames(own, shared)
  const link = `${own}.link`
  await rm(link, { force: true })
  await symlink(shared, link)
  await rename(link, own)
}

async function mergeNames(own: string, shared: string): Promise<void> {
  const named = (line: string) => {
    try {
      const fields = jsonFields(line)
      const id = stringValue(fields.get("id"))
      const at = Date.parse(stringValue(fields.get("updated_at")) ?? "")
      return id && !Number.isNaN(at) ? { id, at } : undefined
    } catch {
      return undefined
    }
  }
  const latest = new Map<string, number>()
  const contents = await readFile(shared, "utf8")
  for (const line of contents.split("\n")) {
    const entry = named(line)
    if (entry && entry.at > (latest.get(entry.id) ?? -Infinity))
      latest.set(entry.id, entry.at)
  }
  const newer = new Map<string, string>()
  for (const line of (await readFile(own, "utf8")).split("\n")) {
    const entry = named(line)
    if (entry && entry.at > (latest.get(entry.id) ?? -Infinity)) {
      latest.set(entry.id, entry.at)
      newer.set(entry.id, line)
    }
  }
  if (newer.size) {
    const separator = contents && !contents.endsWith("\n") ? "\n" : ""
    await appendFile(shared, separator + [...newer.values()].join("\n") + "\n")
  }
}

interface CodexAuth {
  revision?: string
  fingerprint?: string
  idToken?: string
  accessToken?: string
  accountId?: string
}

function parseCodexAuthValue(value: JsonValue | undefined): CodexAuth {
  const tokens = valueFields(valueFields(value)?.get("tokens"))
  if (!tokens) return {}
  const idToken = stringValue(tokens.get("id_token"))
  const accessToken = stringValue(tokens.get("access_token"))
  const accountId = stringValue(tokens.get("account_id"))
  const auth: CodexAuth = {}
  const refresh = stringValue(tokens.get("refresh_token"))
  const fields = valueFields(value)
  const mode = fields?.get("auth_mode")
  if (refresh && accessToken && !fields?.get("OPENAI_API_KEY") && (!mode || mode === "chatgpt")) {
    auth.revision = credentialFingerprint([accessToken, refresh])
    auth.fingerprint = chainFingerprint(refresh)
  }
  if (idToken !== undefined) auth.idToken = idToken
  if (accessToken !== undefined) auth.accessToken = accessToken
  if (accountId !== undefined) auth.accountId = accountId
  return auth
}

function parseCodexAuth(contents: string): CodexAuth {
  const value: JsonValue = JSON.parse(contents)
  return parseCodexAuthValue(value)
}

function portablePrincipal(accountId: string | undefined, id: JwtClaims, access: JwtClaims) {
  // A team has many users. A workspace alone can never identify a pinned login.
  const workspace = accountId ?? id.workspace ?? access.workspace
  const user = access.userId ?? id.userId ?? access.subject ?? id.subject
  if (!workspace?.trim() || !user?.trim() || id.ambiguous || access.ambiguous
    || [access.workspace, id.workspace].some(value => value && value !== workspace)
    || (access.userId && id.userId && access.userId !== id.userId)
    || (access.subject && id.subject && access.subject !== id.subject)) return null
  return { workspace, user }
}

/**
 * A login's email, workspace and key label, read from its credentials; signed out when there are none to read and its
 * sessions need OpenAI's (the config names no other provider, and no key is in the environment). Codex lists its
 * models whatever its login, so this is what says it can't run.
 */
async function accountLogin(dir: string): Promise<Pick<HarnessAccount, "email" | "identity" | "portableIdentity" | "label" | "signedOut">> {
  try {
    const credentials = await readCodexCredentials(dir)
    // A key in the host's environment doesn't sign it in: no session gets it (`nativeEnv`).
    if (credentials === null && (await codexModelProvider(dir)) === "openai") return { signedOut: true }
    const auth = credentials ? parseCodexAuth(credentials) : {}
    const claims = jwtClaims(auth.idToken)
    const access = jwtClaims(auth.accessToken)
    const principal = auth.accessToken && portablePrincipal(auth.accountId, claims, access)
    const workspace = auth.accountId ?? claims.workspace ?? access.workspace ?? claims.accountId
    const user = access.userId ?? claims.userId ?? access.subject ?? claims.subject
    const key = credentials && !auth.accessToken ? stringValue(jsonFields(credentials).get("OPENAI_API_KEY")) : undefined
    return {
      ...(claims.email !== undefined && { email: claims.email }),
      ...(principal && { portableIdentity: portableIdentity("codex", principal.user, principal.workspace) }),
      ...(workspace !== undefined && { identity: user ? "chatgpt:" + JSON.stringify([workspace, user]) : `chatgpt:${workspace}` }),
      ...(key && { label: apiKeyLabel(CODEX_KEY_NAME, key) }),
    }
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
    harness: "codex",
    name: "default",
    ...await accountLogin(home),
    dir: home,
    active: !selection,
    source: "cli",
    route: "native",
  })
  try {
    for (const name of await readdir(root.provider("codex"))) {
      if (name.startsWith(".")) continue
      const dir = root.dir("codex", name)
      if (loginPending(dir)) continue
      accounts.push({
        harness: "codex",
        name,
        ...await accountLogin(dir),
        ...(isApiKeyAccount(name) && { authType: "api" as const }),
        dir,
        active: selection === name,
        source: "mako",
        route: "managed",
      })
    }
  } catch {
    // No Codex accounts added in Mako yet.
  }
  return accounts
}

/**
 * Capture the CLI's current login as a named account. Credentials are copied,
 * never invented; browser OAuth remains the CLI's job.
 */
async function captureAccount(root: AccountRoot, name: string): Promise<void> {
  const clean = cleanAccountName(name)
  const realHome = join(homedir(), HOME)
  const dir = root.dir("codex", clean)
  await mkdir(root.provider("codex"), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })

  try {
    // Credentials are required — an account with no keys is nothing.
    const credentials = await readCodexCredentials(realHome)
    if (!credentials) {
      throw new Error(
        "No codex login found to capture — sign in with the CLI first"
      )
    }
    if (!hasCredentials(credentials))
      throw new Error(
        "The Codex login is missing or invalid. Sign in with the CLI and capture it again."
      )
    await publishFile(join(dir, "auth.json"), credentials, { mode: 0o600 })
    await chmod(join(dir, "auth.json"), 0o600)

    // Sessions, archives and names remain in the one watched store for every account.
    await recordAccountHome(dir, realHome)
    await managedCodexConfig(realHome, dir, Boolean(parseCodexAuth(credentials).accessToken))
    await shareHome(realHome, dir)
  } catch (error) {
    await rm(dir, { recursive: true, force: true })
    throw error
  }
}

/**
 * Where a sign-in for `name` runs: a throwaway Codex home beside the accounts, never listed (its name starts with a
 * dot), linked to nothing and keeping its sign-in in its own file. `codex login` there can't reach the person's
 * `~/.codex` or the account's linked entries; only its `auth.json` is taken, once it has signed in
 * (`landLogin`).
 */
function loginHome(root: AccountRoot, name: string): string {
  root.dir("codex", name)
  return join(root.provider("codex"), `.login-${name}`)
}

/** A fresh throwaway home for `name`'s sign-in, configured from `sourceHome` with the file store. */
async function stageLogin(root: AccountRoot, name: string, sourceHome: string, oauth: true | "openai-key"): Promise<string> {
  const staging = loginHome(root, name)
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true, mode: 0o700 })
  await managedCodexConfig(sourceHome, staging, oauth)
  return staging
}

/**
 * Takes the sign-in a throwaway home holds into the account, and removes the throwaway. Throws while Codex hasn't
 * written one there. Once landed, landing again changes nothing.
 */
async function landLogin(root: AccountRoot, name: string): Promise<void> {
  const staging = loginHome(root, name)
  const dir = root.dir("codex", name)
  const credentials = await readFile(join(staging, "auth.json"), "utf8").catch(() => null)
  if (credentials === null && !existsSync(staging) && existsSync(join(dir, "auth.json"))) return
  if (credentials === null || !hasCredentials(credentials)) throw new Error("Codex hasn't finished signing in yet.")
  await publishFile(join(dir, "auth.json"), credentials, { mode: 0o600 })
  await chmod(join(dir, "auth.json"), 0o600)
  await rm(staging, { recursive: true, force: true })
}

/**
 * Codex's ChatGPT sign-in for a profile: a new empty one, or one Mako keeps whose login expired. Either way the CLI
 * signs in inside a throwaway home (`loginHome`), so a sign-in that never finishes leaves the account as it was and
 * the person's own login untouched; `confirmAccountLogin` takes its `auth.json` into the account.
 */
async function prepareAccountLogin(root: AccountRoot, { name, renew }: AccountLoginTarget): Promise<AccountLoginLaunch> {
  const executable = await resolveCodexExecutable()
  if (!executable) throw new Error("Codex isn't installed. Install it, then sign in.")
  const command = (staging: string): AccountLoginLaunch => {
    const env = childProcessEnv(process.env)
    for (const key of [...AUTH_ENV, ...ROUTING_ENV]) delete env[key]
    env.CODEX_HOME = staging
    return { kind: "command", executable, args: ["login"], statusArgs: ["login", "status"], env }
  }
  if (renew) {
    const dir = await root.renewal("codex", name, "Codex")
    return command(await stageLogin(root, name, await managedAccountHome(dir, join(homedir(), HOME), "sessions"), true))
  }
  const home = join(homedir(), HOME)
  return root.started("codex", name, async (dir) => {
    try {
      await recordAccountHome(dir, home)
      await managedCodexConfig(home, dir, true)
      await shareHome(home, dir)
      return command(await stageLogin(root, name, home, true))
    } catch (error) {
      await rm(loginHome(root, name), { recursive: true, force: true })
      throw error
    }
  })
}

async function removeAccount(root: AccountRoot, name: string): Promise<AccountRemoval> {
  if (name === "default")
    throw new Error("The default account is the CLI's own login")
  const dir = root.dir("codex", name)
  if (onWindows()) await removeWindowsAccount(await managedAccountHome(dir, join(homedir(), HOME), "sessions"), dir, SHARED_DIRECTORIES, NAME_LOG)
  else await rm(dir, { recursive: true, force: true })
  await rm(loginHome(root, name), { recursive: true, force: true })
  return {}
}

async function accountEnv(
  root: AccountRoot,
  selection: string | null,
  base: NodeJS.ProcessEnv
): Promise<NodeJS.ProcessEnv> {
  const env = nativeEnv(base)
  if (!selection) {
    // The default account is the folder Mako reads, named to Codex: with no CODEX_HOME, Codex finds its home from
    // the system's profile folder (on Windows the known folder, whatever USERPROFILE says), so a host whose profile
    // variables point elsewhere would run on another login than the one it lists. Codex refuses a CODEX_HOME that
    // doesn't exist, where it would have made its own.
    const home = join(homedir(), HOME)
    await mkdir(home, { recursive: true })
    env.CODEX_HOME = home
    return env
  }
  const dir = root.dir("codex", selection)
  if (!existsSync(dir))
    throw new Error(
      "The selected Codex account no longer exists. Choose another account in Settings → Agents."
    )
  if (!existsSync(join(dir, "auth.json")))
    throw new HostFailureError("auth",
      "The selected Codex account is signed out. Sign in again in Settings → Agents."
    )
  const credentials = await readFile(join(dir, "auth.json"), "utf8")
  if (!hasCredentials(credentials))
    throw new HostFailureError("auth",
      "The selected Codex account's login is unreadable. Sign in again in Settings → Agents."
    )
  const home = await managedAccountHome(dir, join(homedir(), HOME), "sessions")
  await managedCodexConfig(home, dir, isApiKeyAccount(selection) ? "openai-key" : Boolean(parseCodexAuth(credentials).accessToken))
  await shareHome(home, dir)
  env.CODEX_HOME = dir
  // Codex resolves sqlite_home in its config first, then this variable, then CODEX_HOME.
  // Give every managed Windows launch the default account's database path and sidecars.
  if (onWindows() && !env.CODEX_SQLITE_HOME?.trim()) env.CODEX_SQLITE_HOME = home
  return env
}

async function usageForDir(dir: string, probes?: UsageProbes): Promise<AccountUsage> {
  let auth: CodexAuth
  try {
    const credentials = await readCodexCredentials(dir)
    auth = credentials ? parseCodexAuth(credentials) : {}
  } catch {
    return { status: "missing-credentials" }
  }
  if (!auth.accessToken) return { status: "missing-credentials" }
  const expiry = jwtExpiry(auth.accessToken)
  if (auth.fingerprint && expiry && Date.parse(expiry) <= Date.now()) {
    const recovery = await probes?.signIn(auth.fingerprint)
    if (recovery) return recovery
  }
  return chatGptUsage(auth.accessToken, auth.accountId, "Codex")
}

const RENEW_BEFORE_MS = 10 * 60_000

/** Codex has no native refresh lock. Serialize the usage processes of profiles sharing a home and
 * recheck the pair inside the lock. Access-only imports stay on the HTTP path. */
async function accountUsage(root: AccountRoot, processes: DiscoveryProcesses, probes: UsageProbes, name: string, executables?: CodexExecutables): Promise<AccountUsage> {
  const dir = name === "default" ? join(homedir(), HOME) : root.dir("codex", name)
  const raw = await readCodexCredentials(dir)
  if (!raw || !hasCredentials(raw)) return { status: "missing-credentials" }
  const auth = parseCodexAuth(raw)
  const { revision, fingerprint } = auth
  if (revision && fingerprint) {
    const current = async () => {
      const latest = await readCodexCredentials(dir)
      return !!latest && parseCodexAuth(latest).revision === revision
    }
    const expiry = jwtExpiry(auth.accessToken)
    const renew = expiry !== null && Date.parse(expiry) <= Date.now() + RENEW_BEFORE_MS
    const limits = await probes.prepare(dir, revision, fingerprint, async claim => {
      if (!renew) return readOnlyLimits(root, processes, auth, executables)
      const result = await withFolderLock(join(dir, "auth.json.mako-usage.lock"), 60_000, async () => {
        if (!await current()) return null
        const env = await accountEnv(root, name === "default" ? null : name, childProcessEnv(process.env))
        return codexAppServerUsage(processes, env, executables, claim)
      })
      if (result === undefined) throw new ProbeDeferred()
      // Limits can succeed on cached access. Only a changed store confirms the explicit refresh.
      const saved = await readCodexCredentials(dir)
      const pair = saved && parseCodexAuth(saved)
      if (!pair || pair.revision === revision) return null
      const expires = jwtExpiry(pair.accessToken)
      return expires && Date.parse(expires) > Date.now() ? result : null
    }, current)
    if (limits?.status === "ok" && (renew || await current())) return limits
  }
  // Codex can save a new pair before failing to report the limits.
  const usage = await usageForDir(dir, probes)
  if (usage.status !== "stale-token") return usage
  if (fingerprint && (probes.mayRefresh?.(fingerprint) === false || await probes.held(fingerprint)))
    return await probes.signIn(fingerprint) ?? usage
  return { status: "missing-credentials" }
}

/** The native limits reader supplies reset credits that HTTP omits. Give it only access,
 * so even an implicit refresh cannot spend the grant or change the native store. */
async function readOnlyLimits(root: AccountRoot, processes: DiscoveryProcesses, auth: CodexAuth, executables?: CodexExecutables): Promise<AccountUsage | null> {
  const dir = await mkdtemp(join(root.path, ".codex-usage-"))
  try {
    const tokens = { access_token: auth.accessToken, id_token: auth.idToken, account_id: auth.accountId, refresh_token: WITHHELD }
    await publishFile(join(dir, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens, last_refresh: new Date().toISOString() }), { mode: 0o600 })
    const env = nativeEnv(childProcessEnv(process.env))
    env.CODEX_HOME = dir
    return await codexAppServerUsage(processes, env, executables)
  } catch { return null }
  finally { await rm(dir, { recursive: true, force: true }) }
}

/**
 * The account's limits from ChatGPT's usage endpoint alone, one request with the stored token and never Codex's
 * app-server, for what Mako reads while nobody asked (`usedElsewhere`). Its code review window is left out, as Codex's
 * own reading leaves it out, so an account's rows keep one shape whichever read they came from.
 */
async function usageElsewhere(root: AccountRoot, name: string): Promise<AccountUsage> {
  if (isApiKeyAccount(name)) return { status: "unavailable", detail: "Usage is billed to your API key." }
  const usage = await usageForDir(name === "default" ? join(homedir(), HOME) : root.dir("codex", name))
  return usage.status === "ok" ? { ...usage, windows: usage.windows.filter((window) => window.scope !== CODE_REVIEW_SCOPE) } : usage
}

async function codexAppServerUsage(processes: DiscoveryProcesses, env: NodeJS.ProcessEnv, executables?: CodexExecutables, claim?: () => Promise<boolean>): Promise<AccountUsage | null> {
  const executable = await resolveCodexExecutable(env, executables)
  if (!executable) throw new ProbeDeferred()
  return withDiscoveryRpc(processes, { command: executable, args: ["app-server"], env, jsonrpc: false, deadline: "started" }, async (rpc) => {
    // The limits request alone can use an expired cached token. Ask the same server to renew before it reads.
    if (claim) {
      if (!await claim()) return null
      await rpc.request("account/read", { refreshToken: true })
    }
    return parseCodexRateLimits(await rpc.request("account/rateLimits/read"))
  })
}

/**
 * `account/rateLimitResetCredit/consume`'s params: the attempt, and the
 * credit chosen (`ResetCreditOption.id`), or none so Codex spends the next it
 * has. Held to the schema Codex generates (`scripts/fixtures/codex-reset-credit`)
 * without spending.
 */
export function resetCreditRequest(attempt: string, credit?: string) {
  return { idempotencyKey: attempt, ...credit && { creditId: credit } }
}

/**
 * Spend one of the account's reset credits through Codex itself. Codex
 * keys the spend on `attempt`, so the same attempt after a lost answer
 * spends nothing more, and it spends nothing when no window needs it.
 */
async function useResetCredit(root: AccountRoot, processes: DiscoveryProcesses, name: string, attempt: string, credit?: string): Promise<ResetCreditOutcome> {
  const env = await accountEnv(root, name === "default" ? null : name, childProcessEnv(process.env))
  const executable = await resolveCodexExecutable(env)
  if (!executable) throw new Error("Codex is not installed")
  const answer = await withDiscoveryRpc(
    processes,
    { command: executable, args: ["app-server"], env, jsonrpc: false, priority: "launch" },
    (rpc) => rpc.request("account/rateLimitResetCredit/consume", resetCreditRequest(attempt, credit))
  )
  const outcome = parseResetOutcome(answer)
  if (!outcome)
    throw new Error("Codex answered in a way Mako doesn't know. Check the account's limits before trying again.")
  return outcome
}

/** Codex rewrites its tokens and `last_refresh` on every refresh; the account and the API key name the login. */
/** `auth.json` with its API key, when it holds one, replaced by its token, so a fingerprint is never made of a key. */
/**
 * Who a Keychain-stored Codex sign-in is for, as `credentialRevision` compares it. The item costs a `security`
 * process to read, once before every prompt and steer: that read alone goes through `hold`, kept as whether it was
 * found and its fingerprint, never the tokens, as Claude Code's is. The file it falls back to is read every time.
 */
async function keychainFingerprint(store: Extract<NonNullable<Awaited<ReturnType<typeof codexCredentialStore>>>, { kind: "keychain" }>, fingerprint: (raw: string | null) => string, hold: CredentialHold): Promise<string> {
  const held = await hold(`keychain\0${store.service}\0${store.account}`, async () => {
    const keychain = await readKeychain(store.service, store.account, "required")
    return { found: keychain !== null, fingerprint: fingerprint(keychain) }
  }, (read, readAt) => keychainUnchangedSince(store.service, store.account, read.found, readAt))
  if (held.found || !store.fallback) return held.fingerprint
  return fingerprint(await optionalFile(store.fallback))
}

async function optionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

function withKeyToken(raw: string | null, keyTokens: KeyTokens): string | null {
  if (raw === null) return null
  try {
    const auth = objectValue(JSON.parse(raw))
    const key = auth && stringValue(auth.OPENAI_API_KEY)
    return key ? JSON.stringify({ ...auth, OPENAI_API_KEY: keyTokens.of(key) }) : raw
  } catch { return raw }
}

const CodexPrincipal = z.lazy(() => z.object({
  auth_mode: z.string().optional(),
  OPENAI_API_KEY: z.string().nullable().optional(),
  tokens: z.object({ account_id: z.string().optional() }).nullable().optional(),
}))

const DeviceAuth = z.lazy(() => z.object({
  auth_mode: z.literal("chatgpt").optional(),
  OPENAI_API_KEY: z.null().optional(),
  tokens: z.object({
    access_token: z.string().regex(/^[^\s\0]+$/),
    id_token: z.string().min(1).optional(),
    account_id: z.string().min(1).optional(),
    refresh_token: z.literal(WITHHELD).default(WITHHELD),
  }),
  last_refresh: z.iso.datetime({ offset: true }).optional(),
}))

/** What the export reads of Codex's tokens; the payload keeps them all, the refresh token withheld. */
const CodexTokenFields = z.lazy(() => z.object({
  access_token: z.string().optional().catch(undefined),
  id_token: z.string().optional().catch(undefined),
}))

/**
 * Codex's `auth.json`, from whichever store the home's config names: a
 * ChatGPT sign-in without its refresh token, or an API key as it is.
 */
/** What the mirror reads of Codex's sign-in shape, `{ auth }`: its refresh token and its account. */
const CodexChainSchema = z.lazy(() => z.object({ auth: z.object({ tokens: z.object({ refresh_token: z.string().min(1).optional(), account_id: z.string().min(1).optional() }).loose() }).loose() }).loose())

/** The refresh token in Codex's sign-in shape; an API key has none. */
function codexRefreshToken(payload: Record<string, JsonValue>): string | null {
  const parsed = CodexChainSchema.safeParse(payload)
  return parsed.success ? (parsed.data.auth.tokens.refresh_token ?? null) : null
}

/**
 * Codex's own store, wherever its config keeps it. Codex holds no lock of its own: it reads the store again before
 * it refreshes and keeps a newer pair it finds, so one rename after the check is all a write needs. With no lock it has
 * no `hold`: its tokens last ten days, so no night's sleep lapses them, and the cloud stamps `last_refresh` with each
 * refresh, so it never refreshes early by itself.
 */
const codexMirror: CloudSignInMirror = {
  token: codexRefreshToken,
  principal(payload) {
    const parsed = CodexChainSchema.safeParse(payload)
    return parsed.success ? (parsed.data.auth.tokens.account_id ?? null) : null
  },
  async write(env, chain, expected) {
    const auth = objectValue(chain.payload.auth)
    if (!auth || !codexRefreshToken(chain.payload)) throw new Error("Codex's sign-in from Mako Cloud has no refresh token")
    const home = codexHome(env)
    const store = await codexCredentialStore(home)
    if (!store) throw new Error("Codex keeps no sign-in on disk in this configuration (ephemeral)")
    const raw = await readCodexCredentials(home)
    // A CLI login made while the account answered can be an API key with no refresh token to compare.
    if (expected === null && raw && hasCredentials(raw)) return false
    const current = raw ? (objectValue(JSON.parse(raw)) ?? {}) : {}
    const held = codexRefreshToken({ auth: current })
    if ((held ? chainFingerprint(held) : null) !== expected) return false
    const next = JSON.stringify({ ...current, ...auth, tokens: { ...objectValue(current.tokens), ...objectValue(auth.tokens) } }, null, 2)
    if (store.kind === "file") await replaceFile(store.path, next)
    else await writeKeychain(store.service, next, store.account)
    return true
  },
}

export const codexCloudSignIn: CloudSignInCapability = {
  mirror: codexMirror,
  async export(env) {
    const raw = await readCodexCredentials(codexHome(env))
    if (!raw || !hasCredentials(raw)) return null
    const auth = objectValue(JSON.parse(raw)) ?? {}
    const tokens = objectValue(auth.tokens)
    const { access_token: access, id_token: idToken } = CodexTokenFields.parse(tokens ?? {})
    return {
      label: jwtClaims(idToken).email ?? null,
      expiresAt: access ? jwtExpiry(access) : null,
      payload: { auth: tokens ? { ...auth, tokens: { ...tokens, refresh_token: WITHHELD } } : auth },
    }
  },
  async chain(env) {
    const raw = await readCodexCredentials(codexHome(env))
    if (!raw || !hasCredentials(raw)) return null
    const auth = objectValue(JSON.parse(raw)) ?? {}
    return { label: jwtClaims(CodexTokenFields.parse(objectValue(auth.tokens) ?? {}).id_token).email ?? null, payload: { auth } }
  },
  remove: (place) => removeSecret(place, join(HOME, "auth.json")),
  async install(payload, place) {
    const auth = objectValue(payload.auth)
    if (!auth || !hasCredentials(JSON.stringify(auth))) throw new Error("Codex's sign-in has neither a token nor a key")
    await placeSecret(place, join(HOME, "auth.json"), JSON.stringify(auth, null, 2))
  },
}

/** Codex's accounts: its own login, and those Mako keeps in `root`. */
export function codexAccountCapability(root: AccountRoot, processes: DiscoveryProcesses, executables?: CodexExecutables): SelectableAccountCapability {
  const keyTokens = new KeyTokens()
  const probes = new UsageProbes("codex", root)
  const read = (name: string): Promise<AccountUsage> => isApiKeyAccount(name)
    ? Promise.resolve({ status: "unavailable", detail: "Usage is billed to your API key." })
    : accountUsage(root, processes, probes, name, executables)
  return {
    provider: "codex",
    mode: "selectable",
    nativeLogin: true,
    label: "Codex",
    keyName: CODEX_KEY_NAME,
    keyModels: { url: "https://api.openai.com/v1", auth: "bearer" },
    loginCommand: "codex login",
    listAccounts: (selection) => listAccounts(root, selection),
    async addApiKey(name, key) {
      const dir = root.dir("codex", name)
      const home = join(homedir(), HOME)
      await mkdir(root.provider("codex"), { recursive: true, mode: 0o700 })
      await mkdir(dir, { mode: 0o700 })
      try {
        await markLoginPending(dir)
        await recordAccountHome(dir, home)
        await managedCodexConfig(home, dir, "openai-key")
        await shareHome(home, dir)
        const env = childProcessEnv(process.env)
        for (const variable of [...AUTH_ENV, ...ROUTING_ENV]) delete env[variable]
        env.CODEX_HOME = await stageLogin(root, name, home, "openai-key")
        const executable = await resolveCodexExecutable(env, executables)
        if (!executable) throw new Error("Install Codex to add an API key.")
        await runDiscovery(processes, executable, ["login", "--with-api-key"], env, key + "\n")
        await landLogin(root, name).catch(() => { throw new Error("Codex did not save the key.") })
        await clearLoginPending(dir)
      } catch (error) {
        await rm(dir, { recursive: true, force: true })
        await rm(loginHome(root, name), { recursive: true, force: true })
        throw error
      }
    },
    captureAccount: (name) => captureAccount(root, name),
    prepareAccountLogin: (target) => prepareAccountLogin(root, target),
    confirmAccountLogin: (target) => landLogin(root, target.name),
    abandonAccountLogin: async (target) => { await rm(loginHome(root, target.name), { recursive: true, force: true }) },
    removeAccount: (name) => removeAccount(root, name),
    accountEnv: (selection, base) => accountEnv(root, selection, base),
    selectedAccount: (selection, env) =>
      ({ name: selection ?? "default", dir: codexHome(env) }),
    accountUsage: read,
    usageProbes: probes,
    renewal: {
      leadMs: RENEW_BEFORE_MS,
      async inspect(name) {
        const raw = await readCodexCredentials(root.dir("codex", name))
        if (!raw) return null
        const { accessToken, revision, fingerprint } = parseCodexAuth(raw)
        const expires = jwtExpiry(accessToken)
        return expires && revision && fingerprint ? { expiresAt: Date.parse(expires), revision, fingerprint } : null
      },
    },
    refreshForExport: async (name) => { await read(name) },
    usedElsewhere: {
      everyMs: 5 * 60_000,
      reason: "ChatGPT, the Codex CLI and Codex in an editor spend the same plan limits, on this computer or any other.",
      read: (name) => usageElsewhere(root, name),
    },
    deviceAccounts: {
      opaque: "key",
      read: name => codexCloudSignIn.export({ CODEX_HOME: name === "default" ? join(homedir(), HOME) : root.dir("codex", name) }),
      identity(payload) {
        const auth = objectValue(payload.auth)
        if (!auth) return null
        if (auth.OPENAI_API_KEY != null) {
          const key = stringValue(auth.OPENAI_API_KEY)
          if (!key || /[\s\0]/.test(key) || auth.tokens != null || (auth.auth_mode && auth.auth_mode !== "apikey")) return null
          return { kind: "key", principal: key, payload: { auth: { OPENAI_API_KEY: key } }, expiresAt: null }
        }
        const parsed = DeviceAuth.safeParse(auth)
        if (!parsed.success) return null
        const { tokens } = parsed.data
        const access = jwtClaims(tokens.access_token)
        const id = jwtClaims(tokens.id_token)
        const principal = portablePrincipal(tokens.account_id, id, access)
        if (!principal) return null
        return { kind: "chain", principal: JSON.stringify([principal.workspace, principal.user]), portableIdentity: portableIdentity("codex", principal.user, principal.workspace), payload: { auth: parsed.data }, expiresAt: jwtExpiry(tokens.access_token) }
      },
      async writeAccess(name, expected, next) {
        if (!await writableSource(root, "codex", name)) return false
        const home = root.dir("codex", name)
        const replacement = this.identity(next.payload)
        if (replacement?.kind !== "chain") return false
        return await withFolderLock(join(home, "auth.json.mako-usage.lock"), 60_000, async () => {
          // Named Codex logins use file storage. A changed store may leave a second grant behind.
          const store = await codexCredentialStore(home)
          if (store?.kind !== "file") return false
          const raw = await optionalFile(store.path)
          const auth = raw && objectValue(JSON.parse(raw))
          const tokens = auth && objectValue(auth.tokens)
          if (!auth || !tokens || !isDeepStrictEqual({ auth }, expected.payload)) return false
          const owner = this.identity({ auth: { ...auth, tokens: { ...tokens, refresh_token: WITHHELD } } })
          if (owner?.principal !== replacement.principal) return false
          await replaceFile(store.path, JSON.stringify(replacement.payload.auth))
          return true
        }) ?? false
      },
      create: (name, signIn) => root.imported("codex", name, async dir => {
        const home = join(homedir(), HOME)
        await recordAccountHome(dir, home)
        await managedCodexConfig(home, dir, isApiKeyAccount(name) ? "openai-key" : true)
        await replaceFile(join(dir, "auth.json"), JSON.stringify(signIn.payload.auth))
      }),
      update: (name, signIn) => replaceFile(join(root.dir("codex", name), "auth.json"), JSON.stringify(signIn.payload.auth)),
    },
    cloudSignIn: codexCloudSignIn,
    credentialRevision: async (name, _env, hold = unheld, confirm) => {
      const home = name === "default" ? join(homedir(), HOME) : null
      const fingerprint = (raw: string | null) => principalFingerprint(withKeyToken(raw, keyTokens), CodexPrincipal)
      if (!home) {
        const raw = await optionalFile(join(root.dir("codex", name), "auth.json"))
        if (confirm && raw) {
          const auth = parseCodexAuth(raw)
          const principal = auth.accessToken && portablePrincipal(auth.accountId, jwtClaims(auth.idToken), jwtClaims(auth.accessToken))
          if (principal) confirm(portableIdentity("codex", principal.user, principal.workspace))
        }
        return credentialFingerprint([home, fingerprint(raw)])
      }
      const store = await codexCredentialStore(home)
      if (store?.kind !== "keychain") return credentialFingerprint([home, fingerprint(await readCodexCredentials(home))])
      return credentialFingerprint([home, await keychainFingerprint(store, fingerprint, hold)])
    },
    useResetCredit: (name, attempt, credit) => useResetCredit(root, processes, name, attempt, credit),
  }
}
