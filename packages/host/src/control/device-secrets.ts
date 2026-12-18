import { randomUUID } from "node:crypto"
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { findExecutable } from "../base/executable.js"
import { hostCommand } from "../base/host-command.js"
import type { JsonObject, JsonValue } from "../contracts/json.js"
import { MACHINE_CLOUD_ACCESS_ENV, MachineAwsAccessSchema, type MachineCloudAccess, MachineCloudAccessSchema } from "../contracts/machine-agent.js"

/*
 * A device's sign-ins copied to a cloud Thread, one at a time, only when asked (`control.device(name).cookies(site)`,
 * `.credential({aws}|{gh})`). The device hands over only what its own tools give its person: one site's cookies and
 * local storage from the person's browser through Mako's browser control, an AWS profile's credentials as the AWS
 * CLI exports them, a GitHub host's token as `gh` prints it. The values cross host to host and never reach the
 * Thread's program, its transcript, a log, the audit or a record: the caller's host writes them into its vault, a
 * folder in memory (`/dev/shm`) that only the machine's user reads, and answers the program with names, counts, paths
 * and when they're deleted. A copy is deleted at its time (an hour by default), when its Thread asks, and whenever the
 * host starts or stops; a move carries nothing from the vault, which is outside every folder a move or a record reads.
 */

/** A site as a copy names it: a host name, never a URL with a path or credentials of its own. */
export const SiteSchema = z.string().min(1).max(253).regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i)
const ProfileSchema = z.string().min(1).max(64).regex(/^[\w.+-]+$/)
const GhHostSchema = z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/i)

const SecretCookiesSchema = z.lazy(() => z.object({ action: z.literal("secret-cookies"), site: SiteSchema, browser: z.string().max(200).optional() }).strict())
const SecretCredentialSchema = z.lazy(() => z.object({ action: z.literal("secret-credential"), aws: ProfileSchema.optional(), gh: GhHostSchema.optional() }).strict()
  .refine((asked) => (asked.aws === undefined) !== (asked.gh === undefined), "Name one credential: aws or gh."))

/** The default and longest time a copy is kept. */
export const COPY_DEFAULT_MS = 60 * 60_000
export const COPY_MOST_MS = 8 * 3_600_000
/** The most local storage one copy carries. */
const STORAGE_CHARS = 1024 * 1024
/** How long a device's CLI may take to answer. */
const CLI_MS = 30_000

const CookieSchema = z.lazy(() => z.object({
  name: z.string(),
  value: z.string(),
  domain: z.string(),
  path: z.string(),
  expires: z.number().nullable().optional(),
  secure: z.boolean().optional(),
  httpOnly: z.boolean().optional(),
  sameSite: z.string().nullable().optional(),
}))
export type CopiedCookie = z.infer<typeof CookieSchema>

const OpenedSchema = z.lazy(() => z.object({ browser: z.string(), tab: z.string(), generation: z.string(), lease: z.string() }).loose())
const CookiesListedSchema = z.lazy(() => z.object({ cookies: z.array(CookieSchema) }).loose())
const EvaluatedSchema = z.lazy(() => z.object({ result: z.object({ value: z.string().optional() }).loose() }).loose())
const StorageSchema = z.lazy(() => z.array(z.tuple([z.string(), z.string()])))
export const SiteCopySchema = z.lazy(() => z.object({ site: z.string(), cookies: z.array(CookieSchema), localStorage: z.array(z.tuple([z.string(), z.string()])) }))
export type SiteCopy = z.infer<typeof SiteCopySchema>
export const CredentialCopySchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("aws"), profile: z.string(), accessKeyId: z.string(), secretAccessKey: z.string(), sessionToken: z.string().optional(), expiration: z.string().optional(), region: z.string().optional() }),
  z.object({ kind: z.literal("gh"), host: z.string(), token: z.string() }),
]))
export type CredentialCopy = z.infer<typeof CredentialCopySchema>

/** One control command in the calling Thread's session on this device: the person's browser, through Mako's control. */
export type SessionCall = (command: JsonObject) => Promise<JsonValue>

/**
 * The device's side of a site's copy: a task tab on the site opened in the person's browser (the one chosen in
 * Settings, or `browser`), its cookies listed with their values and its local storage read, and the tab closed.
 */
export async function exportSite(command: JsonObject, call: SessionCall): Promise<SiteCopy> {
  const asked = SecretCookiesSchema.parse(command)
  const origin = `https://${asked.site.toLowerCase()}`
  const target = OpenedSchema.parse(await call({ action: "page", name: "open", args: { url: origin, name: "Copy sign-in", ...(asked.browser && { browser: asked.browser }) } }))
  const page = { browser: target.browser, tab: target.tab, generation: target.generation, lease: target.lease }
  try {
    const listed = CookiesListedSchema.parse(await call({ action: "page", name: "cookies", args: { target: page, operation: "list", urls: [origin], includeValues: true } }))
    const evaluated = EvaluatedSchema.safeParse(await call({ action: "page", name: "evaluate", args: { target: page, expression: `JSON.stringify(Object.entries(localStorage)).slice(0, ${STORAGE_CHARS})` } })).data
    let localStorage: Array<[string, string]> = []
    try {
      localStorage = StorageSchema.parse(JSON.parse(evaluated?.result.value ?? "[]"))
    } catch {
      // Cut at the most a copy carries, or unreadable: its cookies alone.
      localStorage = []
    }
    return { site: asked.site.toLowerCase(), cookies: listed.cookies, localStorage }
  } finally {
    await call({ action: "page", name: "close", args: { target: page } }).catch(() => undefined)
  }
}

/** A CLI on this device, found where the person's shells find it, run with a deadline; its output only, or why not. */
async function cli(name: string, args: readonly string[]): Promise<string> {
  const file = await findExecutable(name)
  if (!file) throw new Error(`${name} isn't installed on this device.`)
  try {
    return (await hostCommand(file, args, { timeout: CLI_MS, maxBuffer: 1024 * 1024 })).stdout
  } catch {
    // Its own words could carry more than they should: said in ours.
    throw new Error(`${name} on this device couldn't give it: that profile or host isn't signed in there, or ${name} needs the person (a sign-in that's expired).`)
  }
}

const AwsExportSchema = z.lazy(() => z.object({ AccessKeyId: z.string(), SecretAccessKey: z.string(), SessionToken: z.string().optional(), Expiration: z.string().optional() }).loose())

/**
 * The device's side of a credential's copy, as the person's own CLI gives it: an AWS profile's credentials as
 * `aws configure export-credentials` exports them (short-lived where the profile is a role or SSO), and its region;
 * a GitHub host's token as `gh auth token` prints it. Nothing else of either CLI's configuration is read.
 */
export async function exportCredential(command: JsonObject): Promise<CredentialCopy> {
  const asked = SecretCredentialSchema.parse(command)
  if (asked.aws !== undefined) {
    const reply = await cli("aws", ["configure", "export-credentials", "--profile", asked.aws, "--format", "process"])
    let exported: z.infer<typeof AwsExportSchema>
    try {
      exported = AwsExportSchema.parse(JSON.parse(reply))
    } catch {
      // JSON diagnostics can quote the reply.
      throw new Error("AWS returned an invalid profile. Refresh it on the device and try again.")
    }
    const region = (await cli("aws", ["configure", "get", "region", "--profile", asked.aws]).catch(() => "")).trim()
    return {
      kind: "aws",
      profile: asked.aws,
      accessKeyId: exported.AccessKeyId,
      secretAccessKey: exported.SecretAccessKey,
      ...(exported.SessionToken && { sessionToken: exported.SessionToken }),
      ...(exported.Expiration !== undefined && { expiration: exported.Expiration }),
      ...(region && { region }),
    }
  }
  const host = asked.gh!
  const token = (await cli("gh", ["auth", "token", "--hostname", host])).trim()
  if (!token) throw new Error(`gh isn't signed in to ${host} on this device.`)
  return { kind: "gh", host, token }
}

const UNCONFIRMED_ROLE = "Mako couldn't confirm this Thread's AWS role. Check cloud access before trying again. Nothing was copied."

/** A listed role takes precedence even while it needs refreshing. Missing metadata can't establish that no role exists. */
export async function awsCopyNote(folder = process.env[MACHINE_CLOUD_ACCESS_ENV]): Promise<string> {
  if (!folder) return "Mako couldn't confirm this Thread's AWS role. This copy uses the device's profile. Check cloud access before using it."
  let access: MachineCloudAccess
  try {
    access = MachineCloudAccessSchema.parse(JSON.parse(await readFile(join(folder, "access.json"), "utf8")))
  } catch {
    // Filesystem and parser errors can contain paths or file contents.
    throw new Error(UNCONFIRMED_ROLE)
  }
  const target = access.targets.find((each) => each.kind === "aws")
  if (!target) return "No AWS role is set up for this Thread, so this is a copy of the device's profile. Connect AWS in Settings › Integrations to use 15-minute credentials instead."
  const aws = MachineAwsAccessSchema.safeParse(target).data
  if (!aws || (aws.expiresAt !== undefined && !(Date.parse(aws.expiresAt) > Date.now())))
    throw new Error(UNCONFIRMED_ROLE)
  throw new Error(`This Thread already reaches AWS as ${aws.roleArn} through the account's cloud access: 15-minute credentials Mako refreshes. Run aws here as is; nothing was copied.`)
}

const Expiration = z.lazy(() => z.iso.datetime({ offset: true }))

/** An explicit expiry is an upper bound. Only a profile with no expiration uses the requested lifetime alone. */
function credentialDeadline(copy: CredentialCopy, asked: number): number {
  const deadline = Date.now() + asked
  if (copy.kind !== "aws" || copy.expiration === undefined) return deadline
  if (!Expiration.safeParse(copy.expiration).success) throw new Error("AWS returned an invalid expiration. Refresh the profile on the device and try again.")
  return Math.min(deadline, Date.parse(copy.expiration))
}

/** What a copy says of itself to the Thread: never a value. */
export type CopySummary = {
  name: string
  kind: "cookies" | "aws" | "gh"
  from: string
  expiresAt: string
  files: Record<string, string>
  env?: Record<string, string>
  cookies?: number
  cookieNames?: string[]
  localStorage?: number
  use: string
  /** What the Thread should tell its person about the copy. */
  note?: string
}

type Held = { summary: CopySummary; name: string; root: string; timer: NodeJS.Timeout }

/** Netscape's cookie file, as curl and most tools read it. */
function cookieJar(cookies: readonly CopiedCookie[]): string {
  const lines = ["# Netscape HTTP Cookie File", "# Copied by Mako for one Thread; deleted when it expires."]
  for (const cookie of cookies) {
    const domain = cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain
    const expires = cookie.expires && cookie.expires > 0 ? Math.floor(cookie.expires) : 0
    lines.push([domain, cookie.domain.startsWith(".") ? "TRUE" : "FALSE", cookie.path, cookie.secure ? "TRUE" : "FALSE", String(expires), cookie.name, cookie.value].join("\t"))
  }
  return `${lines.join("\n")}\n`
}

/** A browser's saved state (cookies and each origin's local storage) as browser automation tools load it. */
function storageState(copy: SiteCopy): string {
  const sameSite = (value: string | null | undefined) => (value === "Strict" || value === "Lax" || value === "None" ? value : "Lax")
  return JSON.stringify({
    cookies: copy.cookies.map((cookie) => ({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path, expires: cookie.expires ?? -1, httpOnly: cookie.httpOnly ?? false, secure: cookie.secure ?? false, sameSite: sameSite(cookie.sameSite) })),
    origins: [{ origin: `https://${copy.site}`, localStorage: copy.localStorage.map(([name, value]) => ({ name, value })) }],
  })
}

/**
 * The caller's vault: copies kept in a folder in memory that only this host's user reads, each deleted at its time,
 * on `forget`, and as the host starts and stops. A host with no such folder (a Mac) keeps none: the work runs on the
 * device instead.
 */
export class Vault {
  readonly #root: string
  readonly #held = new Map<string, Held>()
  #ready: Promise<void> | undefined

  constructor(root: string) {
    this.#root = root
  }

  /** Whatever a host before this one left is gone before anything is kept. */
  #open(): Promise<void> {
    this.#ready ??= (async () => {
      await rm(this.#root, { recursive: true, force: true })
      await mkdir(this.#root, { recursive: true, mode: 0o700 })
      await chmod(this.#root, 0o700)
    })()
    return this.#ready
  }

  async #write(folder: string, file: string, text: string): Promise<string> {
    const path = join(folder, file)
    await writeFile(path, text, { mode: 0o600 })
    return path
  }

  /** Publish only complete, live copies. A failed refresh leaves the earlier copy and its timer intact. */
  async #keep(owner: string, name: string, deadline: number, write: (folder: string) => Promise<Omit<CopySummary, "name" | "expiresAt">>): Promise<CopySummary> {
    const remaining = () => {
      const ms = deadline - Date.now()
      if (!(ms > 0)) throw new Error("The sign-in expired before it could be copied. Refresh it on the device and try again.")
      return ms
    }
    remaining()
    await this.#open()
    const root = join(this.#root, `${owner.replace(/[^\w-]/g, "_").slice(0, 80)}-${randomUUID()}`)
    const folder = join(root, name.replace(/[^\w.-]/g, "_"))
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 })
      remaining()
      const summary = { ...await write(folder), name, expiresAt: new Date(deadline).toISOString() }
      const ms = remaining()
      const key = `${owner}\u0000${name}`
      const before = this.#held.get(key)
      if (before) void this.#drop(key, before)
      const timer = setTimeout(() => {
        const held = this.#held.get(key)
        if (held) void this.#drop(key, held)
      }, ms)
      timer.unref()
      this.#held.set(key, { summary, name, root, timer })
      return summary
    } catch (error) {
      await rm(root, { recursive: true, force: true })
      throw error
    }
  }

  #drop(key: string, held: Held): Promise<void> {
    clearTimeout(held.timer)
    this.#held.delete(key)
    return rm(held.root, { recursive: true, force: true }).catch(() => undefined)
  }

  async keepSite(owner: string, from: string, copy: SiteCopy, ms: number): Promise<CopySummary> {
    return this.#keep(owner, `cookies:${copy.site}`, Date.now() + ms, async (folder) => {
      const jar = await this.#write(folder, "cookies.txt", cookieJar(copy.cookies))
      const state = await this.#write(folder, "storage-state.json", storageState(copy))
      return {
        kind: "cookies",
        from,
        files: { cookieJar: jar, storageState: state },
        cookies: copy.cookies.length,
        cookieNames: copy.cookies.map((cookie) => cookie.name).slice(0, 50),
        localStorage: copy.localStorage.length,
        use: `curl -b ${jar} https://${copy.site}/…; a browser context loads ${state} as its storage state. Never print either file.`,
      }
    })
  }

  async keepCredential(owner: string, from: string, copy: CredentialCopy, asked: number, note?: string): Promise<CopySummary> {
    const deadline = credentialDeadline(copy, asked)
    if (copy.kind === "aws") {
      return this.#keep(owner, `aws:${copy.profile}`, deadline, async (folder) => {
        const credentials = await this.#write(folder, "credentials", `[${copy.profile}]\naws_access_key_id = ${copy.accessKeyId}\naws_secret_access_key = ${copy.secretAccessKey}\n${copy.sessionToken ? `aws_session_token = ${copy.sessionToken}\n` : ""}`)
        const config = await this.#write(folder, "config", `[profile ${copy.profile}]\n${copy.region ? `region = ${copy.region}\n` : ""}`)
        const env = { AWS_SHARED_CREDENTIALS_FILE: credentials, AWS_CONFIG_FILE: config, AWS_PROFILE: copy.profile }
        return {
          kind: "aws",
          from,
          files: { credentials, config },
          env,
          use: `AWS_SHARED_CREDENTIALS_FILE=${credentials} AWS_CONFIG_FILE=${config} AWS_PROFILE=${copy.profile} aws …`,
          note,
        }
      })
    }
    return this.#keep(owner, `gh:${copy.host}`, deadline, async (folder) => {
      const token = await this.#write(folder, "token", copy.token)
      return {
        kind: "gh",
        from,
        files: { token },
        use: `GH_TOKEN="$(cat ${token})" GH_HOST=${copy.host} gh …`,
      }
    })
  }

  list(owner: string): CopySummary[] {
    return [...this.#held.entries()].filter(([key]) => key.startsWith(`${owner}\u0000`)).map(([, held]) => held.summary)
  }

  /**
   * Deletes one copy of `owner`'s by name, or all of them, and answers once its files are gone: an answer that said
   * forgotten while the removal still ran left the token on disk after it (test-device-copies, gate shard 31, 2026-12-03).
   */
  async forget(owner: string, name?: string): Promise<number> {
    const removing: Promise<void>[] = []
    for (const [key, held] of this.#held) if (key.startsWith(`${owner}\u0000`) && (name === undefined || held.name === name)) removing.push(this.#drop(key, held))
    await Promise.all(removing)
    return removing.length
  }

  /** Everything, as the host stops. */
  async wipe(): Promise<void> {
    for (const held of this.#held.values()) clearTimeout(held.timer)
    this.#held.clear()
    await rm(this.#root, { recursive: true, force: true })
  }
}
