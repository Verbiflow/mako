import { ProbeDeferred, UsageProbes } from "../usage-probes.js"
import { grokExecutable } from "./executable.js"
import { HostFailureError } from "../../contracts/provider-failure.js"
import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, rm } from "node:fs/promises"
import { z } from "zod"
import { homedir } from "node:os"
import { join } from "node:path"
import type {
  AccountUsage,
  HarnessAccount,
  UsageWindow,
} from "../../contracts/accounts.js"
import {
  principalFingerprint,
  portableIdentity,
  credentialFingerprint,
  readOptionalFile,
  jsonFields,
  loginPending,
  parseUsageReset,
  stringValue,
  valueFields,
  type AccountRoot,
} from "../accounts-common.js"
import { childProcessEnv } from "../../base/child-environment.js"
import { publishFile } from "../../base/published-files.js"
import { acpReadable, acpWritable } from "../acp-stream.js"
import type { JsonValue } from "../../contracts/json.js"
import type { AccountLoginLaunch, AccountLoginTarget, SelectableAccountCapability } from "../account-capability.js"
import type { DiscoveryProcesses } from "../discovery-process.js"
import { chainFingerprint, instant, objectValue, placeSecret, removeSecret, replaceFile, withFlock, without, type CloudSignInCapability, type CloudSignInMirror } from "../cloud-sign-in.js"
import { grokHome } from "@mako/sessions"
import { heavy } from "../../base/heavy-packages.js"
import { childInput } from "@mako/sessions/child-input"

/** Grok rotates an entry's `key`, `refresh_token` and `expires_at` in place; a key with no refresh token is the login itself. */
const GrokPrincipal = z.lazy(() => z.record(z.string(), z.object({
  key: z.string().optional(),
  refresh_token: z.string().optional(),
  user_id: z.string().optional(),
  principal_id: z.string().optional(),
  principal_type: z.string().optional(),
  team_id: z.string().optional(),
  auth_mode: z.string().optional(),
  oidc_issuer: z.string().optional(),
}).transform(({ key, refresh_token, ...principal }) => refresh_token === undefined ? { ...principal, key } : principal)))

/** The file Grok keeps the sign-in `env` runs on in: `GROK_AUTH_PATH`, else `auth.json` in its home. */
export function grokAuthPath(env: NodeJS.ProcessEnv): string {
  return (
    env.GROK_AUTH_PATH ??
    join(grokHome(env), "auth.json")
  )
}

/**
 * Grok keys its auth file by issuer and client; each entry carries the
 * signed-in email beside the token. Only the public identity is read.
 */
export function parseGrokAccounts(
  contents: string,
  path: string
): HarnessAccount[] {
  const logins = jsonFields(contents)
  for (const [, value] of logins) {
    const fields = valueFields(value)
    const email = stringValue(fields?.get("email"))
    if (email === undefined) continue
    // A team login under the email of a personal one is another account: the user and team say which.
    const user = stringValue(fields?.get("user_id")) ?? stringValue(fields?.get("principal_id"))
    const team = stringValue(fields?.get("team_id"))
    return [
      {
        harness: "grok",
        name: "default",
        email,
        ...(logins.size === 1 && user?.trim() && { portableIdentity: portableIdentity("grok", user, team ?? null) }),
        ...((user ?? team) !== undefined && { identity: `xai:${user ?? ""}:${team ?? ""}` }),
        dir: path,
        active: true,
        source: "cli",
      },
    ]
  }
  return []
}

const BillingSchema = z.lazy(() => z.object({
  subscription_tier: z.string().optional(),
  config: z
    .object({
      creditUsagePercent: z.number().optional(),
      currentPeriod: z
        .object({ start: z.string().optional(), end: z.string().optional() })
        .optional(),
      billingPeriodStart: z.string().optional(),
      billingPeriodEnd: z.string().optional(),
    })
    .optional(),
}))

/**
 * `_x.ai/billing`: one credit percentage over the current usage period,
 * weekly on today's subscriptions. The on-demand and prepaid amounts carry
 * no unit, so they stay unread until one is confirmed.
 */
export function parseGrokBilling(
  value: JsonValue
): Extract<AccountUsage, { status: "ok" }> {
  const billing = BillingSchema.parse(value)
  const config = billing.config
  const used = config?.creditUsagePercent
  const start = parseUsageReset(
    config?.currentPeriod?.start ?? config?.billingPeriodStart
  )
  const end = parseUsageReset(
    config?.currentPeriod?.end ?? config?.billingPeriodEnd
  )
  const windows: UsageWindow[] =
    used === undefined
      ? []
      : [
          {
            usedPercent: used,
            windowMinutes:
              start !== null && end !== null && end > start
                ? Math.round((end - start) / 60_000)
                : 0,
            resetsAt: end,
          },
        ]
  const usage: Extract<AccountUsage, { status: "ok" }> = {
    status: "ok",
    windows,
  }
  if (billing.subscription_tier !== undefined)
    usage.plan = billing.subscription_tier
  return usage
}

/**
 * Grok answers billing over its ACP agent without a session, so no session
 * is created and no MCP server starts: initialize, ask, exit.
 */
async function readGrokBilling(processes: DiscoveryProcesses, env: NodeJS.ProcessEnv, beforeSpawn?: () => Promise<boolean>): Promise<JsonValue> {
  const { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } = await heavy.acpSdk.load("grok billing")
  return processes.run(
    {
      command: "grok",
      beforeSpawn,
      args: ["agent", "--no-leader", "stdio"],
      env: { ...env, GROK_DISABLE_AUTOUPDATER: "1" },
      cwd: homedir(),
      timeoutMs: 20_000,
      priority: "background",
    },
    async ({ child }) => {
      const connection = new ClientSideConnection(
        () => ({
          requestPermission: async () => ({
            outcome: { outcome: "cancelled" },
          }),
          sessionUpdate: async () => {},
        }),
        ndJsonStream(acpWritable(childInput(child)), acpReadable(child.stdout))
      )
      await connection.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientInfo: { name: "mako", version: "0.0.1" },
        clientCapabilities: {},
      })
      // Grok's extension methods keep ACP's underscore prefix on the wire.
      return z.json().parse(await connection.extMethod("_x.ai/billing", {}))
    }
  )
}

/**
 * What would sign Grok in as someone else than the account's file: a key, a token, or an outside sign-in program and
 * the tokens it hands over (1.0.106's `GROK_AUTH_PROVIDER_*`). Grok takes any of them over its own sign-in.
 */
const AUTH_ENV = ["XAI_API_KEY", "GROK_CODE_XAI_API_KEY", "GROK_AUTH", "GROK_AUTH_PROVIDER_COMMAND", "GROK_AUTH_PROVIDER_ACCESS_TOKEN", "GROK_AUTH_PROVIDER_REFRESH_TOKEN"]

/**
 * Each account Mako keeps is one auth file in its own folder: Grok locks the
 * file beside itself, so two accounts never share a lock. Sessions, config
 * and skills stay in `~/.grok`, shared by every account.
 */
function accountAuthPath(root: AccountRoot, name: string): string {
  return join(root.dir("grok", name), "auth.json")
}

/**
 * Grok deletes its auth file when a refresh is refused, so who the account
 * was is kept beside it, without any token.
 */
const IdentitySchema = z.lazy(() => z.object({ email: z.string() }))
function identityPath(root: AccountRoot, name: string): string {
  return join(root.dir("grok", name), "identity.json")
}

async function fileLogin(path: string): Promise<HarnessAccount | undefined> {
  try {
    return parseGrokAccounts(await readFile(path, "utf8"), path)[0]
  } catch {
    return undefined
  }
}

async function managedAccounts(root: AccountRoot, selection: string | null): Promise<HarnessAccount[]> {
  const accounts: HarnessAccount[] = []
  for (const name of await readdir(root.provider("grok")).catch(() => [])) {
    if (name.startsWith(".") || loginPending(root.dir("grok", name))) continue
    const login = await fileLogin(accountAuthPath(root, name))
    const signedIn = login?.email
    const email = signedIn ?? await readFile(identityPath(root, name), "utf8")
      .then((contents) => IdentitySchema.parse(JSON.parse(contents)).email)
      .catch(() => undefined)
    const account: HarnessAccount = {
      harness: "grok",
      name,
      dir: accountAuthPath(root, name),
      active: selection === name,
      source: "mako",
      route: "managed",
    }
    if (email !== undefined) account.email = email
    if (login?.identity !== undefined) account.identity = login.identity
    if (login?.portableIdentity) account.portableIdentity = login.portableIdentity
    if (signedIn === undefined) account.signedOut = true
    accounts.push(account)
  }
  return accounts
}

async function accountEnv(root: AccountRoot, selection: string | null, base: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const env = { ...base }
  // The default account is Grok's own sign-in, the one its row names: a key left in the environment would run every
  // session as someone the person never chose. A key they mean is an account of its own (`withApiKeyAccounts`).
  for (const key of AUTH_ENV) delete env[key]
  // Every account shares the home Mako reads, named to Grok: left unset, a CLI that takes its home from the system's
  // profile folder (on Windows the known folder, whatever USERPROFILE says) could run in another home than the one
  // Mako lists and reads sessions from.
  env.GROK_HOME = grokHome(base)
  await mkdir(env.GROK_HOME, { recursive: true })
  if (!selection || selection === "default") return env
  if (!existsSync(root.dir("grok", selection)))
    throw new Error("The selected Grok account no longer exists. Choose another account in Settings → Agents.")
  if (!existsSync(accountAuthPath(root, selection)))
    throw new HostFailureError("auth", "The selected Grok account is signed out. Sign in again in Settings → Agents.")
  env.GROK_AUTH_PATH = accountAuthPath(root, selection)
  return env
}

/** Grok's own browser sign-in, written to the account's file; a new folder, or the file of an account whose login lapsed. */
async function prepareAccountLogin(root: AccountRoot, { name, renew }: AccountLoginTarget): Promise<AccountLoginLaunch> {
  const base = childProcessEnv(process.env)
  const executable = grokExecutable(base)
  if (!executable) throw new Error("Grok isn't installed. Install it, then sign in.")
  const dir = renew ? await root.renewal("grok", name, "Grok") : await root.started("grok", name, async (made) => made)
  const env: NodeJS.ProcessEnv = { ...base, GROK_AUTH_PATH: join(dir, "auth.json"), GROK_DISABLE_AUTOUPDATER: "1" }
  for (const key of AUTH_ENV) delete env[key]
  return { kind: "command", executable, args: ["login", "--oauth"], env, paste: "address" }
}

/** Grok has no status command: the file it wrote, naming who signed in, is the proof. */
async function confirmAccountLogin(root: AccountRoot, { name }: AccountLoginTarget): Promise<void> {
  const email = (await fileLogin(accountAuthPath(root, name)))?.email
  if (email === undefined) throw new Error("Grok finished, but no login was saved. Try again.")
  await publishFile(identityPath(root, name), JSON.stringify({ email }), { mode: 0o600 })
}

async function accountUsage(root: AccountRoot, processes: DiscoveryProcesses, name: string, claim?: () => Promise<boolean>): Promise<AccountUsage> {
  const base = childProcessEnv(process.env)
  if (!grokExecutable(base)) {
    if (claim) throw new ProbeDeferred()
    return { status: "unavailable", detail: "Install Grok to see its usage" }
  }
  let env: NodeJS.ProcessEnv
  if (name === "default") {
    if ((await fileLogin(grokAuthPath(process.env)))?.email === undefined) return { status: "missing-credentials" }
    env = base
  } else {
    if (!existsSync(accountAuthPath(root, name))) return { status: "missing-credentials" }
    env = await accountEnv(root, name, base)
  }
  try {
    return parseGrokBilling(await readGrokBilling(processes, env, claim))
  } catch (error) {
    if (claim) throw error
    return { status: "error", detail: "Grok did not report billing." }
  }
}

/** One issuer's entry in Grok's auth file, every field kept. */
const GrokEntrySchema = z.lazy(() => z.object({ key: z.string().min(1) }).catchall(z.json()))

/**
 * Grok's auth file, each entry without its refresh token: Grok deletes the
 * file when a refresh is refused, so a machine never tries one. Its key
 * lapses at the entry's `expires_at`, about six hours after Grok refreshed.
 */
/** The only issuer whose sign-in Mako Cloud refreshes; entries for others stay this Mac's alone. */
const XAI_ISSUER = "https://auth.x.ai"

/** An x.ai entry, as the mirror reads it: who it is and its refresh token, every other field kept. */
const XaiEntrySchema = z.lazy(() => z.object({
  oidc_issuer: z.literal(XAI_ISSUER),
  refresh_token: z.string().min(1).optional(),
  user_id: z.string().min(1).optional(),
  email: z.string().min(1).optional(),
}).catchall(z.json()))
const DeviceEntry = z.lazy(() => z.object({
  oidc_issuer: z.literal(XAI_ISSUER),
  key: z.string().regex(/^[^\s\0]+$/),
  email: z.string().min(1),
  user_id: z.string().min(1).optional(),
  principal_id: z.string().min(1).optional(),
  team_id: z.string().min(1).optional(),
  expires_at: z.union([z.number(), z.string()]).optional(),
}))
type XaiEntry = { id: string; entry: z.infer<typeof XaiEntrySchema> }

/** The auth file's x.ai entries: the one the cloud can share, when there's exactly one. */
function xaiEntries(auth: Record<string, JsonValue>): XaiEntry[] {
  return Object.entries(auth).flatMap(([id, value]): XaiEntry[] => {
    const parsed = XaiEntrySchema.safeParse(value)
    return parsed.success ? [{ id, entry: parsed.data }] : []
  })
}

function grokRefreshToken(payload: Record<string, JsonValue>): string | null {
  const entries = xaiEntries(objectValue(payload.auth) ?? {})
  return entries.length === 1 ? (entries[0]?.entry.refresh_token ?? null) : null
}

/**
 * Grok's auth file. Grok takes a `flock` beside it, and every refresh of Grok's reads the file again first, under
 * that lock, and runs on a newer pair it finds; the check and one rename are what a write needs. One that finds the
 * lock held past its wait refreshes nothing ("returning transient to avoid refresh token reuse", Grok 1.0.46), so
 * holding it while the cloud's pair is written is Grok's own protocol between its processes.
 */
const grokMirror: CloudSignInMirror = {
  token: grokRefreshToken,
  principal(payload) {
    const entries = xaiEntries(objectValue(payload.auth) ?? {})
    return entries.length === 1 ? (entries[0]?.entry.user_id ?? entries[0]?.entry.email ?? null) : null
  },
  hold: (env, work, waitMs) => withFlock(`${grokAuthPath(env)}.lock`, work, waitMs),
  async write(env, chain, expected) {
    const given = xaiEntries(objectValue(chain.payload.auth) ?? {})
    if (given.length !== 1 || !grokRefreshToken(chain.payload)) throw new Error("Grok's sign-in from Mako Cloud has no single x.ai entry")
    const path = grokAuthPath(env)
    const contents = await readOptionalFile(path)
    const current = contents === null ? {} : (objectValue(JSON.parse(contents)) ?? {})
    if (xaiEntries(current).length > 1) return false
    const held = grokRefreshToken({ auth: current })
    if ((held ? chainFingerprint(held) : null) !== expected) return false
    const others = Object.fromEntries(Object.entries(current).filter(([, value]) => objectValue(value)?.oidc_issuer !== XAI_ISSUER))
    const [{ id, entry }] = given
    await replaceFile(path, JSON.stringify({ ...others, [id]: { ...objectValue(current[id]), ...entry } }, null, 2))
    return true
  },
}

export const grokCloudSignIn: CloudSignInCapability = {
  mirror: grokMirror,
  async export(env) {
    const path = grokAuthPath(env)
    const contents = await readOptionalFile(path)
    if (contents === null) return null
    const entries: Record<string, JsonValue> = {}
    let expiresAt: string | null = null
    for (const [issuer, value] of Object.entries(objectValue(JSON.parse(contents)) ?? {})) {
      const parsed = GrokEntrySchema.safeParse(value)
      if (!parsed.success) continue
      const entry = parsed.data
      entries[issuer] = without(entry, "refresh_token")
      const lapses = instant(entry.expires_at)
      if (lapses && (!expiresAt || lapses < expiresAt)) expiresAt = lapses
    }
    if (!Object.keys(entries).length) return null
    return { label: parseGrokAccounts(contents, path)[0]?.email ?? null, expiresAt, payload: { auth: entries } }
  },
  async chain(env) {
    const path = grokAuthPath(env)
    const contents = await readOptionalFile(path)
    if (contents === null) return null
    // The cloud refreshes x.ai's sign-in alone; another issuer's entry stays here.
    const auth = Object.fromEntries(Object.entries(objectValue(JSON.parse(contents)) ?? {}).filter(([, entry]) => GrokEntrySchema.safeParse(entry).success && objectValue(entry)?.oidc_issuer === XAI_ISSUER))
    if (!Object.keys(auth).length) return null
    return { label: parseGrokAccounts(contents, path)[0]?.email ?? null, payload: { auth } }
  },
  remove: (place) => removeSecret(place, join(".grok", "auth.json")),
  async install(payload, place) {
    const auth = objectValue(payload.auth)
    if (!auth || !Object.keys(auth).length) throw new Error("Grok's sign-in has no key")
    await placeSecret(place, join(".grok", "auth.json"), JSON.stringify(auth, null, 2))
  },
}

/** Grok's accounts: its own login, and those Mako keeps in `root`. */
export function grokAccountCapability(root: AccountRoot, processes: DiscoveryProcesses): SelectableAccountCapability {
  const probes = new UsageProbes("grok", root)
  const path = (name: string) => name === "default" ? grokAuthPath(process.env) : accountAuthPath(root, name)
  const inspect = async (name: string) => {
    const raw = await readOptionalFile(path(name))
    if (!raw) return null
    const auth = objectValue(JSON.parse(raw))
    if (!auth) return null
    const logins = xaiEntries(auth)
    const entry = logins[0]?.entry
    const login = GrokEntrySchema.safeParse(entry)
    if (logins.length !== 1 || !entry?.refresh_token || !login.success) return null
    const expires = instant(entry.expires_at)
    return {
      revision: credentialFingerprint([login.data.key, entry.refresh_token]),
      fingerprint: chainFingerprint(entry.refresh_token),
      expiresAt: expires ? Date.parse(expires) : undefined,
    }
  }
  const read = async (name: string, renewal = false): Promise<AccountUsage> => {
    const pair = await inspect(name)
    if (!pair && !renewal) return accountUsage(root, processes, name)
    const result = pair && await probes.nativeUsage(path(name), pair, claim => accountUsage(root, processes, name, claim), () => inspect(name))
    return result ?? { status: "unavailable", detail: "Grok did not report billing." }
  }
  return {
    provider: "grok",
    mode: "selectable",
    nativeLogin: true,
    label: "Grok",
    keyName: "xAI API key",
    keyModels: { url: "https://api.x.ai/v1", auth: "bearer" },
    loginCommand: "grok login",
    async listAccounts(selection) {
      const path = grokAuthPath(process.env)
      const own = await readFile(path, "utf8")
        .then((contents) => parseGrokAccounts(contents, path))
        .catch(() => [])
      return [
        ...own.map((account) => ({ ...account, active: !selection })),
        ...await managedAccounts(root, selection),
      ]
    },
    accountEnv: (selection, base) => accountEnv(root, selection, base),
    prepareAccountLogin: (target) => prepareAccountLogin(root, target),
    confirmAccountLogin: (target) => confirmAccountLogin(root, target),
    removeAccount: async (name) => {
      if (name === "default") throw new Error("The default account is Grok's own login")
      await rm(root.dir("grok", name), { recursive: true, force: true })
      return {}
    },
    selectedAccount: (selection, env) => ({ name: selection ?? "default", dir: grokAuthPath(env) }),
    credentialRevision: async (name, env = process.env) =>
      principalFingerprint(await readOptionalFile(name === "default" ? grokAuthPath(env) : accountAuthPath(root, name)), GrokPrincipal),
    accountUsage: name => read(name).catch(() => ({ status: "error", detail: "Grok did not report billing." })),
    usageProbes: probes,
    renewal: {
      leadMs: 5 * 60_000,
      async inspect(name) {
        const pair = await inspect(name)
        return pair?.expiresAt ? { ...pair, expiresAt: pair.expiresAt } : null
      },
    },
    refreshForExport: async name => { await read(name, true) },
    shownReads: { everyMs: 5 * 60_000, reason: "Each read of its billing starts a Grok agent and opens a session on it." },
    deviceAccounts: {
      read: name => grokCloudSignIn.export(name === "default" ? process.env : { GROK_AUTH_PATH: accountAuthPath(root, name) }),
      identity(payload) {
        const [login] = xaiEntries(objectValue(payload.auth) ?? {})
        if (!login?.entry.email || !GrokEntrySchema.safeParse(login.entry).success || grokRefreshToken(payload) || Object.keys(objectValue(payload.auth) ?? {}).length !== 1) return null
        const entry = DeviceEntry.safeParse(login.entry).data
        if (!entry || !login.id || login.id === "__proto__") return null
        const expiresAt = instant(entry.expires_at)
        if (entry.expires_at !== undefined && !expiresAt) return null
        const principal = JSON.stringify([entry.user_id ?? entry.principal_id ?? entry.email, entry.team_id])
        return { kind: "chain", principal, payload: { auth: { [login.id]: entry } }, expiresAt }
      },
      create: (name, signIn) => root.imported("grok", name, async () => {
        await replaceFile(accountAuthPath(root, name), JSON.stringify(signIn.payload.auth))
      }),
      update: (name, signIn) => replaceFile(accountAuthPath(root, name), JSON.stringify(signIn.payload.auth)),
    },
    cloudSignIn: grokCloudSignIn,
  }
}

/** A key session cannot pick up the active Grok subscription's session token. */
export async function grokKeyEnvironment(key: string, base: NodeJS.ProcessEnv, dir: string): Promise<NodeJS.ProcessEnv> {
  const env = { ...base }
  for (const variable of AUTH_ENV) delete env[variable]
  await mkdir(dir, { mode: 0o700, recursive: true })
  return { ...env, XAI_API_KEY: key, GROK_AUTH_PATH: join(dir, "auth.json") }
}
