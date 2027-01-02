import { UsageProbes } from "../usage-probes.js"
import type { AccountUsage } from "../../contracts/accounts.js"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readdir, readFile, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { z } from "zod"
import { AGY_CLI_DATA, AGY_RUNS, agyDataDirectory, agySignInDirectory } from "@mako/sessions"
import { cloudKeyPayload, isApiKeyAccount, withApiKeyAccounts } from "../api-key-accounts.js"
import { readOptionalFile, cleanAccountName, credentialFingerprint, KeyTokens, loginPending, type AccountRoot } from "../accounts-common.js"
import type { AccountLoginLaunch, AccountLoginTarget } from "../account-capability.js"
import type { Secrets } from "../../base/secrets.js"
import { chainFingerprint, instant, type CloudSignInCapability } from "../cloud-sign-in.js"
import type { HarnessAccount } from "../../contracts/accounts.js"
import { publishFile } from "../../base/published-files.js"
import { HostFailureError } from "../../contracts/provider-failure.js"
import { childProcessEnv } from "../../base/child-environment.js"
import { hostWarn } from "../../base/host-log.js"
import { entryAt } from "../../base/links.js"
import { SIGN_IN_FILE, withAgyUsageHome } from "./links.js"
import { agyExecutable } from "./executable.js"
import { ensureAgyAccountDirectory } from "./account-directory.js"
import { readAgyUsage, runAgyUsage } from "./usage.js"
import { accountKind, agyKindSignIn, ANTIGRAVITY_KINDS, kindEnv, kindPlan, kindSignedIn, readAccountKind, writeAccountKind, writeAgySettings, type AgyAccountKind } from "./account-kinds.js"

/**
 * Antigravity in the cloud runs on a Gemini API key: a key account's, through the path every key-taking harness shares
 * (`withApiKeyAccounts`), or the `GEMINI_API_KEY` this Mac's own sign-in runs under. agy keeps a Google sign-in in the
 * system keychain, or for an account Mako keeps in a file of its own. Only the person's devices can share the access
 * in that file. Agent Platform uses this computer's Google Cloud credentials.
 */
const antigravityCloudSignIn: CloudSignInCapability = {
  async export(env) {
    const key = env.GEMINI_API_KEY?.trim()
    return key ? { label: null, expiresAt: null, payload: cloudKeyPayload(key) } : null
  },
  async install() {
    throw new Error("Antigravity's sign-in on a machine is a Gemini API key")
  },
  remove: async () => false,
  unshared: "Cloud Threads run Antigravity on a Gemini API key. Cloud machines cannot use Google, Gemini Enterprise or Agent Platform sign-ins.",
}

/** What would sign agy in as someone else than an account's own sign-in: a key, Google's other credentials, a gateway. */
function withoutOtherSignIns(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const name of Object.keys(next)) {
    const variable = name.toUpperCase()
    if (variable.startsWith("AGY_LLM_GATEWAY_") || ["GOOGLE_GEMINI_BASE_URL", "GOOGLE_VERTEX_BASE_URL", "GOOGLE_GENAI_USE_VERTEXAI",
      "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_API_KEY", "GEMINI_API_KEY", "ANTIGRAVITY_HARNESS_PATH", "MAKO_AGY_DATA_DIRECTORY",
      "AGY_CLI_FORCE_FILE_TOKEN_STORAGE"].includes(variable)) delete next[name]
  }
  return next
}

const geminiFolder = (env: NodeJS.ProcessEnv) => env.GEMINI_HOME || join(env.HOME || homedir(), ".gemini")

/**
 * Where agy keeps a Google sign-in it's told to keep in a file (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE`): in the app data dir
 * it runs on. Traced on agy 1.5.19 and 1.5.22 in a scratch home: `agy acp --app-data-dir <dir>` reads
 * `<dir>/antigravity-oauth-token` as its sign-in starts, `agy acp --login --app-data-dir <dir>` runs Google's sign-in for
 * it, and `agy usage` reads `antigravity-cli`'s. So each Google sign-in Mako keeps beside the default one is an app
 * data dir of its own (`agySignInDirectory`), whose conversations are the shared store's.
 */
const signInFile = (env: NodeJS.ProcessEnv, name: string) => join(geminiFolder(env), agySignInDirectory(name), SIGN_IN_FILE)

/** The folder a cloud machine keeps its given key's state in (`withApiKeyAccounts`): never a Google sign-in. */
const NOT_SIGN_INS = new Set(["cloud-key"])
const isSignInName = (name: string) => !name.startsWith(".") && !isApiKeyAccount(name) && !NOT_SIGN_INS.has(name)

/** The environment a Google sign-in Mako keeps runs on: its own app data dir, its sign-in in a file there. */
async function signInEnv(name: string, base: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  const env = { ...withoutOtherSignIns(base), MAKO_AGY_DATA_DIRECTORY: agySignInDirectory(name), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" }
  // A name agy's folder can't carry would read as the default store, and run as the default sign-in.
  if (agyDataDirectory(env) !== agySignInDirectory(name)) throw new Error("This Antigravity account's name can't be used. Remove it and sign in again under another name.")
  await ensureAgyAccountDirectory(geminiFolder(env), agySignInDirectory(name))
  return env
}

const RenewableToken = z.lazy(() => z.object({
  token: z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expiry: z.string().optional() }),
}))

const DeviceSignIn = z.lazy(() => z.object({
  auth_method: z.enum(["consumer", "business"]),
  id_token_email: z.string().trim().min(1),
  token: z.object({
    access_token: z.string().min(1),
    token_type: z.string().optional(),
    expiry: z.string().optional(),
  }),
}))

/**
 * The Google account a sign-in file is for, as agy writes it there: `{ auth_method, id_token_email, token }` (agy 1.5.24,
 * read by T3 Code in a scratch home; a refresh keeps it, and fills it again from Google's ID token if it's gone). A label
 * for the person, never what tells two sign-ins apart.
 */
const SignInFile = z.lazy(() => z.object({ id_token_email: z.string() }))
async function signInEmail(file: string): Promise<string | undefined> {
  try {
    const email = SignInFile.safeParse(JSON.parse(await readFile(file, "utf8"))).data?.id_token_email.trim()
    return email || undefined
  } catch {
    return undefined
  }
}

/**
 * Each sign-in Mako keeps, by its kind: a Google or Gemini Enterprise one by the email its file names, told apart by
 * kind so one person's two licenses stay two accounts; an Agent Platform one by the project and location it bills.
 */
async function managedSignIns(root: AccountRoot, selection: string | null): Promise<HarnessAccount[]> {
  const accounts: HarnessAccount[] = []
  const env = childProcessEnv(process.env)
  for (const name of await readdir(root.provider("antigravity")).catch(() => [])) {
    if (!isSignInName(name) || loginPending(root.dir("antigravity", name))) continue
    if (!(await stat(root.dir("antigravity", name)).catch(() => null))?.isDirectory()) continue
    const appData = join(geminiFolder(env), agySignInDirectory(name))
    const account: HarnessAccount = { harness: "antigravity", name, dir: appData, active: selection === name, source: "mako", route: "managed" }
    const kind = await readAccountKind(root.dir("antigravity", name)).catch(() => undefined)
    const plan = kindPlan(kind)
    if (plan) account.plan = plan
    if (kind) account.kind = kind.kind
    if (kind?.kind === "agent-platform") {
      account.label = `${kind.project} · ${kind.location}`
      if (!kindSignedIn(kind, appData, signInFile(env, name))) account.signedOut = true
      accounts.push(account)
      continue
    }
    const email = await signInEmail(signInFile(env, name))
    if (email) {
      account.email = email
      account.identity = `${kind?.kind ?? "google"}:${email.toLowerCase()}`
    } else if (!existsSync(signInFile(env, name))) account.signedOut = true
    accounts.push(account)
  }
  return accounts
}

/**
 * agy's own Google sign-in (`agy acp --login`), kept in the account's own app data dir: a new account, or one whose
 * sign-in lapsed. An account of another kind signs in through ACP's `authenticate` instead (`agyKindSignIn`), its kind
 * kept beside it so signing in again asks the same.
 */
async function prepareAccountLogin(root: AccountRoot, { name, renew, kind: asked }: AccountLoginTarget): Promise<AccountLoginLaunch> {
  const base = childProcessEnv(process.env)
  const executable = agyExecutable(base)
  if (!executable) throw new Error("Antigravity isn't installed. Install it, then sign in.")
  const account = renew ? name : cleanAccountName(name)
  if (!isSignInName(account)) throw new Error("Pick a different account name")
  const dir = root.dir("antigravity", account)
  let kind: AgyAccountKind | undefined
  if (renew) {
    kind = await readAccountKind(await root.renewal("antigravity", account, "Antigravity"))
  } else {
    // What the person typed is checked before anything is made.
    kind = asked && await accountKind(asked.id, asked.fields)
    await root.started("antigravity", account, async (made) => {
      if (kind) await writeAccountKind(made, kind)
    })
  }
  const env = { ...kindEnv(kind, await signInEnv(account, base), base), AGY_CLI_DISABLE_AUTO_UPDATE: "true" }
  if (kind) {
    await writeAgySettings(join(geminiFolder(env), agySignInDirectory(account)), kind)
    return agyKindSignIn({ kind, executable, env, appData: agySignInDirectory(account), dir })
  }
  // It opens Google's page itself and reads back the code that page shows, or the address it ends on.
  return { kind: "command", executable, args: ["acp", "--login", "--app-data-dir", agySignInDirectory(account)], env, paste: "code" }
}

/**
 * Each account the person keeps is a way agy signs in, and all of them work on one conversation store: the default
 * (the terminal's own sign-in, in agy's default app data dir), Google sign-ins Mako keeps (each in an app data dir of its
 * own, its sign-in in a file there), and saved Gemini API keys (`withApiKeyAccounts`, each an app data dir of its own).
 * An account's folder holds its sign-in and agy's state; its conversations are the shared store's
 * (`ensureAgyAccountDirectory`), so a conversation goes on under another account with `session/load`.
 */
export function antigravityAccounts(root: AccountRoot, secrets: Secrets) {
  // The default account's key, if any, is the person's environment's: Mako keeps no version of it.
  const keyTokens = new KeyTokens()
  // Usage output Mako can't read says so in the log once for each outline of it, not on every read.
  const unreadOutlines = new Set<string>()
  const unread = (seen: string) => {
    if (unreadOutlines.has(seen)) return
    unreadOutlines.add(seen)
    hostWarn("antigravity", "`agy usage --json` printed output Mako doesn't read", { seen })
  }
  const probes = new UsageProbes("antigravity", root)
  const inspect = async (name: string) => {
    if (!name || name === "default" || (await readAccountKind(root.dir("antigravity", name)))?.kind === "agent-platform") return null
    const raw = await readOptionalFile(signInFile(childProcessEnv(process.env), name))
    if (!raw) return null
    const token = RenewableToken.safeParse(JSON.parse(raw)).data?.token
    if (!token) return null
    const expires = instant(token.expiry)
    return {
      revision: credentialFingerprint([token.access_token, token.refresh_token]),
      // The process-local revision changes on restart. Only the last confirmed
      // access on a reusable Google grant may renew again across profiles.
      reusableAccess: createHash("sha256").update(JSON.stringify([token.access_token, token.refresh_token])).digest("hex"),
      fingerprint: chainFingerprint(token.refresh_token),
      expiresAt: expires ? Date.parse(expires) : undefined,
    }
  }
  const usage = async (name: string, claim?: () => Promise<boolean>): Promise<AccountUsage> => {
    const base = childProcessEnv(process.env)
    if (!name || name === "default") return readAgyUsage(base, unread)
    const kind = await readAccountKind(root.dir("antigravity", name)).catch(() => undefined)
    if (kind?.kind === "agent-platform") return { status: "unavailable", detail: "Agent Platform bills its use to your Google Cloud project." }
    if (!existsSync(signInFile(base, name))) return { status: "missing-credentials" }
    const own = withoutOtherSignIns(base)
    return withAgyUsageHome(geminiFolder(own), agySignInDirectory(name), async (home) => {
      const gemini = join(home, ".gemini")
      if (kind) await writeAgySettings(join(gemini, AGY_CLI_DATA), kind)
      // Find agy in the person's environment, but give it only this account's sign-in.
      const env = { ...own, HOME: home, USERPROFILE: home, GEMINI_HOME: gemini, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" }
      return readAgyUsage(own, unread, (executable) => runAgyUsage(executable, env, claim), true)
    })
  }
  const read = async (name: string, renewal = false): Promise<AccountUsage> => {
    const pair = await inspect(name).catch(() => null)
    if (!pair && !renewal) return usage(name)
    const result = pair && await probes.nativeUsage(name, pair, claim => usage(name, claim), () => inspect(name))
    return result ?? { status: "unavailable", detail: "Antigravity did not report quota." }
  }
  return withApiKeyAccounts({
    provider: "antigravity", label: "Antigravity", mode: "selectable", keyName: "Gemini API key",
    // Google's OpenAI-compatible surface lists the Gemini API's models for a key.
    keyModels: { url: "https://generativelanguage.googleapis.com/v1beta/openai", auth: "bearer" },
    loginCommand: "agy acp --login",
    async listAccounts(selection) {
      return [
        { harness: "antigravity", name: "default", active: !selection || selection === "default", source: "cli", route: "native", dir: geminiFolder(process.env) },
        ...await managedSignIns(root, selection),
      ]
    },
    async accountEnv(name, env) {
      if (!name || name === "default") {
        // A key in the person's environment runs in Mako's folder for keys, whose conversations are the shared store's too.
        if (env.GEMINI_API_KEY) await ensureAgyAccountDirectory(geminiFolder(env), agyDataDirectory(env))
        return { ...env }
      }
      if (!existsSync(root.dir("antigravity", name))) throw new Error("This Antigravity account is no longer available. Choose another account in Settings → Agents.")
      const kind = await readAccountKind(root.dir("antigravity", name))
      const appData = join(geminiFolder(env), agySignInDirectory(name))
      if (!(kind ? kindSignedIn(kind, appData, signInFile(env, name)) : existsSync(signInFile(env, name))))
        throw new HostFailureError("auth", "This Antigravity account is signed out. Sign in again in Settings → Agents.")
      const launched = kindEnv(kind, await signInEnv(name, env), env)
      // agy starts signed in the way its settings name, so they're put back if anything changed them.
      if (kind) await writeAgySettings(appData, kind)
      return launched
    },
    selectedAccount: (name) => name && name !== "default" ? { name, dir: root.dir("antigravity", name) } : { name: "default" },
    credentialRevision: async (name, env = process.env, _hold, confirm) => {
      if (!name || name === "default") return credentialFingerprint([env.GEMINI_HOME ?? null, keyTokens.of(env.GEMINI_API_KEY)])
      const raw = await readFile(signInFile(env, name), "utf8").catch(() => null)
      if (raw && confirm) {
        const entry = DeviceSignIn.safeParse(JSON.parse(raw)).data
        if (entry) confirm(credentialFingerprint([JSON.stringify(entry)]))
      }
      return credentialFingerprint([agySignInDirectory(name), raw, await readFile(join(root.dir("antigravity", name), "kind.json"), "utf8").catch(() => null)])
    },
    shownReads: { everyMs: 5 * 60_000, reason: "Each read of its limits starts agy, a binary of over 200 MB." },
    // A saved key's account never reaches here (`withApiKeyAccounts` answers for it).
    accountUsage: async name => {
      const result = await read(name)
      return result.status === "error" ? { status: "error", detail: "Antigravity did not report quota." } : result
    },
    usageProbes: probes,
    renewal: {
      leadMs: 60_000,
      async inspect(name) {
        const pair = await inspect(name)
        return pair?.expiresAt ? { ...pair, expiresAt: pair.expiresAt } : null
      },
    },
    refreshForExport: async name => { await read(name, true) },
    nativeLogin: true,
    loginKinds: ANTIGRAVITY_KINDS,
    prepareAccountLogin: (target) => prepareAccountLogin(root, target),
    // agy has no status command for one app data dir: the sign-in file it wrote there is the proof, or for Agent
    // Platform, whose `authenticate` loaded its credentials, the settings it starts on.
    async confirmAccountLogin({ name }) {
      const env = childProcessEnv(process.env)
      const kind = await readAccountKind(root.dir("antigravity", name))
      const appData = join(geminiFolder(env), agySignInDirectory(name))
      if (!(kind ? kindSignedIn(kind, appData, signInFile(env, name)) : existsSync(signInFile(env, name))))
        throw new Error("Antigravity finished, but no sign-in was saved. Try again.")
    },
    async removeAccount(name) {
      if (!name || name === "default") throw new Error("The terminal owns this sign-in.")
      // Its own app data dir goes with it: its sign-in and agy's state, and the folders its launches ran in beside it
      // (`claimAgyRunDirectory`). Its conversations are links into the shared store, which a removal never follows, so
      // every conversation stays.
      const gemini = geminiFolder(childProcessEnv(process.env))
      const runs = join(gemini, AGY_RUNS)
      const parent = await entryAt(runs)
      if (parent && !parent.isDirectory()) throw new Error("Antigravity's launch folder points elsewhere.")
      await rm(join(runs, agySignInDirectory(name)), { recursive: true, force: true })
      await rm(join(gemini, agySignInDirectory(name)), { recursive: true, force: true })
      await rm(root.dir("antigravity", name), { recursive: true, force: true })
      return {}
    },
    deviceAccounts: {
      opaque: "chain",
      async read(name) {
        if (name === "default" || (await readAccountKind(root.dir("antigravity", name)))?.kind === "agent-platform") return null
        const raw = await readOptionalFile(signInFile(childProcessEnv(process.env), name))
        if (!raw) return null
        // Only the source has the refresh token. Application Default Credentials and service key paths stay local.
        const contents = JSON.parse(raw)
        const payload = DeviceSignIn.parse(contents)
        const refresh = RenewableToken.safeParse(contents).data?.token.refresh_token
        return { payload, label: payload.id_token_email, expiresAt: instant(payload.token.expiry), ...(refresh && { renewalFingerprint: createHash("sha256").update(refresh).digest("hex") }) }
      },
      identity(payload) {
        const parsed = DeviceSignIn.safeParse(payload)
        if (!parsed.success) return null
        const expiresAt = instant(parsed.data.token.expiry)
        if (parsed.data.token.expiry !== undefined && !expiresAt) return null
        return { kind: "chain", proof: credentialFingerprint([JSON.stringify(parsed.data)]), principal: parsed.data.auth_method + ":" + parsed.data.id_token_email.toLowerCase(), payload: parsed.data, expiresAt }
      },
      create: (name, signIn) => root.imported("antigravity", name, async dir => {
        const base = childProcessEnv(process.env)
        const appData = join(geminiFolder(base), agySignInDirectory(name))
        if (await entryAt(appData)) throw new Error("Antigravity already has a profile here.")
        const payload = DeviceSignIn.parse(signIn.payload)
        if (payload.auth_method === "business") {
          await writeAccountKind(dir, { kind: "enterprise" })
          await writeAgySettings(appData, { kind: "enterprise" })
        }
        await publishFile(signInFile(base, name), JSON.stringify(payload), { mode: 0o600, dirMode: 0o700, exclusive: true })
      }),
      update: (name, signIn) => publishFile(signInFile(childProcessEnv(process.env), name), JSON.stringify(DeviceSignIn.parse(signIn.payload)), { mode: 0o600 }),
    },
    cloudSignIn: antigravityCloudSignIn,
  }, root, secrets, async (key, env, dir) => {
    // A saved Gemini Developer API credential is scoped to Google.
    const next = { ...withoutOtherSignIns(env), GEMINI_API_KEY: key, MAKO_AGY_DATA_DIRECTORY: "mako-antigravity-" + basename(dir) }
    await ensureAgyAccountDirectory(geminiFolder(next), agyDataDirectory(next))
    return next
  })
}
