import { HostFailureError } from "../../contracts/provider-failure.js"
import { accountFetch } from "../../base/host-fetch.js"
import { existsSync } from "node:fs"
import { chmod, mkdir, readdir, readFile, readlink, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { devinDataHome } from "@mako/sessions"
import { z } from "zod"
import type {
  AccountUsage,
  HarnessAccount,
  UsageBalance,
  UsageWindow,
} from "../../contracts/accounts.js"
import {
  credentialFileFingerprint,
  credentialFingerprint,
  KeyTokens,
  readOptionalFile,
  jsonFields,
  loginPending,
  numberValue,
  parseUsageReset,
  stringValue,
  valueFields,
  type AccountRoot,
} from "../accounts-common.js"
import { childProcessEnv } from "../../base/child-environment.js"
import { linkEntry, pointsTo } from "../../base/links.js"
import { publishFile } from "../../base/published-files.js"
import type { JsonValue } from "../../contracts/json.js"
import type { AccountLoginLaunch, AccountLoginTarget, SelectableAccountCapability } from "../account-capability.js"
import { devinExecutable } from "./executable.js"
import { placeSecret, removeSecret, type CloudSignInCapability } from "../cloud-sign-in.js"

/** The file Devin keeps the sign-in `env` runs on in. */
export function devinCredentialsPath(env: NodeJS.ProcessEnv): string {
  return join(devinDataHome(env), "devin", "credentials.toml")
}

/** Top-level `key = "value"` strings; Devin writes nothing nested here. */
export function devinCredential(contents: string, key: string): string | undefined {
  for (const line of contents.split("\n")) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*("(?:[^"\\]|\\.)*")\s*$/.exec(line)
    if (match?.[1] !== key || match[2] === undefined) continue
    try {
      const value: JsonValue = JSON.parse(match[2])
      return stringValue(value)
    } catch {
      return undefined
    }
  }
  return undefined
}

interface DevinStatus {
  email?: string
  usage: Extract<AccountUsage, { status: "ok" }>
}

/** Connect-JSON int64 fields arrive as strings. */
function int64(value: JsonValue | undefined): number | undefined {
  const number = numberValue(value) ?? Number(stringValue(value))
  return Number.isFinite(number) ? number : undefined
}

function quotaWindow(
  remaining: JsonValue | undefined,
  resetsAt: JsonValue | undefined,
  windowMinutes: number
): UsageWindow | null {
  const left = numberValue(remaining)
  if (left === undefined) return null
  return {
    usedPercent: Math.max(0, 100 - left),
    windowMinutes,
    resetsAt: parseUsageReset(int64(resetsAt)),
  }
}

/**
 * `SeatManagementService/GetUserStatus`, the call Devin's own CLI makes for
 * its quota line: daily and weekly quotas as percent remaining, and the
 * overage balance in micro-dollars.
 */
export function parseDevinStatus(contents: string): DevinStatus {
  const status = valueFields(jsonFields(contents).get("userStatus"))
  const plan = valueFields(status?.get("planStatus"))
  const info = valueFields(plan?.get("planInfo"))
  const windows = [
    quotaWindow(
      plan?.get("dailyQuotaRemainingPercent"),
      plan?.get("dailyQuotaResetAtUnix"),
      1440
    ),
    info?.get("hideWeeklyQuota") === true
      ? null
      : quotaWindow(
          plan?.get("weeklyQuotaRemainingPercent"),
          plan?.get("weeklyQuotaResetAtUnix"),
          10_080
        ),
  ].filter((window): window is UsageWindow => window !== null)
  const usage: DevinStatus["usage"] = { status: "ok", windows }
  const planName = stringValue(info?.get("planName"))
  if (planName !== undefined) usage.plan = planName
  const overage = int64(plan?.get("overageBalanceMicros"))
  if (overage !== undefined && overage > 0) {
    const balance: UsageBalance = {
      label: "Extra usage",
      remaining: overage / 1_000_000,
      unit: "usd",
    }
    usage.balances = [balance]
  }
  const email = stringValue(status?.get("email"))
  return email === undefined ? { usage } : { email, usage }
}

class DevinStatusError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`HTTP ${status}`)
    this.status = status
  }
}

async function fetchDevinStatus(path: string): Promise<DevinStatus | null> {
  let contents: string
  try {
    contents = await readFile(path, "utf8")
  } catch {
    return null
  }
  const apiKey = devinCredential(contents, "windsurf_api_key")
  if (!apiKey) return null
  const server =
    devinCredential(contents, "api_server_url") ?? "https://server.codeium.com"
  const response = await accountFetch(
    `${server}/exa.seat_management_pb.SeatManagementService/GetUserStatus`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
      },
      body: JSON.stringify({
        metadata: {
          apiKey,
          ideName: "devin-cli",
          ideVersion: "3000.6.14",
          extensionName: "devin-cli",
          extensionVersion: "3000.6.14",
          locale: "en",
        },
      }),
      signal: AbortSignal.timeout(10_000),
    }
  )
  if (!response.ok) throw new DevinStatusError(response.status)
  return parseDevinStatus(await response.text())
}

/**
 * The same call answers who is signed in and what is left, so listing and
 * usage share one reading a minute per login rather than asking twice.
 */
type Readings = Map<string, { at: number; revision: string; status: Promise<DevinStatus | null> }>

async function devinStatus(readings: Readings, path: string): Promise<DevinStatus | null> {
  const revision = await credentialFileFingerprint(path)
  const reading = readings.get(path)
  if (reading && reading.revision === revision && Date.now() - reading.at < 60_000) return reading.status
  const status = fetchDevinStatus(path)
  readings.set(path, { at: Date.now(), revision, status })
  status.catch(() => {
    if (readings.get(path)?.status === status) readings.delete(path)
  })
  return status
}

/**
 * An account Mako keeps is a Devin data folder, signed in by Devin's CLI.
 * Its sessions run with that folder as `XDG_DATA_HOME` (see `linkDataHome`),
 * never with the key in `WINDSURF_API_KEY`, which every tool the agent runs
 * would inherit.
 */
function accountRoot(root: AccountRoot, name: string): string {
  return root.dir("devin", name)
}
function accountCredentials(root: AccountRoot, name: string, folder = accountRoot(root, name)): string {
  return devinCredentialsPath({ XDG_DATA_HOME: join(folder, "data") })
}
/** A login being renewed lands here first, so a failed one leaves the old login as it was. */
function renewalRoot(root: AccountRoot, name: string): string {
  return join(accountRoot(root, name), "renewal")
}
const IdentitySchema = z.lazy(() => z.object({ email: z.string() }))
function identityPath(root: AccountRoot, name: string): string {
  return join(accountRoot(root, name), "identity.json")
}

async function managedAccounts(root: AccountRoot, selection: string | null): Promise<HarnessAccount[]> {
  const accounts: HarnessAccount[] = []
  for (const name of await readdir(root.provider("devin")).catch(() => [])) {
    if (name.startsWith(".") || loginPending(accountRoot(root, name))) continue
    const email = await readFile(identityPath(root, name), "utf8")
      .then((contents) => IdentitySchema.parse(JSON.parse(contents)).email)
      .catch(() => undefined)
    const account: HarnessAccount = {
      harness: "devin",
      name,
      dir: accountCredentials(root, name),
      active: selection === name,
      source: "mako",
      route: "managed",
    }
    if (email !== undefined) account.email = email
    if (!existsSync(accountCredentials(root, name))) account.signedOut = true
    accounts.push(account)
  }
  return accounts
}

/** Keys that would sign Devin in as someone else than the selected account. */
const AUTH_ENV = ["WINDSURF_API_KEY", "WINDSURF_API_SERVER_URL", "DEVIN_API_KEY"]

async function accountEnv(root: AccountRoot, selection: string | null, base: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const env = { ...base }
  // The default account is Devin's own sign-in, the one its row names: a key left in the environment would run every
  // session as someone the person never chose.
  for (const key of AUTH_ENV) delete env[key]
  if (!selection || selection === "default") return env
  if (!existsSync(accountRoot(root, selection)))
    throw new Error("The selected Devin account no longer exists. Choose another account in Settings → Agents.")
  const contents = await readFile(accountCredentials(root, selection), "utf8").catch(() => null)
  if (contents === null || !devinCredential(contents, "windsurf_api_key"))
    throw new HostFailureError("auth", "The selected Devin account is signed out. Sign in again in Settings → Agents.")
  env.XDG_DATA_HOME = await linkDataHome(join(accountRoot(root, selection), "data"), devinDataHome(base))
  return env
}

/**
 * Makes an account's data folder stand in for the user's own: Devin finds
 * the account's login in it, and everything else (Devin's sessions, other
 * programs' data the agent's tools reach through `XDG_DATA_HOME`) is a link
 * to the user's entry, refreshed at each launch. Devin reads its login and
 * sessions through these links (CLI 3000.10).
 */
async function linkDataHome(root: string, source: string): Promise<string> {
  // Mako finds Devin's sessions in the user's folder, so they must never
  // start inside an account's.
  await mkdir(join(source, "devin", "cli"), { recursive: true })
  await linkEntries(root, source, "devin", false)
  await linkEntries(join(root, "devin"), join(source, "devin"), "credentials.toml", true)
  return root
}

/**
 * Links each of `source`'s entries but `own` into `target` and drops links
 * whose entry is gone. A real entry in the way is something a program made
 * here: kept, unless `replace`, where it is a sign-in's leftover (Devin's
 * login writes its logs beside the login) and gives way to the user's.
 */
async function linkEntries(target: string, source: string, own: string, replace: boolean): Promise<void> {
  await mkdir(target, { recursive: true, mode: 0o700 })
  const wanted = new Set((await readdir(source)).filter(name => name !== own))
  for (const name of await readdir(target)) {
    if (name === own) continue
    const entry = join(target, name)
    const link = await readlink(entry).catch(() => undefined)
    if (link !== undefined && wanted.has(name) && (link === join(source, name) || await pointsTo(entry, join(source, name)))) wanted.delete(name)
    else if (link !== undefined || (replace && wanted.has(name))) await rm(entry, { recursive: true, force: true })
    else wanted.delete(name)
  }
  for (const name of wanted)
    await linkEntry(join(source, name), join(target, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error
    })
}

/**
 * Devin's sign-in asks only through a terminal and refuses when already
 * signed in, so it always runs into a fresh data folder: the account's own
 * for a new account, a renewal folder beside it for one signed in again.
 * The page shows a code to paste back rather than calling a local port.
 */
async function prepareAccountLogin(root: AccountRoot, { name, renew }: AccountLoginTarget): Promise<AccountLoginLaunch> {
  const base = childProcessEnv(process.env)
  const executable = devinExecutable(base)
  if (!executable) throw new Error("Devin isn't installed. Install it, then sign in.")
  let folder: string
  if (renew) {
    await root.renewal("devin", name, "Devin")
    folder = renewalRoot(root, name)
    await rm(folder, { recursive: true, force: true })
    await mkdir(folder, { mode: 0o700 })
  } else {
    folder = await root.started("devin", name, async (made) => made)
  }
  const env: NodeJS.ProcessEnv = {
    ...base,
    XDG_DATA_HOME: join(folder, "data"),
    XDG_CONFIG_HOME: join(folder, "config"),
    XDG_CACHE_HOME: join(folder, "cache"),
    XDG_STATE_HOME: join(folder, "state"),
  }
  for (const key of AUTH_ENV) delete env[key]
  // The account's config is Mako's: Devin's updater off in it, so a copy run under it never installs a build into the
  // account's data folder (Devin's updater reads only its config, never its environment).
  await mkdir(join(folder, "config", "devin"), { recursive: true, mode: 0o700 })
  await publishFile(join(folder, "config", "devin", "config.json"), `${JSON.stringify({ auto_update: false }, null, 2)}\n`, { mode: 0o600 })
  return {
    kind: "command",
    executable,
    args: ["auth", "login", "--force-manual-token-flow"],
    env,
    paste: "code",
    pasteOnly: true,
    terminal: true,
    opensBrowser: false,
    refusedCode: /failed to exchange code/i,
  }
}

/** Devin's status command answers the same whether or not it is signed in; Devin's server is asked instead. */
async function confirmAccountLogin(root: AccountRoot, { name, renew }: AccountLoginTarget): Promise<void> {
  const landed = renew ? accountCredentials(root, name, renewalRoot(root, name)) : accountCredentials(root, name)
  if (!existsSync(landed)) throw new Error("Devin finished, but no login was saved. Try again.")
  const status = await fetchDevinStatus(landed).catch(() => null)
  if (!status) throw new Error("Devin finished, but the login didn't check out. Try again.")
  if (renew) {
    await mkdir(join(accountRoot(root, name), "data", "devin"), { recursive: true, mode: 0o700 })
    await rename(landed, accountCredentials(root, name))
    await rm(renewalRoot(root, name), { recursive: true, force: true })
  }
  await chmod(accountCredentials(root, name), 0o600)
  if (status.email !== undefined)
    await publishFile(identityPath(root, name), JSON.stringify({ email: status.email }), { mode: 0o600 })
}

async function usageFor(readings: Readings, path: string): Promise<AccountUsage> {
  try {
    const status = await devinStatus(readings, path)
    return status?.usage ?? { status: "missing-credentials" }
  } catch (error) {
    if (error instanceof DevinStatusError && error.status === 401)
      return {
        status: "stale-token",
        detail: "Devin refused this login. Sign in again.",
      }
    return {
      status: "error",
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

const DevinSignInSchema = z.lazy(() => z.object({ credentials: z.string() }))

/** Devin's `credentials.toml` as it is: a long-lived key and the servers it's for, nothing to refresh. */
export const devinCloudSignIn: CloudSignInCapability = {
  async export(env) {
    const contents = await readFile(devinCredentialsPath(env), "utf8").catch(() => null)
    if (contents === null || !devinCredential(contents, "windsurf_api_key")) return null
    return { label: null, expiresAt: null, payload: { credentials: contents } }
  },
  remove: (place) => removeSecret(place, join(".local", "share", "devin", "credentials.toml")),
  /** A new Mac's Devin, from the account: its credentials file written as Devin writes it, only where there's none. */
  async adopt(payload, env) {
    const signIn = DevinSignInSchema.safeParse(payload)
    if (!signIn.success || !devinCredential(signIn.data.credentials, "windsurf_api_key")) return false
    const path = devinCredentialsPath(env)
    if ((await readFile(path, "utf8").catch(() => null)) !== null) return false
    await publishFile(path, signIn.data.credentials, { mode: 0o600, dirMode: 0o700 })
    return true
  },
  async install(payload, place) {
    const signIn = DevinSignInSchema.safeParse(payload)
    if (!signIn.success || !devinCredential(signIn.data.credentials, "windsurf_api_key")) throw new Error("Devin's sign-in has no key")
    await placeSecret(place, join(".local", "share", "devin", "credentials.toml"), signIn.data.credentials)
  },
}

/** Devin's accounts: its own login, and those Mako keeps in `root`. */
export function createDevinAccountCapability(root: AccountRoot): SelectableAccountCapability {
  const keyTokens = new KeyTokens()
  const readings: Readings = new Map()
  return {
    provider: "devin",
    mode: "selectable",
    nativeLogin: true,
    label: "Devin",
    loginCommand: "devin auth login",
    async listAccounts(selection) {
      const accounts = await managedAccounts(root, selection)
      const status = await devinStatus(readings, devinCredentialsPath(process.env)).catch(() => null)
      if (!status) return accounts
      const account: HarnessAccount = {
        harness: "devin",
        name: "default",
        dir: devinCredentialsPath(process.env),
        active: !selection,
        source: "cli",
      }
      if (status.email !== undefined) account.email = status.email
      return [account, ...accounts]
    },
    accountEnv: (selection, base) => accountEnv(root, selection, base),
    prepareAccountLogin: (target) => prepareAccountLogin(root, target),
    confirmAccountLogin: (target) => confirmAccountLogin(root, target),
    abandonAccountLogin: async ({ name, renew }) => {
      if (renew) await rm(renewalRoot(root, name), { recursive: true, force: true })
    },
    removeAccount: async (name) => {
      if (name === "default") throw new Error("The default account is Devin's own login")
      await rm(accountRoot(root, name), { recursive: true, force: true })
      return {}
    },
    selectedAccount: (selection) => ({ name: selection ?? "default" }),
    credentialRevision: async (name, env = process.env, _hold, confirm) => {
      const raw = await readOptionalFile(name === "default" ? devinCredentialsPath(env) : accountCredentials(root, name))
      const key = confirm && raw && devinCredential(raw, "windsurf_api_key")
      if (key) confirm(keyTokens.of(key) ?? undefined)
      return credentialFingerprint([raw])
    },
    accountUsage: (name) => usageFor(readings, name === "default" ? devinCredentialsPath(process.env) : accountCredentials(root, name)),
    deviceAccounts: {
      opaque: "native",
      list: async () => [
        { harness: "devin", name: "default", source: "cli", active: false, dir: devinCredentialsPath(process.env) },
        ...await managedAccounts(root, null),
      ],
      read: name => devinCloudSignIn.export(name === "default" ? process.env : { XDG_DATA_HOME: join(accountRoot(root, name), "data") }),
      identity(payload) {
        const parsed = DevinSignInSchema.safeParse(payload)
        const key = parsed.success && devinCredential(parsed.data.credentials, "windsurf_api_key")
        if (!key || /[\s\0]/.test(key)) return null
        // Never install a peer-controlled endpoint for credentialed requests.
        const server = devinCredential(parsed.data.credentials, "api_server_url")
        if (server && server !== "https://server.codeium.com") return null
        return { kind: "native", principal: key, proof: keyTokens.of(key) ?? undefined, payload: { credentials: "windsurf_api_key = " + JSON.stringify(key) }, expiresAt: null }
      },
      create: (name, signIn) => root.imported("devin", name, async dir => {
        if (!await devinCloudSignIn.adopt!(signIn.payload, { XDG_DATA_HOME: join(dir, "data") })) throw new Error("Devin's sign-in changed.")
        if (signIn.label) await publishFile(identityPath(root, name), JSON.stringify({ email: signIn.label }), { mode: 0o600 })
      }),
    },
    cloudSignIn: devinCloudSignIn,
  }
}
