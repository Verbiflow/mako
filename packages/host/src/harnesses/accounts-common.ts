import { hostCommand } from "../base/host-command.js"
import { windowsAccountFile } from "./windows-account-files.js"
import { lock } from "proper-lockfile"
import { z } from "zod"
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import {
  lstat,
  mkdir,
  readdir,
  realpath,
  readlink,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { userInfo } from "node:os"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { hostLog, hostWarn } from "../base/host-log.js"
import type { JsonValue } from "../contracts/json.js"
import { securityKeychain, type KeychainRead } from "../base/keychain.js"
import { HostFailureError } from "../contracts/provider-failure.js"
import { FileLocks } from "../base/file-lock.js"
import { publishFile } from "../base/published-files.js"
import { linkDirectory } from "../base/links.js"
import { onMac, onWindows } from "../base/platform.js"
import { localWords } from "@mako/protocol/computer-words"
const run = hostCommand

const credentialSalt = randomBytes(32)
const CredentialJsonSchema = z.string().transform((text, context) => {
  try { return JSON.parse(text) }
  catch {
    context.addIssue({ code: "custom", message: "not JSON" })
    return z.NEVER
  }
})
/** Host-only equality token; neither credentials nor an offline token hash crosses IPC. Never given a key: see `KeyTokens`. */
export function credentialFingerprint(values: readonly (string | null)[]): string {
  return createHmac("sha256", credentialSalt).update(JSON.stringify(values)).digest("hex")
}

/** Only public provider IDs belong here. A local path, project or email cannot identify a login across devices. */
export function portableIdentity(harness: string, user: string, scope: string | null): string {
  return createHash("sha256").update(JSON.stringify([harness, user, scope])).digest("hex")
}

/**
 * Equality tokens for API keys Mako holds no saved version of, such as one in
 * the person's environment: the same key gets the same random token for as
 * long as this lives, and a key is never hashed or handed on. A key Mako saved
 * is compared by its secret's version instead.
 */
export class KeyTokens {
  readonly #tokens = new Map<string, string>()

  of(key: string | undefined): string | null {
    if (!key) return null
    let token = this.#tokens.get(key)
    if (!token) this.#tokens.set(key, token = randomUUID())
    return token
  }
}

/**
 * Who `contents` signs in as, as `credentialRevision` compares it: the fields
 * `principal` keeps, without the tokens a CLI rotates on its own before they
 * lapse. A refresh would otherwise read as another account and refuse the
 * next prompt. Contents in a shape `principal` does not read count whole.
 */
export function principalFingerprint(contents: string | null, principal: z.ZodType): string {
  if (contents === null) return credentialFingerprint([null])
  const parsed = CredentialJsonSchema.pipe(principal).safeParse(contents)
  return credentialFingerprint([parsed.success ? JSON.stringify(parsed.data) : contents])
}

export async function readOptionalFile(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8") }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null
    throw error
  }
}

export async function credentialFileFingerprint(path: string): Promise<string> {
  try { return credentialFingerprint([await readFile(path, "utf8")]) }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return credentialFingerprint([null])
    throw error
  }
}

export function valueFields(
  value: JsonValue | undefined
): Map<string, JsonValue> | null {
  if (Object.prototype.toString.call(value) !== "[object Object]") return null
  return new Map(Object.entries(Object(value)))
}

export function jsonFields(contents: string): Map<string, JsonValue> {
  const value: JsonValue = JSON.parse(contents)
  return valueFields(value) ?? new Map()
}

export function stringValue(value: JsonValue | undefined): string | undefined {
  return Object.prototype.toString.call(value) === "[object String]"
    ? String(value)
    : undefined
}

export function numberValue(value: JsonValue | undefined): number | undefined {
  if (Object.prototype.toString.call(value) !== "[object Number]")
    return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const selectionState = z.lazy(() => z.record(z.string(), z.string().max(160).nullable()))
function parseSelectionState(contents: string): Map<string, string | null> {
  return new Map(Object.entries(selectionState.parse(JSON.parse(contents))))
}

function providerName(provider: string): string {
  if (!/^[a-z0-9-]+$/.test(provider))
    throw new Error("Invalid account provider")
  return provider
}

/**
 * Where Mako keeps accounts: `accounts` in the host's user root
 * (`HostEnvironment.userRoot`), so `~/.mako/accounts` for the installed app,
 * `dev`, a fixture desk and a cloud machine, and the data root's own for an
 * isolated host (a test's, a proof's, a sandbox desk's). It
 * holds each account Mako added (`<provider>/<name>`, the folder its harness
 * signs into), which one each harness launches on (`selection/`), the lease
 * every launch takes while it resolves its account, which accounts running
 * work holds (`holds/`) and removals waiting on them (`removing/`). Hosts
 * sharing a root share all of it; a host with its own shares none of it, and
 * runs each harness on its default login, the one a terminal uses.
 */
export class AccountRoot {
  readonly path: string
  /** The provider leases' locks, taken off the host's thread. */
  readonly #locks = new FileLocks()

  constructor(userRoot: string) {
    this.path = join(userRoot, "accounts")
  }

  /** The folder a provider's accounts are kept in. */
  provider(provider: string): string {
    return join(this.path, providerName(provider))
  }

  /** One account's folder. Throws on a name that could leave it. */
  dir(provider: string, name: string): string {
    if (
      !/^[a-z0-9][a-z0-9@._+-]{0,159}$/i.test(name) ||
      name === "." ||
      name === ".."
    )
      throw new Error("Invalid account name")
    return join(this.provider(provider), name)
  }

  /** The folder of an account being signed in again; refused when it was removed since the list was read. */
  async renewal(provider: string, name: string, label: string): Promise<string> {
    const dir = this.dir(provider, name)
    if (!(await stat(dir).then(() => true, () => false))) throw new Error(`That ${label} account is gone. Refresh to see your accounts.`)
    return dir
  }

  /**
   * A new account's folder, made for its sign-in, marked pending until that finishes (`markLoginPending`), then
   * `prepare`d. A failure on the way removes it, so a sign-in that never started leaves no account behind.
   */
  async started<T>(provider: string, name: string, prepare: (dir: string) => Promise<T>): Promise<T> {
    return this.stage(provider, cleanAccountName(name), prepare)
  }

  /** Imports may also have a key account's name. Only publish the row once the whole profile is readable. */
  async imported(provider: string, name: string, prepare: (dir: string) => Promise<void>): Promise<void> {
    await this.stage(provider, name, async dir => {
      await prepare(dir)
      await clearLoginPending(dir)
    })
  }

  private async stage<T>(provider: string, name: string, prepare: (dir: string) => Promise<T>): Promise<T> {
    const dir = this.dir(provider, name)
    await mkdir(this.provider(provider), { recursive: true, mode: 0o700 })
    await mkdir(dir, { mode: 0o700 })
    try {
      await markLoginPending(dir)
      return await prepare(dir)
    } catch (error) {
      await rm(dir, { recursive: true, force: true })
      throw error
    }
  }

  /** Where running work's leases are, one file per host. */
  get holds(): string {
    return join(this.path, "holds")
  }

  /** The limit windows of a provider's accounts already warned of, each until it resets. */
  warned(provider: string): string {
    return join(this.path, "warned", `${providerName(provider)}.json`)
  }

  /** Each of a provider's accounts' cooldowns after a refusal on a limit (`contracts/limit-cooldown.ts`). */
  cooldowns(provider: string): string {
    return join(this.path, "cooldowns", `${providerName(provider)}.json`)
  }

  /** Where a provider's removals wait, or every provider's without one. */
  removing(provider?: string): string {
    return provider === undefined ? join(this.path, "removing") : join(this.path, "removing", providerName(provider))
  }

  private selectionPath(provider: string): string {
    return join(this.path, "selection", `${providerName(provider)}.json`)
  }

  async readSelection(provider: string): Promise<string | null> {
    let contents: string
    try {
      contents = await readFile(this.selectionPath(provider), "utf8")
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
        throw new Error(
          "Account selection could not be read. Select the account again.",
          { cause: error }
        )
      // Existing installations migrate each provider on its next explicit selection.
      try {
        contents = await readFile(join(this.path, "state.json"), "utf8")
      } catch (legacyError) {
        if (
          legacyError instanceof Error &&
          "code" in legacyError &&
          legacyError.code === "ENOENT"
        )
          return null
        throw new Error(
          "Account selection could not be read. Select the account again.",
          { cause: legacyError }
        )
      }
    }
    try {
      return parseSelectionState(contents).get(provider) ?? null
    } catch {
      throw new Error("Account selection is invalid. Select the account again.")
    }
  }

  /** Identity writers in every host sharing this root take the same provider lease. */
  async withMutation<T>(
    provider: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const path = this.selectionPath(provider)
    await mkdir(join(this.path, "selection"), {
      recursive: true,
      mode: 0o700,
    })
    return this.#locks.with(`${path}.mako-lock`, async () => {
      // SAFETY: hosts built before the kernel lock take only this lease, with
      // identical timing. A compromised lease must fail closed; the library's
      // default handler terminates the writer.
      const release = await lock(path, {
        realpath: false,
        stale: 60_000,
        update: 5_000,
        retries: { retries: 20, minTimeout: 100, maxTimeout: 500, factor: 1.2 },
      })
      try {
        return await operation()
      } finally {
        await release()
      }
    })
  }

  async writeSelection(
    provider: string,
    name: string | null
  ): Promise<void> {
    if (name !== null) this.dir(provider, name)
    const destination = this.selectionPath(provider)
    await publishFile(destination, JSON.stringify({ [provider]: name }), { mode: 0o600, dirMode: 0o700 })
  }
}

export function cleanAccountName(name: string): string {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
  if (!clean || clean === "default")
    throw new Error("Pick a different account name")
  return clean
}

/**
 * A profile whose native sign-in has not finished. It is never listed or
 * selectable, so an abandoned sign-in cannot appear as a signed-out account.
 */
const LOGIN_PENDING = ".mako-login-pending"
export async function markLoginPending(dir: string): Promise<void> {
  await writeFile(join(dir, LOGIN_PENDING), "", { mode: 0o600, flag: "wx" })
}
export async function clearLoginPending(dir: string): Promise<void> {
  await rm(join(dir, LOGIN_PENDING), { force: true })
}
export function loginPending(dir: string): boolean {
  return existsSync(join(dir, LOGIN_PENDING))
}

const AccountHome = z.lazy(() => z.object({ version: z.literal(1), home: z.string().refine(isAbsolute) }))
/** Preserve the settings/store origin across shell routing changes; never copy credentials here. */
export async function recordAccountHome(dir: string, home: string): Promise<void> {
  const canonical = await realpath(home).catch(() => resolve(home))
  await publishFile(join(dir, ".mako-account.json"), JSON.stringify({ version: 1, home: canonical }), { mode: 0o600, exclusive: true })
}
export async function managedAccountHome(dir: string, fallback: string, store: string): Promise<string> {
  try { return AccountHome.parse(JSON.parse(await readFile(join(dir, ".mako-account.json"), "utf8"))).home }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error
  }
  // Older captures already own a store symlink. Keep that origin, not today's shell profile.
  try { return dirname(resolve(dir, await readlink(join(dir, store)))) }
  catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EINVAL")) return fallback
    throw error
  }
}

/**
 * An entry an account home shares with the real one, declared by a harness whose sessions must stay one store across
 * its accounts. `store`: the real home's copy is made when it isn't there yet (a fresh machine has no
 * `~/.claude/projects` until the CLI's first run), so the account links to it from the start rather than the CLI making
 * one of its own inside the account. A directory the account already made of its own is merged into the real home's
 * once, then linked; a file of its own is left as it is.
 */
export interface SharedEntry {
  name: string
  store?: true
  textFile?: { check?: (text: string) => void }
}

/**
 * Point an account home's shared entries at the real home. Re-run at every
 * spawn, because a skills directory created *after* capture should appear
 * under every account the moment it exists. A name links only what the real
 * home has and leaves anything the account has in its place, except a
 * dangling link, which is linked again (`shareEntries` makes, merges and
 * corrects what a harness declares). Nothing that fails is silent: it's
 * logged, and the next spawn tries again.
 */
export async function ensureSharedLinks(
  realHome: string,
  dir: string,
  links: readonly string[]
): Promise<void> {
  for (const name of links) await shareEntry(realHome, dir, { name }, false)
}

/**
 * Point an account home's declared shared entries at the real home (`SharedEntry`): a store made there first, a
 * directory the account made of its own merged into the real home's once, and a link that points anywhere else (a
 * dangling one, an old home) linked again to the home the account records. Re-run at every spawn.
 */
export async function shareEntries(
  realHome: string,
  dir: string,
  entries: readonly SharedEntry[]
): Promise<void> {
  for (const entry of entries) await shareEntry(realHome, dir, entry, true)
}

async function shareEntry(realHome: string, dir: string, entry: SharedEntry, declared: boolean): Promise<void> {
  const target = join(realHome, entry.name)
  const at = join(dir, entry.name)
  if (entry.textFile && onWindows()) {
    const text = await windowsAccountFile(target, at, entry.textFile)
    if (text !== null) entry.textFile.check?.(text)
    return
  }
  try {
    if (entry.store) await mkdir(target, { recursive: true, mode: 0o700 })
    const shared = await stat(target).catch(() => null)
    if (!shared) return
    const own = await lstat(at).catch(() => null)
    if (!own) return void await linkShared(target, at, shared.isDirectory())
    if (own.isSymbolicLink()) {
      const resolved = await realpath(at).catch(() => null)
      if (resolved !== null && resolved === (await realpath(target))) return
      // A link to an old home that still exists stays for a name alone; a declared entry follows the recorded home.
      if (resolved !== null && !declared) return
      await relink(target, at, shared.isDirectory())
      hostLog("accounts", "an account's shared entry pointed elsewhere and was linked again", { entry: entry.name, dangling: resolved === null })
      return
    }
    if (declared && own.isDirectory() && shared.isDirectory()) await adoptDirectory(target, at)
  } catch (error) {
    hostWarn("accounts", "an account's shared entry couldn't be linked; the next launch tries again", { entry: entry.name, account: basename(dir), error: error instanceof Error ? error.message : String(error) })
  }
}

/** A folder by a junction on Windows. A file only by a symbolic link: a hard link parts from the home's at its next save. */
async function linkShared(target: string, at: string, directory: boolean): Promise<void> {
  if (directory) await linkDirectory(target, at)
  else await symlink(target, at)
}

/** Puts a link to `target` at `at` in one step, whatever link was there. */
async function relink(target: string, at: string, directory: boolean): Promise<void> {
  // Windows won't rename over a junction.
  if (directory && onWindows()) return linkDirectory(target, at)
  const next = `${at}.mako-link-${randomUUID()}`
  await symlink(target, next)
  try {
    await rename(next, at)
  } catch (error) {
    await rm(next, { force: true })
    throw error
  }
}

/**
 * A directory an account made of its own where the real home's belongs (the CLI ran in the account before the real home
 * had one): set aside in one step and linked at once, so the CLI's next write by path lands in the real home, then its
 * contents moved there. Nothing is overwritten: a file the real home has under the same name with other contents stays,
 * and the account's copy is kept beside it with the account's name, said in the log.
 */
async function adoptDirectory(target: string, at: string): Promise<void> {
  const account = basename(dirname(at))
  const aside = `${at}.mako-merging-${randomUUID()}`
  await rename(at, aside)
  try {
    await linkDirectory(target, at)
  } catch (error) {
    // Something made the entry again in between: it's merged at the next launch.
    hostWarn("accounts", "an account's own directory was set aside but couldn't be linked yet", { entry: basename(at), account, error: error instanceof Error ? error.message : String(error) })
  }
  const kept = await mergeInto(aside, target, account)
  hostLog("accounts", "an account's own directory joined the shared one", { entry: basename(at), account, kept: kept.length ? kept.join(", ") : null })
}

/** Moves everything in `from` into `into`, depth first; returns what was kept beside a different file of the same name. */
async function mergeInto(from: string, into: string, account: string): Promise<string[]> {
  const kept: string[] = []
  for (const item of await readdir(from, { withFileTypes: true })) {
    const source = join(from, item.name)
    const destination = join(into, item.name)
    const there = await lstat(destination).catch(() => null)
    if (!there) {
      await rename(source, destination)
      continue
    }
    if (item.isDirectory() && there.isDirectory()) {
      kept.push(...await mergeInto(source, destination, account))
      continue
    }
    if (item.isFile() && there.isFile() && (await readFile(source)).equals(await readFile(destination))) {
      await rm(source, { force: true })
      continue
    }
    const beside = `${destination}.${account}-${Date.now()}`
    await rename(source, beside)
    kept.push(beside)
  }
  await rmdir(from)
  return kept
}

export function parseUsageReset(value: JsonValue | undefined): number | null {
  const seconds = numberValue(value)
  if (seconds !== undefined) return seconds * (seconds < 1e12 ? 1000 : 1)
  const timestamp = stringValue(value)
  if (timestamp === undefined) return null
  const parsed = Date.parse(timestamp)
  return Number.isNaN(parsed) ? null : parsed
}

export interface JwtClaims {
  workspace?: string
  ambiguous?: true
  subject?: string
  userId?: string
  email?: string
  accountId?: string
  /** Unix ms from `exp`. */
  expiresAt?: number
}

export function jwtClaims(token: string | undefined): JwtClaims {
  if (!token) return {}
  const payload = token.split(".")[1]
  if (!payload) return {}
  try {
    const fields = jsonFields(
      Buffer.from(payload, "base64url").toString("utf8")
    )
    const nested = valueFields(fields.get("https://api.openai.com/auth"))
    const profile = valueFields(fields.get("https://api.openai.com/profile"))
    const organizations = fields.get("organizations")
    const firstOrganization = Array.isArray(organizations)
      ? valueFields(organizations[0])
      : null
    const email =
      stringValue(fields.get("email")) ?? stringValue(profile?.get("email"))
    const outerWorkspace = stringValue(fields.get("chatgpt_account_id"))
    const nestedWorkspace = stringValue(nested?.get("chatgpt_account_id"))
    const workspace = outerWorkspace ?? nestedWorkspace
    const accountId = workspace ?? stringValue(firstOrganization?.get("id"))
    const expiry = numberValue(fields.get("exp"))
    const claims: JwtClaims = {}
    const subject = stringValue(fields.get("sub"))
    const outerUser = stringValue(fields.get("chatgpt_user_id"))
    const userId = stringValue(nested?.get("chatgpt_user_id")) ?? outerUser
    if (workspace) claims.workspace = workspace
    if ((nestedWorkspace && workspace !== nestedWorkspace) || (outerUser && userId !== outerUser)) claims.ambiguous = true
    if (subject) claims.subject = subject
    if (userId) claims.userId = userId
    if (email !== undefined) claims.email = email
    if (accountId !== undefined) claims.accountId = accountId
    if (expiry !== undefined) claims.expiresAt = expiry * 1000
    return claims
  } catch {
    return {}
  }
}

/**
 * What a sign-in read the keychain couldn't answer fails with. One it can't answer for now (locked, or a dialog any app
 * left open holding it) is `keychain-locked`, which a message waits out and goes on from by itself (`RetryCause`
 * "keychain"): on 2026-12-11 a Fin failed for good on twenty minutes of an unanswered dialog. One it refused is
 * `keychain-denied`, said with the one thing that fixes it.
 */
export function keychainReadError(read: Extract<KeychainRead, { kind: "failed" }>): HostFailureError {
  const cause = { operation: "read-native-credentials", reason: read.reason }
  return read.unavailable
    ? new HostFailureError("keychain-locked", localWords(`This Mac's keychain didn't answer for this login (${read.reason}): it's locked, or a keychain dialog is open. Mako tries again by itself.`), { cause })
    : new HostFailureError("keychain-denied", localWords(`This Mac's keychain refused this login (${read.reason}). Send again, and when macOS asks, unlock the keychain or choose Always Allow.`), { cause })
}

/** A harness's own keychain item, which trusts `security`: see `securityKeychain`. Required, a failed read throws `keychainReadError`. */
export async function readKeychain(
  service: string,
  account?: string,
  failurePolicy: "optional" | "required" = "optional"
): Promise<string | null> {
  if (!onMac()) return null
  const read = await securityKeychain().read({ service, account: account || undefined })
  if (read.kind === "found") return read.value.trim() || null
  if (read.kind === "failed" && failurePolicy === "required") throw keychainReadError(read)
  return null
}

/** An item's attributes are read without asking anyone: past this, `security` is stuck (a locked keychain), and the read fails. */
const KEYCHAIN_ATTRIBUTES_TIMEOUT_MS = 15_000

const SecurityExit = z.lazy(() => z.object({ code: z.number() }))
/** `security`'s exit status for an item that isn't there. */
const KEYCHAIN_ITEM_MISSING = 44
/** A stamp this close to the read it's held against can't tell a write just before the read from one just after: the Keychain stamps whole seconds. */
const KEYCHAIN_STAMP_MARGIN_MS = 2_000

/**
 * When a Keychain item was last written, in milliseconds, from its attributes alone: `security find-generic-password`
 * without `-g` prints the item's dates and never asks for its secret, so no access to it is asked of the person. Null
 * where there is no such item, or no Keychain (off a Mac). Throws where `security` failed or printed no date.
 */
export async function keychainItemWrittenAt(service: string, account?: string): Promise<number | null> {
  if (!onMac()) return null
  let stdout: string
  try {
    ({ stdout } = await run("security", ["find-generic-password", "-s", service, ...(account ? ["-a", account] : [])], { timeout: KEYCHAIN_ATTRIBUTES_TIMEOUT_MS }))
  } catch (error) {
    const exit = SecurityExit.safeParse(error)
    if (exit.success && exit.data.code === KEYCHAIN_ITEM_MISSING) return null
    throw error
  }
  const stamp = /"mdat"<timedate>=0x[0-9A-F]+\s+"(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z/.exec(stdout)
  if (!stamp) throw new Error("The Keychain item's attributes named no write date.")
  return Date.UTC(Number(stamp[1]), Number(stamp[2]) - 1, Number(stamp[3]), Number(stamp[4]), Number(stamp[5]), Number(stamp[6]))
}

/** When a Keychain item was last written, as an ISO time; undefined where it isn't there or that can't be told. */
export async function keychainWrittenAt(service: string, account?: string): Promise<string | undefined> {
  const written = await keychainItemWrittenAt(service, account).catch(() => null)
  return written === null ? undefined : new Date(written).toISOString().replace(/\.\d{3}Z$/, "Z")
}

/**
 * Whether a Keychain item still stands as it did when it was read at `readAt` (`found`: the read found it), told
 * from its attributes alone (`keychainItemWrittenAt`). An item read as missing still stands while it's missing; one
 * read as there, while its last write is from before the read. False where the item changed, where its last write is
 * too close to the read to place, where `security` failed or printed no date, and off a Mac.
 */
export async function keychainUnchangedSince(service: string, account: string | undefined, found: boolean, readAt: number): Promise<boolean> {
  if (!onMac()) return false
  const written = await keychainItemWrittenAt(service, account).catch(() => undefined)
  if (written === undefined) return false
  return written === null ? !found : found && written + KEYCHAIN_STAMP_MARGIN_MS <= readAt
}

export async function writeKeychain(
  service: string,
  contents: string,
  /** The item's account, when its owner names it otherwise than the login user (Claude's `$USER`, Codex's home key). */
  account = userInfo().username
): Promise<void> {
  if (!onMac()) return
  try {
    await securityKeychain().write({ service, account }, contents)
  } catch (error) {
    throw new Error(
      "Could not save the account to macOS Keychain. Unlock Keychain and try again.",
      { cause: error }
    )
  }
}

export async function deleteKeychain(service: string): Promise<void> {
  if (!onMac()) return
  try {
    await securityKeychain().delete({ service, account: userInfo().username })
  } catch (error) {
    throw new Error(
      "Could not remove the account from macOS Keychain. Unlock Keychain and try again.",
      { cause: error }
    )
  }
}
