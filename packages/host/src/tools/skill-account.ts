import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostWarn } from "../base/host-log.js"
import { syncArea } from "../base/sync-areas.js"
import { publishFile } from "../base/published-files.js"
import type { AccountSkill, AccountSkillList } from "../contracts/account-skills.js"
import type { SkillRecord, SkillRegistrySnapshot, SkillSyncTarget } from "../contracts/mcp-skills-integrations.js"
import { UNIVERSAL_SKILL_PROVIDER } from "../contracts/skill-reach.js"
import { readSkillFolder } from "./skill-folder.js"
import type { SkillSync } from "./skill-sync.js"

/**
 * The skills that follow the person's account (2026-11-30), as Mako's MCP list does (`mcp-list-account.ts`): each user-scope
 * skill goes up, its files kept once by their SHA-256; a skill the account has and this device lacks is written into
 * `~/.agents/skills`. A skill removed here leaves the account's list, and one another device still has isn't put back.
 * A skill that looks like it holds a secret (a credentials file, a private key, a token's shape) never leaves its
 * device.
 *
 * Every skill new to `~/.agents/skills`, from the account or made here, is copied into each harness that doesn't read
 * that folder by itself, through Settings' own sync, once: only where that harness has none of the name, so its own
 * copy is never replaced, and one the person removed from it isn't put back.
 */
export interface SkillAccountStore {
  /** The account's list; undefined from a cloud without it, or with no account to follow. */
  list(): Promise<AccountSkillList | undefined>
  /** Writes the list over `expected`; false when it changed since, to read again. */
  write(skills: AccountSkill[], expected: number): Promise<boolean>
  put(sha256: string, bytes: Uint8Array): Promise<void>
  get(sha256: string): Promise<Uint8Array>
}

interface SkillAccountDeps {
  store: SkillAccountStore
  sync: Pick<SkillSync, "preview" | "apply">
  /** Reads the skills again, after this device wrote one: what the sync copies from. */
  discover(): Promise<SkillRegistrySnapshot>
  /** `~/.agents/skills`: where a skill from the account is written first. */
  agentsRoot: string
  /** Where the names this device last had are kept, so a removal here is told from a skill it never had. */
  file: string
  /** The account this device follows (its cloud and ID); what was agreed with another account says nothing of this one. */
  owner?(): string | undefined
}

/**
 * What this device and the account last agreed on (`file`):
 * - `names`: the skills this device had, so one gone since was removed here and leaves the account's list;
 * - `held` (from 2026-12-18): the skills the account was seen to hold, or that this device put there, so one missing
 *   from it now was removed by another device and isn't put back. Before it, `names` stood for both, and a skill this
 *   device had but never got into the account (a look that failed, another account's list) was never sent. A file
 *   without it, or kept for another account, sends every skill the account lacks once;
 * - `spread` (from 2026-12-03): the skills in `~/.agents/skills` already copied to the harnesses that don't read it.
 */
const SeenSchema = z.lazy(() => z.object({
  version: z.literal(1),
  names: z.array(z.string()),
  spread: z.array(z.string()).optional(),
  held: z.array(z.string()).optional(),
  owner: z.string().optional(),
}))
type Seen = { names: Set<string>; spread: Set<string>; held: Set<string> | undefined }

/** Where following the account's skills stands, in Settings › Diagnostics and as one `skills-sync look` line a look. */
const skillsSync = syncArea("skills-sync", "Your skills")

/** Why a look stopped short, as a slug that's the same every time (`docs/tracing.md`). */
type Stop = { outcome: "skipped" | "held"; reason: string }

/** What one look did: its line's counts, and the skills it named. */
interface Outcome {
  why: string
  uploaded: string[]
  written: string[]
  removed: string[]
  /** Skills that never leave this device, with why. */
  stays: string[]
  account: number
}

/** A skill whose copy in `~/.agents/skills` the harnesses that read that folder load by themselves. */
function universal(record: SkillRecord): boolean {
  return record.origins.some((origin) => origin.provider === UNIVERSAL_SKILL_PROVIDER && origin.scope === "user")
}

/**
 * This device's skills as the account sees them, each with the folder kept here for the person, if any. One only linked
 * into a harness's folder from elsewhere, such as a repository, is that place's, so it's as if it weren't here.
 */
async function keptSkills(skills: readonly SkillRecord[]): Promise<{ record: SkillRecord; folder?: string }[]> {
  const found = await Promise.all(skills.map(async (record) => {
    const folders = record.origins.filter((origin) => origin.scope === "user").map((origin) => dirname(origin.provenance))
    const links = await Promise.all(folders.map((folder) => lstat(folder).then((stats) => stats.isSymbolicLink(), () => false)))
    const folder = folders.find((_, index) => !links[index])
    return { record, folder, linkedOnly: !folder && folders.length > 0 && folders.length === record.origins.length }
  }))
  return found.filter((each) => !each.linkedOnly).map(({ record, folder }) => ({ record, ...(folder && { folder }) }))
}

export class SkillAccount {
  readonly #deps: SkillAccountDeps
  /** The account's list revision this device last read or wrote; an event at or before it is already here. */
  #revision = -1

  constructor(deps: SkillAccountDeps) {
    this.#deps = deps
  }

  /** Whether the account's `skills-changed` at `revision` (none: unknown) says something this device hasn't read. */
  stale(revision?: number): boolean {
    return revision === undefined || revision > this.#revision
  }

  /**
   * One look: the account's list brought up to this device's, what this device lacks written, and every skill new to
   * `~/.agents/skills` copied where it isn't read. Names what it wrote from the account.
   */
  async follow(snapshot: SkillRegistrySnapshot, why = "poll"): Promise<string[]> {
    const pass = skillsSync.op("look")
    const outcome: Outcome = { why, uploaded: [], written: [], removed: [], stays: [], account: 0 }
    const list = (names: string[]) => names.join(",").slice(0, 200) || "none"
    const fields = () => ({ why, account: outcome.account, uploaded: list(outcome.uploaded), written: list(outcome.written), removed: list(outcome.removed), stays: list(outcome.stays) })
    try {
      const stop = await this.#follow(snapshot, outcome)
      pass.end({ ...(stop ?? { outcome: "ok" }), fields: fields() })
    } catch (error) {
      pass.end({ outcome: "failed", reason: "look-failed", failure: { error }, fields: fields() })
    }
    return outcome.written
  }

  async #follow(snapshot: SkillRegistrySnapshot, outcome: Outcome): Promise<Stop | undefined> {
    const kept = await keptSkills(snapshot.skills)
    const named = new Set(kept.map(({ record }) => record.name))
    const owner = this.#deps.owner?.()
    const seen = await this.#seen(owner)
    const here = snapshot.skills.filter(universal).map((record) => record.name)
    const fresh = here.filter((name) => !seen.spread.has(name))
    const account = await this.#deps.store.list()
    if (account) {
      outcome.account = account.skills.length
      const result = await this.#account(kept, account, named, seen, outcome)
      if (!result) {
        outcome.uploaded = []
        // Another device wrote the account's list first: the next look reads it again.
        return { outcome: "skipped", reason: "list-changed" }
      }
      outcome.written = result.written
      if (outcome.written.length) await this.#spread(await this.#deps.discover(), [...outcome.written, ...fresh])
      else if (fresh.length) await this.#spread(snapshot, fresh)
      await this.#keep({ names: [...named, ...outcome.written], spread: [...here, ...outcome.written], held: result.held, owner })
      return undefined
    }
    if (fresh.length) await this.#spread(snapshot, fresh)
    // Without an account what was agreed stays as it was, so what this device has goes up once one is followed.
    await this.#keep({ names: [...seen.names], spread: here, held: seen.held && [...seen.held], owner: seen.held && owner })
    return { outcome: "held", reason: "no-account" }
  }

  /**
   * The account's list brought up to this device's, and what this device lacks written; undefined when another device
   * wrote first. Answers what it wrote and what the account holds after.
   */
  async #account(kept: Awaited<ReturnType<typeof keptSkills>>, account: AccountSkillList, named: Set<string>, seen: Seen, outcome: Outcome): Promise<{ written: string[]; held: string[] } | undefined> {
    // Gone from here since the last look: the person removed it here, so it leaves the account's list.
    const removed = new Set([...seen.names].filter((name) => !named.has(name)))
    const list = new Map(account.skills.filter((skill) => !removed.has(skill.name)).map((skill) => [skill.name, skill]))
    for (const name of removed) if (account.skills.some((skill) => skill.name === name)) outcome.removed.push(name)
    for (const { record, folder } of kept) {
      // In the account's list, or held there once and removed by another device since: nothing to send.
      if (list.has(record.name) || seen.held?.has(record.name)) continue
      if (!folder) continue
      if (!record.portable) {
        outcome.stays.push(`${record.name} (${record.blockReason ?? "not portable"})`)
        continue
      }
      let read: Awaited<ReturnType<typeof readSkillFolder>>
      try {
        read = await readSkillFolder(folder, record.name, record.description)
      } catch (error) {
        read = { stays: errorMessage({ error }) }
      }
      if ("stays" in read) {
        outcome.stays.push(`${record.name} (${read.stays})`)
        continue
      }
      for (const file of read.skill.files) await this.#deps.store.put(file.sha256, read.contents.get(file.path)!)
      list.set(record.name, read.skill)
      outcome.uploaded.push(record.name)
    }
    const next = [...list.values()].sort((left, right) => left.name.localeCompare(right.name))
    let revision = account.revision
    if (JSON.stringify(next) !== JSON.stringify(account.skills)) {
      // Another device wrote the list meanwhile: this look ends here, and the next reads it again.
      if (!(await this.#deps.store.write(next, account.revision))) return undefined
      revision++
    }
    this.#revision = Math.max(this.#revision, revision)
    const written: string[] = []
    for (const skill of next) {
      if (named.has(skill.name)) continue
      try {
        if (await this.#write(skill)) written.push(skill.name)
      } catch (error) {
        hostWarn("tools", "an account skill wasn't written", { skill: skill.name, problem: errorMessage({ error }).slice(0, 200) })
      }
    }
    // What the account held as this look began stays held: a removal another device makes later isn't undone here.
    const held = new Set([...(seen.held ?? []), ...account.skills.map((skill) => skill.name), ...next.map((skill) => skill.name)])
    for (const name of removed) held.delete(name)
    return { written, held: [...held] }
  }

  /** Writes one account skill into `~/.agents/skills/<name>`, unless a folder of that name is there; true when written. */
  async #write(skill: AccountSkill): Promise<boolean> {
    const folder = join(this.#deps.agentsRoot, skill.name)
    if (await lstat(folder).then(() => true, () => false)) return false
    const staged = `${folder}.mako-${process.pid}`
    await rm(staged, { recursive: true, force: true })
    for (const file of skill.files) {
      const bytes = await this.#deps.store.get(file.sha256)
      if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) throw new Error(`${file.path} isn't what the account's list says`)
      const path = join(staged, ...file.path.split("/"))
      await mkdir(dirname(path), { recursive: true })
      await publishFile(path, bytes, { mode: 0o644 })
    }
    await rename(staged, folder)
    return true
  }

  /**
   * Each harness that doesn't read `~/.agents/skills` by itself gets the skills written there, through Settings' sync,
   * where it has no skill of that name.
   */
  async #spread(snapshot: SkillRegistrySnapshot, names: string[]): Promise<void> {
    for (const name of new Set(names)) {
      const record = snapshot.skills.find((skill) => skill.name === name)
      if (!record || !universal(record)) continue
      for (const provider of snapshot.providers) {
        if (!provider.available || provider.readsUniversalRoot || record.origins.some((origin) => origin.provider === provider.id && origin.scope === "user")) continue
        const target: SkillSyncTarget = { provider: provider.id, account: provider.account, scope: "user" }
        try {
          const preview = await this.#deps.sync.preview(snapshot, record.id, target)
          if (preview.action === "add") await this.#deps.sync.apply(snapshot, record.id, target)
        } catch (error) {
          hostWarn("tools", "an account skill wasn't copied to a harness", { skill: name, harness: provider.id, problem: errorMessage({ error }).slice(0, 200) })
        }
      }
    }
  }

  /** What was agreed with `owner`; agreed with another account (or before owners were kept), nothing is held. */
  async #seen(owner: string | undefined): Promise<Seen> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => null)
    let parsed: z.infer<typeof SeenSchema> | undefined
    try {
      parsed = text === null ? undefined : SeenSchema.safeParse(JSON.parse(text)).data
    } catch {
      parsed = undefined
    }
    const same = parsed?.owner === owner || parsed?.owner === undefined
    return {
      names: new Set(same ? parsed?.names : []),
      spread: new Set(parsed?.spread),
      held: same && parsed?.held && parsed.owner === owner ? new Set(parsed.held) : undefined,
    }
  }

  async #keep(state: { names: string[]; spread: string[]; held: string[] | undefined; owner: string | undefined }): Promise<void> {
    const sorted = (list: string[]) => [...new Set(list)].sort()
    const kept = { version: 1, names: sorted(state.names), spread: sorted(state.spread), ...(state.held && { held: sorted(state.held) }), ...(state.owner && { owner: state.owner }) }
    await publishFile(this.#deps.file, JSON.stringify(kept), { mode: 0o600, dirMode: 0o700 })
  }
}
