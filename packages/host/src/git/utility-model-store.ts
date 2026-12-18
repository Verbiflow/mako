import { mkdir, readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { JsonObjectSchema, type JsonObject } from "@mako/sessions/store-format"
import { legacyNamesIn, type LegacyFiles, type Secrets } from "../base/secrets.js"
import type { UtilityConnection, UtilityConnectionInput, UtilityCredentialInput, UtilityModelSettings, UtilityProvider } from "../contracts/utility-models.js"
import {
  connectionSchema,
  parseConnection,
  parseUtilityEndpoint,
  utilityProviders,
  utilityProviderSchema,
  UtilityModelError,
} from "./utility-models.js"
import { adapters } from "./heavy.js"
import { HelperTally, type RecordHelperRun } from "./helper-tally.js"
import { AUTOMATIC, HARNESS_ORDER_LIMIT, UTILITY_TASKS, type UtilityTask, type UtilityWorkChoices } from "../contracts/utility-work.js"

const apiKeySchema = z
  .string()
  .trim()
  .max(16_384)
  .regex(/^[\x20-\x7e]*$/)
const storedSchema = connectionSchema.extend({ apiKey: apiKeySchema })
const choiceSchema = z.string().min(1).max(400)
const harnessIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/)
const harnessOrderSchema = z.lazy(() => z.array(harnessIdSchema).max(HARNESS_ORDER_LIMIT))
const mirrorField = z.string().optional().catch(undefined)
const choicesSchema = z.object({ commit: choiceSchema.optional(), order: harnessOrderSchema.optional(), titles: z.boolean().optional(), suggestions: z.boolean().optional() })
type StoredChoices = z.infer<typeof choicesSchema>

/** A small JSON file read with `schema`, or undefined when it's missing, too big or not that shape. */
async function readSmallJson<T>(path: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    if ((await stat(path)).size > 4_096) return undefined
    return schema.parse(JSON.parse(await readFile(path, "utf8")))
  } catch {
    return undefined
  }
}

/**
 * The choices file as it is, and each choice this build reads, one by one:
 * a choice in a shape a newer Mako wrote is left out of what this build
 * reads, never a reason the others aren't, and stays in the file.
 */
async function readChoices(path: string): Promise<{ raw: JsonObject; stored: StoredChoices }> {
  const raw = (await readSmallJson(path, JsonObjectSchema)) ?? {}
  const stored: StoredChoices = {}
  const commit = choiceSchema.safeParse(raw["commit"])
  if (commit.success) stored.commit = commit.data
  const order = harnessOrderSchema.safeParse(raw["order"])
  if (order.success) stored.order = order.data
  // Titles were off unless turned on; they're on now unless turned off, so an older `true` reads as nothing.
  if (raw["titles"] === false) stored.titles = false
  if (raw["suggestions"] === false) stored.suggestions = false
  return { raw, stored }
}
const credentialSchema = z.lazy(() => z.object({
  provider: utilityProviderSchema,
  baseUrl: z.string().max(2_048).optional(),
  apiKey: apiKeySchema.optional(),
}))

/** A connection is the saved key `utility/<provider>`. */
const SECRET_PREFIX = "utility/"

/** Where older builds sealed each connection: `<provider>.enc` in the connections' directory. */
export function utilityLegacyFiles(directory: string): LegacyFiles {
  return {
    path(kind, name) {
      if (kind !== "saved-key" || !name.startsWith(SECRET_PREFIX)) return null
      const provider = utilityProviderSchema.safeParse(name.slice(SECRET_PREFIX.length))
      return provider.success ? join(directory, `${provider.data}.enc`) : null
    },
    async names(kind) {
      return kind === "saved-key" ? (await legacyNamesIn(directory, ".enc")).map((provider) => `${SECRET_PREFIX}${provider}`) : []
    },
  }
}

export interface UtilityModelStoreOptions {
  /**
   * Work the directory needs before it is read, such as moving a profile's
   * files into the shared store. Every read and write waits for it; a failure
   * surfaces on the first call rather than being swallowed at construction.
   */
  ready?: Promise<unknown>
  /** Where a connection's test call goes as a helper run, so its spend is in the usage ledger. */
  record?: RecordHelperRun
}

export class UtilityModelStore {
  private readonly writing = new Set<UtilityProvider>()
  private writes: Promise<unknown> = Promise.resolve()

  private readonly directory: string
  private readonly secrets: Secrets
  private readonly ready: Promise<unknown>
  private readonly record?: RecordHelperRun

  /** Connections, keys included, are saved keys in `secrets`; `directory` keeps the choices, which aren't secret. */
  constructor(
    directory: string,
    secrets: Secrets,
    options: UtilityModelStoreOptions = {}
  ) {
    this.directory = directory
    this.secrets = secrets
    this.ready = options.ready ?? Promise.resolve()
    this.record = options.record
  }

  async settings(): Promise<UtilityModelSettings> {
    await this.ready
    const connections: UtilityConnection[] = []
    const issues: UtilityModelSettings["issues"] = []
    for (const { id } of utilityProviders) {
      try {
        const stored = await this.load(id)
        if (stored) {
          connections.push(parseConnection(stored))
        }
      } catch {
        issues.push({
          provider: id,
          message:
            "Saved connection unavailable. Unlock your keychain or reconnect with an API key.",
        })
      }
    }
    return {
      providers: utilityProviders,
      connections,
      issues,
      secureStorage: await this.secrets.durable(),
    }
  }

  /**
   * What the person chose for each small task: `auto` or a model's id.
   * Choices aren't keys, so they are stored in the clear beside the
   * connections and every host reads the same ones. A task never chosen is
   * `auto`.
   */
  async choices(): Promise<UtilityWorkChoices> {
    await this.ready
    const { stored } = await readChoices(this.choicesPath())
    // Older builds could choose a harness's model (`agent:<harness>/<model>`); drafts no longer run on one.
    return {
      commit: !stored?.commit || stored.commit.startsWith("agent:") ? AUTOMATIC : stored.commit,
      ...(stored.titles === false && { titles: false }),
      ...(stored.suggestions === false && { suggestions: false }),
    }
  }

  /** Turn next-prompt suggestions on or off (`PROMPT_SUGGESTIONS`); on is the file without the choice. */
  async suggestPrompts(on: boolean): Promise<void> {
    await this.update(async (stored) => ({ ...stored, suggestions: on ? undefined : false }))
  }

  /** Turn generated Thread titles on or off (`THREAD_TITLES`); on is the file without the choice. */
  async nameThreads(on: boolean): Promise<void> {
    await this.update(async (stored) => ({ ...stored, titles: on ? undefined : false }))
  }

  async choose(task: UtilityTask, choice: string): Promise<void> {
    await this.update(async (stored) => ({ ...stored, [task]: choice }))
  }

  /** The harness order the person saved, most preferred first; empty until they reorder. */
  async harnessOrder(): Promise<string[]> {
    await this.ready
    return (await readChoices(this.choicesPath())).stored.order ?? []
  }

  /**
   * The harness order as the file holds it, and as the last mirror of the account's wrote it (`orderMirror`), by
   * whichever host of this user: an order that differs from it was changed by another program.
   */
  async harnessOrderMirror(): Promise<{ order: string[]; mirrored?: string; owner?: string }> {
    await this.ready
    const { raw, stored } = await readChoices(this.choicesPath())
    return { order: stored.order ?? [], owner: mirrorField.parse(raw["orderOwner"]), mirrored: mirrorField.parse(raw["orderMirror"]) }
  }

  /** Writes the account's harness order into the file, marked as a mirror's (`harnessOrderMirror`). */
  async mirrorHarnessOrder(order: readonly string[], owner: string): Promise<void> {
    const parsed = harnessOrderSchema.parse([...new Set(order)])
    await this.update(async (stored) => ({ ...stored, order: parsed.length ? parsed : undefined }), { orderMirror: JSON.stringify(parsed), orderOwner: owner })
  }

  /** When the choices file, the harness order with them, was last written; undefined while there's none. */
  async choicesEdited(): Promise<number | undefined> {
    await this.ready
    return stat(this.choicesPath()).then((info) => info.mtimeMs, () => undefined)
  }

  /** Save the harness order; an empty one goes back to Mako's. */
  async saveHarnessOrder(order: readonly string[]): Promise<void> {
    const parsed = harnessOrderSchema.parse([...new Set(order)])
    await this.update(async (stored) => ({ ...stored, order: parsed.length ? parsed : undefined }))
  }

  /** Read, change and replace the choices file, one change at a time. */
  private update(change: (stored: StoredChoices) => Promise<StoredChoices>, extra: JsonObject = {}): Promise<void> {
    const write = this.writes.then(async () => {
      await this.ready
      const { raw, stored } = await readChoices(this.choicesPath())
      const changed = await change(stored)
      // Written over what was there: a field this build doesn't know, or a choice it couldn't read and didn't change, stays as it was.
      const next = { ...raw, ...extra }
      for (const key of choicesSchema.keyof().options) {
        const value = changed[key]
        if (value !== undefined) next[key] = value
        else if (stored[key] !== undefined) delete next[key]
      }
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await writeFileAtomically(this.choicesPath(), JSON.stringify(next), { mode: 0o600 })
    })
    this.writes = write.catch(() => {})
    return write
  }

  async load(provider: UtilityProvider) {
    await this.ready
    try {
      const record = await this.secrets.read("saved-key", this.secretName(provider))
      if (!record) return null
      const value = storedSchema.parse(JSON.parse(record.value))
      return { ...parseConnection(value), apiKey: value.apiKey }
    } catch {
      throw new UtilityModelError(
        "auth",
        "The saved model connection could not be opened. Unlock your system keychain or reconnect the provider in Settings › Projects & Git."
      )
    }
  }

  async credentials(input: UtilityCredentialInput) {
    const parsed = credentialSchema.safeParse(input)
    if (!parsed.success)
      throw new Error("Enter a valid provider, endpoint, and API key.")
    const value = parsed.data
    const baseUrl = parseUtilityEndpoint(value)
    const previous = value.apiKey ? null : await this.load(value.provider)
    const apiKey = value.apiKey || previous?.apiKey || ""
    if (!apiKey && value.provider !== "openai-compatible")
      throw new Error("Enter an API key to fetch models from this provider.")
    if (previous?.baseUrl !== baseUrl && !value.apiKey && previous?.apiKey)
      throw new Error(
        "Re-enter the API key when changing endpoints. Saved keys are never sent to a new endpoint automatically."
      )
    return { provider: value.provider, baseUrl, apiKey }
  }

  async connect(input: UtilityConnectionInput): Promise<UtilityConnection> {
    await this.ready
    const connection = parseConnection(input)
    if (!(await this.secrets.durable()))
      throw new Error(
        "Secure key storage is unavailable. Unlock your system keychain before connecting a model."
      )
    this.lock(connection.provider)
    try {
      const { apiKey } = await this.credentials(input)
      const { completeUtilityText, utilityLanguageModel } = await adapters.utilityLanguage.load("model connection test")
      const tally = new HelperTally()
      let outcome: "completed" | "failed" = "failed"
      try {
        await completeUtilityText(
          utilityLanguageModel(connection, apiKey),
          "Reply with OK only.",
          "Test the model connection.",
          AbortSignal.timeout(25_000),
          1_024,
          undefined,
          undefined,
          tally.add
        )
        outcome = "completed"
      } finally {
        this.record?.(tally.run({ purpose: "connection-check", trigger: "Connect a model", connection: `${connection.provider}/${connection.model}`, outcome }))
      }
      await this.save(connection, apiKey)
      return connection
    } finally {
      this.writing.delete(connection.provider)
    }
  }

  /**
   * Give a connection saved before names were kept its model's name. Nothing
   * else changes, and nothing is written when the key was replaced, removed or
   * named meanwhile.
   */
  async nameModel(provider: UtilityProvider, model: string, name: string): Promise<boolean> {
    await this.ready
    this.lock(provider)
    try {
      const stored = await this.load(provider)
      if (!stored || stored.model !== model || stored.name) return false
      const { apiKey, ...connection } = stored
      const named = parseConnection({ ...connection, name })
      if (!named.name) return false
      await this.save(named, apiKey)
      return true
    } finally {
      this.writing.delete(provider)
    }
  }

  private async save(connection: UtilityConnection, apiKey: string) {
    await this.secrets.write("saved-key", this.secretName(connection.provider), JSON.stringify({ ...connection, apiKey }))
  }

  async disconnect(provider: UtilityProvider): Promise<void> {
    await this.ready
    this.lock(provider)
    try {
      await this.secrets.delete("saved-key", this.secretName(provider))
      // A task that used this connection goes back to Automatic, which Settings shows resolved.
      const choices = await this.choices()
      for (const task of UTILITY_TASKS)
        if (choices[task].startsWith(`${provider}/`)) await this.choose(task, AUTOMATIC)
    } finally {
      this.writing.delete(provider)
    }
  }

  private secretName(provider: UtilityProvider) {
    return `${SECRET_PREFIX}${utilityProviderSchema.parse(provider)}`
  }

  private choicesPath() {
    return join(this.directory, "utility-work.json")
  }

  private lock(provider: UtilityProvider) {
    if (this.writing.has(provider))
      throw new Error(
        "This connection is already being updated. Wait for it to finish and retry."
      )
    this.writing.add(provider)
  }
}
