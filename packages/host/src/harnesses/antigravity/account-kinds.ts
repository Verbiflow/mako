import { existsSync } from "node:fs"
import { mkdir, readFile, rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { z } from "zod"
import { childInput } from "@mako/sessions/child-input"
import type { AccountKindInfo } from "../../contracts/accounts.js"
import type { AccountLoginTask } from "../account-capability.js"
import { heavy } from "../../base/heavy-packages.js"
import { publishFile } from "../../base/published-files.js"
import { environmentForExecutable } from "../../base/executable.js"
import { onWindows } from "../../base/platform.js"
import { acpReadable, acpWritable } from "../acp-stream.js"
import { endProviderProcess, spawnProviderProcess } from "../provider-process.js"

/**
 * The ways an Antigravity account signs in beside a Google sign-in and a Gemini API key, as agy 1.5.22's ACP `initialize`
 * offers them (read in a scratch home on 2026-12-05): `oauth-business`, "Log in with Gemini Enterprise", Google's sign-in
 * for an Enterprise license; and `agent-platform`, "Gemini Enterprise Agent Platform (formerly Vertex AI) with
 * Application Default Credentials", billed to a Google Cloud project. Each asks only for what it needs: Enterprise
 * nothing (its license is picked on Google's page), Agent Platform the project and location agy calls, and a service
 * account key if Application Default Credentials aren't the ones to use.
 */
export const ANTIGRAVITY_KINDS: AccountKindInfo[] = [
  { id: "enterprise", label: "Gemini Enterprise", action: "Sign in with Gemini Enterprise", fields: [], browser: true },
  {
    id: "agent-platform", label: "Agent Platform", action: "Use Agent Platform",
    fields: [
      { id: "project", label: "Google Cloud project ID", placeholder: "my-project" },
      { id: "location", label: "Location", value: "global" },
      { id: "credentials", label: "Service account key", placeholder: "/path/to/key.json", optional: true,
        hint: "Leave empty to use the Application Default Credentials from gcloud auth application-default login." },
    ],
  },
]

/** How an account Mako keeps signs in, kept beside it (`kind.json`); a Google sign-in keeps none. */
const AccountKind = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("enterprise") }),
  z.object({ kind: z.literal("agent-platform"), project: z.string(), location: z.string(), credentials: z.string().optional() }),
]))
export type AgyAccountKind = z.infer<typeof AccountKind>
const KIND_FILE = "kind.json"

export async function readAccountKind(dir: string): Promise<AgyAccountKind | undefined> {
  const text = await readFile(join(dir, KIND_FILE), "utf8").catch(() => undefined)
  if (text === undefined) return undefined
  try { return AccountKind.parse(JSON.parse(text)) }
  catch { throw new Error("This Antigravity account's settings can't be read. Remove it and add it again.") }
}

export async function writeAccountKind(dir: string, kind: AgyAccountKind): Promise<void> {
  await publishFile(join(dir, KIND_FILE), JSON.stringify(kind), { mode: 0o600 })
}

// Google Cloud's own rules: a project ID (a domain-scoped one too) and a region or multi-region such as `global`.
const PROJECT = /^(?:[a-z0-9.-]+:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/
const LOCATION = /^[a-z][a-z0-9-]{1,39}$/

/** What the person typed for a kind, checked before anything is written; a key file must be there. */
export async function accountKind(id: string, fields: Readonly<Record<string, string>>): Promise<AgyAccountKind> {
  if (id === "enterprise") return { kind: "enterprise" }
  if (id !== "agent-platform") throw new Error("Antigravity doesn't sign in that way.")
  const project = fields.project?.trim() ?? ""
  const location = fields.location?.trim() || "global"
  if (!PROJECT.test(project)) throw new Error("Enter the Google Cloud project's ID, such as my-project.")
  if (!LOCATION.test(location)) throw new Error("Enter a Google Cloud location, such as global or us-central1.")
  const typed = fields.credentials?.trim()
  if (!typed) return { kind: "agent-platform", project, location }
  const credentials = typed.startsWith("~/") ? join(homedir(), typed.slice(2)) : typed
  if (!isAbsolute(credentials) || !(await stat(credentials).catch(() => null))?.isFile())
    throw new Error("No service account key is at that path. Enter the full path to its JSON file.")
  return { kind: "agent-platform", project, location, credentials }
}

/** What the account's row says of it beside the email a Google sign-in shows. */
export function kindPlan(kind: AgyAccountKind | undefined): string | undefined {
  return kind && ANTIGRAVITY_KINDS.find((entry) => entry.id === kind.kind)?.label
}

/** agy's `settings.json` as far as Mako writes it; every other key agy keeps there passes through. */
const AgySettings = z.lazy(() => z.looseObject({ auth: z.looseObject({}).optional(), gcp: z.unknown().optional() }))

/** The settings a file holds, or none for a file that's missing or that agy couldn't read either (it's replaced). */
function readSettings(text: string | undefined): z.infer<typeof AgySettings> {
  if (text === undefined) return {}
  try { return AgySettings.catch({}).parse(JSON.parse(text)) } catch { return {} }
}

/**
 * agy's own settings for the account's app data dir: `auth.type` names the method its silent sign-in uses as it starts
 * ("Silent Agent Platform auth failed" in its log when the credentials are missing), and `gcp` the project and location
 * Agent Platform calls. Whatever else agy keeps there stays.
 */
export async function writeAgySettings(appData: string, kind: AgyAccountKind): Promise<void> {
  const file = join(appData, "settings.json")
  const text = await readFile(file, "utf8").catch(() => undefined)
  const kept = readSettings(text)
  const next = { ...kept, auth: { ...kept.auth, type: agyMethod(kind) } }
  if (kind.kind === "agent-platform") next.gcp = { project: kind.project, location: kind.location }
  else delete next.gcp
  await mkdir(appData, { recursive: true, mode: 0o700 })
  // The folder is agy's: it leaves no lock of Mako's there.
  await publishFile(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, foreignFolder: true })
}

/** Whether the app data dir's settings start agy on Agent Platform (`auth.type`), whichever account wrote them. */
export async function agyOnAgentPlatform(appData: string): Promise<boolean> {
  const settings = readSettings(await readFile(join(appData, "settings.json"), "utf8").catch(() => undefined))
  return settings.auth?.["type"] === "agent-platform"
}

const agyMethod = (kind: AgyAccountKind) => kind.kind === "enterprise" ? "oauth-business" : "agent-platform"

/**
 * The environment an account of a kind runs on, past the one every account Mako keeps gets. Agent Platform's project
 * comes from `settings.json` alone, so the person's own project variables don't send its calls elsewhere; its
 * credentials are its key file, or Application Default Credentials as Google's libraries find them, the person's
 * `GOOGLE_APPLICATION_CREDENTIALS` first.
 */
export function kindEnv(kind: AgyAccountKind | undefined, env: NodeJS.ProcessEnv, person: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (kind?.kind !== "agent-platform") return env
  const next = { ...env }
  for (const name of Object.keys(next))
    if (["GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_CLOUD_QUOTA_PROJECT", "GCLOUD_PROJECT"].includes(name.toUpperCase())) delete next[name]
  const credentials = kind.credentials ?? person.GOOGLE_APPLICATION_CREDENTIALS
  if (credentials) next.GOOGLE_APPLICATION_CREDENTIALS = credentials
  return next
}

/** What an ACP request's refusal carries: JSON-RPC's error object. */
const AcpRefusal = z.lazy(() => z.object({ message: z.string() }))

/** agy's refusal without the advice it adds for its own terminal ("Sign in once with the Antigravity CLI…"). */
function refusal(kind: AgyAccountKind, message: string): string {
  const said = message.replace(/\s*Sign in once with the Antigravity CLI[\s\S]*$/, "").trim()
  if (kind.kind === "agent-platform" && /Application Default Credentials/i.test(said))
    return kind.credentials
      ? `Antigravity couldn't use that service account key: ${said.replace(/^Couldn't sign in:\s*/, "")}`
      : "No Application Default Credentials were found. Run gcloud auth application-default login, or enter a service account key, then try again."
  return said || "Antigravity didn't sign in."
}

/**
 * The page agy opens for Google's sign-in, caught on its way to the browser: agy 1.5.22 on macOS opens it with `open`
 * (seen in a scratch home: `open https://accounts.google.com/o/oauth2/auth?…redirect_uri=http://localhost:<port>/…`),
 * and Google's tools elsewhere with `xdg-open` or `BROWSER`. The window opens it instead, so the card can offer it
 * again. On Windows agy opens the browser itself.
 */
async function catchPage(dir: string): Promise<{ env: NodeJS.ProcessEnv; read(): Promise<string | undefined> } | undefined> {
  if (onWindows()) return undefined
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const caught = join(dir, "page")
  const script = `#!/bin/sh\nprintf '%s\\n' "$1" >> '${caught.replaceAll("'", "'\\''")}'\n`
  for (const name of ["open", "xdg-open"]) {
    await publishFile(join(dir, name), script, { mode: 0o700 })
  }
  return {
    env: { BROWSER: join(dir, "xdg-open") },
    async read() {
      const lines = (await readFile(caught, "utf8").catch(() => "")).split("\n")
      return lines.find((line) => /^https:\/\/[^\s]+$/.test(line))
    },
  }
}

/**
 * Sign an account of a kind in the way agy's ACP clients do: `agy acp` on the account's app data dir, its
 * `authenticate` with the kind's method. Enterprise is Google's sign-in on a loopback page agy listens for, so the
 * sign-in ends when the page hands back; Agent Platform loads its credentials at once, or says why it can't.
 */
export function agyKindSignIn(input: {
  kind: AgyAccountKind
  executable: string
  env: NodeJS.ProcessEnv
  appData: string
  /** Mako's folder for the account, where the page is caught. */
  dir: string
}): AccountLoginTask {
  return {
    kind: "task",
    async run(events, signal) {
      const caught = input.kind.kind === "enterprise" ? await catchPage(join(input.dir, "browser")) : undefined
      const base = caught ? { ...input.env, ...caught.env, PATH: [join(input.dir, "browser"), input.env.PATH].filter(Boolean).join(delimiter) } : input.env
      const env = environmentForExecutable(input.executable, base)
      const child = spawnProviderProcess(input.executable, ["acp", "--app-data-dir", input.appData], {
        cwd: homedir(), env, detached: !onWindows(), windowsHide: true,
      }, { kind: "account-login", owner: "antigravity" })
      const STOPPED = "Antigravity stopped before the sign-in finished. Try again."
      let gone = false
      const exited = new Promise<never>((_, reject) => child.once("exit", () => { gone = true; reject(new Error(STOPPED)) }))
      exited.catch(() => {})
      const stopped = new Promise<never>((_, reject) => {
        const stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error("Sign-in was cancelled."))
        if (signal.aborted) stop()
        else signal.addEventListener("abort", stop, { once: true })
      })
      stopped.catch(() => {})
      let watching: ReturnType<typeof setInterval> | undefined
      try {
        const { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } = await heavy.acpSdk.load("Antigravity sign-in")
        const client = new ClientSideConnection(() => ({
          requestPermission: async () => ({ outcome: { outcome: "cancelled" } }), sessionUpdate: async () => {},
        }), ndJsonStream(acpWritable(childInput(child)), acpReadable(child.stdout)))
        await Promise.race([client.initialize({ protocolVersion: PROTOCOL_VERSION, clientInfo: { name: "mako", version: "1" }, clientCapabilities: {} }), exited, stopped])
        if (caught) {
          let shown = false
          watching = setInterval(() => void caught.read().then((url) => {
            if (!url || shown) return
            shown = true
            events.page(url)
          }), 250)
        }
        try {
          await Promise.race([client.authenticate({ methodId: agyMethod(input.kind) }), exited, stopped])
        } catch (error) {
          if (signal.aborted) throw error
          // The connection closes as agy exits: that's agy stopping, not its refusal.
          if (gone || child.exitCode !== null || child.signalCode !== null) throw new Error(STOPPED, { cause: error })
          throw new Error(refusal(input.kind, AcpRefusal.safeParse(error).data?.message ?? ""), { cause: error })
        }
      } finally {
        if (watching) clearInterval(watching)
        await endProviderProcess(child)
        if (caught) await rm(join(input.dir, "browser"), { recursive: true, force: true })
      }
    },
  }
}

/** Whether the account's own sign-in is there: Enterprise's token file, or Agent Platform's settings agy starts on. */
export function kindSignedIn(kind: AgyAccountKind, appData: string, tokenFile: string): boolean {
  return kind.kind === "enterprise" ? existsSync(tokenFile) : existsSync(join(appData, "settings.json"))
}
