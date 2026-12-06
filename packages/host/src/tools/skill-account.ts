import { createHash } from "node:crypto"
import { lstat, mkdir, readFile, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { publishFile } from "../base/published-files.js"
import type { AccountSkill, AccountSkillList } from "../contracts/account-skills.js"
import type { SkillRecord, SkillRegistrySnapshot, SkillSyncTarget } from "../contracts/mcp-skills-integrations.js"
import { UNIVERSAL_SKILL_PROVIDER } from "../contracts/skill-reach.js"
import { readSkillFolder } from "./skill-folder.js"
import type { SkillSync } from "./skill-sync.js"

/**
 * The skills that follow the person's account (2026-11-30), as MCP servers do (`mcp-account.ts`): each user-scope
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

export interface SkillAccountDeps {
  store: SkillAccountStore
  sync: Pick<SkillSync, "preview" | "apply">
  /** Reads the skills again, after this device wrote one: what the sync copies from. */
  discover(): Promise<SkillRegistrySnapshot>
  /** `~/.agents/skills`: where a skill from the account is written first. */
  agentsRoot: string
  /** Where the names this device last had are kept, so a removal here is told from a skill it never had. */
  file: string
}


/**
 * The names this device last had with the account, and (from 2026-12-03) the skills in `~/.agents/skills` already
 * copied to the harnesses that don't read it: a file without them copies every one once.
 */
const SeenSchema = z.lazy(() => z.object({ version: z.literal(1), names: z.array(z.string()), spread: z.array(z.string()).optional() }))
type Seen = { names: Set<string>; spread: Set<string> }

/** A skill whose copy in `~/.agents/skills` the harnesses that read that folder load by themselves. */
function universal(record: SkillRecord): boolean {
  return record.origins.some((origin) => origin.provider === UNIVERSAL_SKILL_PROVIDER && origin.scope === "user")
}

export class SkillAccount {
  readonly #deps: SkillAccountDeps

  constructor(deps: SkillAccountDeps) {
    this.#deps = deps
  }

  /**
   * One look: the account's list brought up to this device's, what this device lacks written, and every skill new to
   * `~/.agents/skills` copied where it isn't read. Names what it wrote from the account.
   */
  async follow(snapshot: SkillRegistrySnapshot): Promise<string[]> {
    const named = new Set(snapshot.skills.map((skill) => skill.name))
    const seen = await this.#seen()
    const here = snapshot.skills.filter(universal).map((record) => record.name)
    const fresh = here.filter((name) => !seen.spread.has(name))
    const account = await this.#deps.store.list()
    const written = account ? await this.#account(snapshot, account, named, seen.names) : []
    if (!written) return []
    if (written.length) await this.#spread(await this.#deps.discover(), [...written, ...fresh])
    else if (fresh.length) await this.#spread(snapshot, fresh)
    // Without an account the names stay as they were, so what this device has goes up once one is followed.
    await this.#keep(account ? [...named, ...written] : [...seen.names], [...here, ...written])
    return written
  }

  /** The account's list brought up to this device's, and what this device lacks written; undefined when another device wrote first. */
  async #account(snapshot: SkillRegistrySnapshot, account: AccountSkillList, named: Set<string>, seen: Set<string>): Promise<string[] | undefined> {
    const removed = new Set([...seen].filter((name) => !named.has(name)))
    const list = new Map(account.skills.filter((skill) => !removed.has(skill.name)).map((skill) => [skill.name, skill]))
    for (const record of snapshot.skills) {
      if (seen.has(record.name) || list.has(record.name) || !record.portable) continue
      const origin = record.origins.find((each) => each.scope === "user")
      if (!origin) continue
      let read: Awaited<ReturnType<typeof readSkillFolder>>
      try {
        read = await readSkillFolder(dirname(origin.provenance), record.name, record.description)
      } catch (error) {
        read = { stays: errorMessage({ error }) }
      }
      if ("stays" in read) {
        hostLog("tools", "a skill stays on this device", { skill: record.name, why: read.stays })
        continue
      }
      for (const file of read.skill.files) await this.#deps.store.put(file.sha256, read.contents.get(file.path)!)
      list.set(record.name, read.skill)
    }
    const next = [...list.values()].sort((left, right) => left.name.localeCompare(right.name))
    if (JSON.stringify(next) !== JSON.stringify(account.skills) && !(await this.#deps.store.write(next, account.revision))) {
      // Another device wrote the list meanwhile: this look ends here, and the next reads it again.
      return undefined
    }
    const written: string[] = []
    for (const skill of next) {
      if (named.has(skill.name)) continue
      try {
        if (await this.#write(skill)) written.push(skill.name)
      } catch (error) {
        hostWarn("tools", "an account skill wasn't written", { skill: skill.name, problem: errorMessage({ error }).slice(0, 200) })
      }
    }
    if (written.length || removed.size) hostLog("tools", "skills follow the account", { written: written.join(",") || "none", removed: [...removed].join(",") || "none" })
    return written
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

  async #seen(): Promise<Seen> {
    const text = await readFile(this.#deps.file, "utf8").catch(() => null)
    let parsed: z.infer<typeof SeenSchema> | undefined
    try {
      parsed = text === null ? undefined : SeenSchema.safeParse(JSON.parse(text)).data
    } catch {
      parsed = undefined
    }
    return { names: new Set(parsed?.names), spread: new Set(parsed?.spread) }
  }

  async #keep(names: string[], spread: string[]): Promise<void> {
    const sorted = (list: string[]) => [...new Set(list)].sort()
    await publishFile(this.#deps.file, JSON.stringify({ version: 1, names: sorted(names), spread: sorted(spread) }), { mode: 0o600, dirMode: 0o700 })
  }
}
