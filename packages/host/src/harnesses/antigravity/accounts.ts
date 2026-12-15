import { existsSync } from "node:fs"
import { lstat, mkdir, readdir, readFile, rename, rm, stat, symlink } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { z } from "zod"
import { AGY_RUNS, agyDataDirectory, agySignInDirectory } from "@mako/sessions"
import { cloudKeyPayload, isApiKeyAccount, withApiKeyAccounts } from "../api-key-accounts.js"
import { cleanAccountName, credentialFingerprint, KeyTokens, loginPending, markLoginPending, type AccountRoot } from "../accounts-common.js"
import type { AccountLoginLaunch, AccountLoginTarget } from "../account-capability.js"
import type { Secrets } from "../../base/secrets.js"
import type { CloudSignInCapability } from "../cloud-sign-in.js"
import type { HarnessAccount } from "../../contracts/accounts.js"
import { HostFailureError } from "../../contracts/provider-failure.js"
import { localWords } from "@mako/protocol/computer-words"
import { childProcessEnv } from "../../base/child-environment.js"
import { hostWarn } from "../../base/host-log.js"
import { errorMessage } from "../../base/error-message.js"
import { agyExecutable } from "./executable.js"
import { ensureAgyAccountDirectory } from "./account-directory.js"
import { readAgyUsage, runAgyUsage } from "./usage.js"
import { accountKind, agyKindSignIn, ANTIGRAVITY_KINDS, kindEnv, kindPlan, kindSignedIn, readAccountKind, writeAccountKind, writeAgySettings, type AgyAccountKind } from "./account-kinds.js"

/**
 * Antigravity in the cloud runs on a Gemini API key: a key account's, through the path every key-taking harness shares
 * (`withApiKeyAccounts`), or the `GEMINI_API_KEY` this Mac's own sign-in runs under. agy keeps a Google sign-in in the
 * system keychain, or for an account Mako keeps in a file of its own on this Mac, so a Google sign-in stays here; so
 * does a Gemini Enterprise one, whose refresh token agy renews in place (two copies would spend each other's), and an
 * Agent Platform one, whose credentials are the person's Google Cloud credentials on this Mac.
 */
export const antigravityCloudSignIn: CloudSignInCapability = {
  async export(env) {
    const key = env.GEMINI_API_KEY?.trim()
    return key ? { label: null, expiresAt: null, payload: cloudKeyPayload(key) } : null
  },
  async install() {
    throw new Error("Antigravity's sign-in on a machine is a Gemini API key")
  },
  remove: async () => false,
  unshared: localWords("Cloud Threads run Antigravity on a Gemini API key; a Google, Gemini Enterprise or Agent Platform sign-in stays on this Mac."),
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
const SIGN_IN_FILE = "antigravity-oauth-token"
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

/**
 * `agy usage` reads only `antigravity-cli`'s sign-in, so another sign-in's quota is read in a home of its own whose
 * `antigravity-cli` links that sign-in's file. A refresh agy makes there replaces the link with the new file, which then
 * goes back where the account keeps it.
 */
async function signInUsage(root: AccountRoot, name: string, env: NodeJS.ProcessEnv, kind: AgyAccountKind | undefined): Promise<{ env: NodeJS.ProcessEnv; done(): Promise<void> }> {
  const home = join(root.dir("antigravity", name), "usage-home")
  const own = signInFile(env, name)
  const placed = join(home, ".gemini", "antigravity-cli", SIGN_IN_FILE)
  await mkdir(dirname(placed), { recursive: true, mode: 0o700 })
  // An Enterprise sign-in is read the way it signs in.
  if (kind) await writeAgySettings(dirname(placed), kind)
  const there = await lstat(placed).catch(() => null)
  if (there && !there.isSymbolicLink()) await rm(placed, { force: true })
  if (!there?.isSymbolicLink()) await symlink(own, placed)
  return {
    // agy on Windows finds its home from USERPROFILE, not HOME.
    env: { ...env, HOME: home, USERPROFILE: home, GEMINI_HOME: join(home, ".gemini"), AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" },
    async done() {
      const after = await lstat(placed).catch(() => null)
      if (!after || after.isSymbolicLink()) return
      try {
        await rename(placed, own)
      } catch (error) {
        hostWarn("antigravity", "a sign-in agy refreshed while reading usage wasn't kept", { error: errorMessage({ error }) })
      }
    },
  }
}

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
      account.identity = `agent-platform:${kind.project}:${kind.location}:${kind.credentials ?? "adc"}`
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
    if (!existsSync(dir)) throw new Error("That Antigravity account is gone. Refresh to see your accounts.")
    kind = await readAccountKind(dir)
  } else {
    // What the person typed is checked before anything is made.
    kind = asked && await accountKind(asked.id, asked.fields)
    await mkdir(root.provider("antigravity"), { recursive: true, mode: 0o700 })
    await mkdir(dir, { mode: 0o700 })
    await markLoginPending(dir).then(() => kind && writeAccountKind(dir, kind)).catch(async (error) => {
      await rm(dir, { recursive: true, force: true })
      throw error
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
    credentialRevision: async (name, env = process.env) => name && name !== "default"
      ? credentialFingerprint([agySignInDirectory(name), await readFile(signInFile(env, name), "utf8").catch(() => null),
        await readFile(join(root.dir("antigravity", name), "kind.json"), "utf8").catch(() => null)])
      : credentialFingerprint([env.GEMINI_HOME ?? null, keyTokens.of(env.GEMINI_API_KEY)]),
    shownReads: { everyMs: 5 * 60_000, reason: "Each read of its limits starts agy, a binary of over 200 MB." },
    // A saved key's account never reaches here (`withApiKeyAccounts` answers for it).
    async accountUsage(name) {
      const base = childProcessEnv(process.env)
      if (!name || name === "default") return readAgyUsage(base, unread)
      const kind = await readAccountKind(root.dir("antigravity", name)).catch(() => undefined)
      if (kind?.kind === "agent-platform") return { status: "unavailable", detail: "Agent Platform bills its use to your Google Cloud project." }
      if (!existsSync(signInFile(base, name))) return { status: "missing-credentials" }
      const own = withoutOtherSignIns(base)
      const usage = await signInUsage(root, name, own, kind)
      try {
        // agy is found as the person's environment finds it; the read runs in the account's own home.
        return await readAgyUsage(own, unread, (executable) => runAgyUsage(executable, usage.env))
      } finally {
        await usage.done()
      }
    },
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
      await rm(join(gemini, agySignInDirectory(name)), { recursive: true, force: true })
      await rm(join(gemini, AGY_RUNS, agySignInDirectory(name)), { recursive: true, force: true })
      await rm(root.dir("antigravity", name), { recursive: true, force: true })
      return {}
    },
    cloudSignIn: antigravityCloudSignIn,
  }, root, secrets, async (key, env, dir) => {
    // A saved Gemini Developer API credential is scoped to Google.
    const next = { ...withoutOtherSignIns(env), GEMINI_API_KEY: key, MAKO_AGY_DATA_DIRECTORY: "mako-antigravity-" + basename(dir) }
    await ensureAgyAccountDirectory(geminiFolder(next), agyDataDirectory(next))
    return next
  })
}
