import { randomBytes } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import { AutomationDefinitionSchema, automationFingerprint, type AutomationDefinition } from "../contracts/automations.js"
import type { JsonValue } from "../contracts/json.js"
import type { AutomationFileReading } from "./automation-file.js"
import { SHIPPED_DEFAULTS, TIDY_FINISHED_WORK, type ShippedDefault } from "./automation-defaults.js"

/**
 * The person's own automations, kept in the host's data root (`<dataRoot>/automations/user.json`), never in a project:
 * the defaults Mako ships, with the person's edits to them, and automations of their own that belong to no project.
 * Whether each is on, its approval and its runs are `AutomationStore`'s, under `USER_AUTOMATIONS`, like any project's.
 *
 * A shipped default's definition is the code's; the file keeps only what the person changed (`edits`), so a release's
 * new words reach everyone who didn't edit it. `seen` names the defaults this Mac has turned on (or, for one that starts
 * off, approved) once, so the person's off stays off. Any trigger kind is kept: a default fired by an event, not a schedule, lives here the same way.
 */

export interface UserAutomationReading extends AutomationFileReading {
  /** Ids of the defaults Mako ships. */
  shipped: Set<string>
  /** Shipped defaults the person edited: their approval is theirs, as any edit's is. */
  edited: Set<string>
  /** Shipped defaults this Mac has turned on once. */
  seen: Set<string>
  /** Each shipped default's first-run words. */
  intros: Map<string, string>
  /** Shipped defaults that start off (`ShippedDefault.off`): approved as shipped, on only once the person turns them on. */
  startOff: Set<string>
}

const FileSchema = z.lazy(() => z.object({
  version: z.literal(1),
  salt: z.string().min(8).max(200),
  seen: z.array(z.string().max(80)).max(200).default([]),
  edits: z.record(z.string().max(80), z.json()).default({}),
  own: z.array(z.json()).max(100).default([]),
}))
type UserFile = z.infer<typeof FileSchema>

interface UserAutomationsOptions {
  /** The person's timezone now: a shipped schedule is read in it. */
  timezone(): string
  defaults?: readonly ShippedDefault[]
}

export class UserAutomations {
  readonly #path: string
  readonly #options: UserAutomationsOptions
  #file: UserFile | undefined
  #writing: Promise<void> = Promise.resolve()

  constructor(folder: string, options: UserAutomationsOptions) {
    this.#path = join(folder, "user.json")
    this.#options = options
  }

  get path(): string {
    return this.#path
  }

  get #defaults(): readonly ShippedDefault[] {
    return this.#options.defaults ?? SHIPPED_DEFAULTS
  }

  /** The file, read once; one that's missing starts with a salt of its own, one that can't be read is set aside. */
  async #load(): Promise<UserFile> {
    if (this.#file) return this.#file
    const text = await readFile(this.#path, "utf8").catch((error: Error & { code?: string }) => (error.code === "ENOENT" ? undefined : Promise.reject(error)))
    let parsed: UserFile | undefined
    if (text !== undefined) {
      try {
        parsed = FileSchema.parse(JSON.parse(text))
      } catch (error) {
        // Unreadable: written over with a fresh one only once it's copied aside.
        hostWarn("automations", "the person's own automations couldn't be read; the file is set aside", { error: error instanceof Error ? error.message : String(error) })
        await publishFile(`${this.#path}.unread-${Date.now()}`, text, { mode: 0o600, dirMode: 0o700 })
      }
    }
    this.#file = parsed ?? { version: 1, salt: randomBytes(16).toString("hex"), seen: [], edits: {}, own: [] }
    if (!parsed) await this.#save()
    return this.#file
  }

  #save(): Promise<void> {
    const file = this.#file
    if (!file) return this.#writing
    const text = `${JSON.stringify(file, null, 2)}\n`
    this.#writing = this.#writing.then(() => publishFile(this.#path, text, { mode: 0o600, dirMode: 0o700 })).catch((error: Error) => {
      hostWarn("automations", "the person's own automations couldn't be written", { error: error.message })
    })
    return this.#writing
  }

  /** Each shipped default as this install has it, before the person's edits. */
  async shipped(): Promise<AutomationDefinition[]> {
    const file = await this.#load()
    const input = { salt: file.salt, timezone: this.#options.timezone() }
    return this.#defaults.map((each) => each.definition(input))
  }

  async read(): Promise<UserAutomationReading> {
    const file = await this.#load()
    const shipped = await this.shipped()
    const skipped: string[] = []
    const edited = new Set<string>()
    const definitions = shipped.map((definition) => {
      const edit = file.edits[definition.id]
      if (edit === undefined) return definition
      const parsed = AutomationDefinitionSchema.safeParse(edit)
      if (!parsed.success || parsed.data.id !== definition.id || !localReview(parsed.data)) {
        skipped.push(`your edit of ${definition.name} couldn't be read, so it runs as Mako ships it`)
        return definition
      }
      edited.add(definition.id)
      return parsed.data
    })
    const ids = new Set(definitions.map((definition) => definition.id))
    for (const raw of file.own) {
      const parsed = AutomationDefinitionSchema.safeParse(raw)
      if (!parsed.success || ids.has(parsed.data.id)) {
        skipped.push("one of your automations couldn't be read")
        continue
      }
      ids.add(parsed.data.id)
      definitions.push(parsed.data)
    }
    return {
      exists: true,
      definitions,
      legacy: false,
      kept: [],
      skipped,
      shipped: new Set(shipped.map((definition) => definition.id)),
      edited,
      seen: new Set(file.seen),
      intros: new Map(this.#defaults.map((each) => [each.id, each.intro])),
      startOff: new Set(this.#defaults.filter((each) => each.off).map((each) => each.id)),
    }
  }

  /**
   * What the person's own automations are now, written: a shipped one that reads as Mako ships it keeps no edit, one
   * that doesn't keeps theirs, and the rest are their own. A shipped default left out of the list stays as it was.
   */
  async write(definitions: AutomationDefinition[]): Promise<void> {
    const file = await this.#load()
    const shipped = new Map((await this.shipped()).map((definition) => [definition.id, automationFingerprint(definition)]))
    const edits: Record<string, JsonValue> = {}
    const own: JsonValue[] = []
    for (const definition of definitions) {
      if (!localReview(definition)) throw new Error("Tidy finished work needs a local, read-only schedule without a shell gate.")
      const json = JsonSchema.parse(JSON.parse(JSON.stringify(definition)))
      const print = shipped.get(definition.id)
      if (print === undefined) own.push(json)
      else if (print !== automationFingerprint(definition)) edits[definition.id] = json
    }
    for (const id of shipped.keys()) if (!definitions.some((definition) => definition.id === id) && file.edits[id] !== undefined) edits[id] = file.edits[id]
    this.#file = { ...file, edits, own }
    await this.#save()
  }

  async seen(ids: readonly string[]): Promise<void> {
    const file = await this.#load()
    this.#file = { ...file, seen: [...new Set([...file.seen, ...ids])] }
    await this.#save()
  }
}

const JsonSchema = z.json()

function localReview(definition: AutomationDefinition): boolean {
  return definition.id !== TIDY_FINISHED_WORK.id || (
    definition.execution === "per-device" && definition.start.access === "chat" && !definition.gate &&
    definition.limits.overlap === "skip" && (definition.limits.maxRunsPerDay ?? Infinity) <= 4 &&
    definition.triggers.every(trigger => !("runWhen" in trigger && trigger.runWhen))
  )
}
