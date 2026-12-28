import { z } from "zod"
import { MachineHomeSchema, type MachineHome } from "@mako/protocol/account-home"
import { AccountMemorySchema, ProjectKeySchema, type ProjectKey, type ProjectRules } from "@mako/protocol/account-rules"
import { hostWarn } from "../base/host-log.js"
import { hostStopping, untilStopped } from "../base/host-stopping.js"

/** The gateway a machine works through: where, as which machine, with which credential (`MachineGatewayLink`). */
type MachineLink = { gatewayUrl: string; machine: string; credential: string }

/**
 * Where a cloud machine reads its person's rules and lessons for one project (`rulesForProject` on the account's side,
 * `docs/agent-abilities.md`): the account it works for only, read-only, on the machine's credential.
 */
export const machineRulesPath = (machine: string, project: ProjectKey) => `/v1/machines/${encodeURIComponent(machine)}/rules?${new URLSearchParams({ project })}`
/** Where it keeps the person's trust in its repository for a harness, given on its card (`trust:<harness>:<repository>`). */
const machineTrustPath = (machine: string, harness: string, project: ProjectKey) => `/v1/machines/${encodeURIComponent(machine)}/rules/trust/${encodeURIComponent(harness)}?${new URLSearchParams({ project })}`

const ProjectRulesAnswerSchema = z.lazy(() => z.object({
  you: z.string().optional(),
  youInProject: z.string().optional(),
  shared: z.string().optional(),
  memories: z.array(AccountMemorySchema).catch([]),
  memoryPriority: z.array(z.number().int().nonnegative()).optional().catch(undefined),
  trusted: z.array(z.string()).catch([]).optional(),
  /** The person's own instruction files, when they keep them in the account (`@mako/protocol/account-home`). */
  home: MachineHomeSchema.optional().catch(undefined),
}))

/** How long a project's rules as last read stand before a turn's reading asks again, in the background. */
const FRESH_MS = 60_000
const READ_MS = 20_000

interface MachineRulesDeps {
  link(): MachineLink | null
  /** The project a folder is, by its GitHub repository and the folder inside it (`projectKey`); none for one with no GitHub origin. */
  projectOf(folder: string): Promise<ProjectKey | undefined>
  /** The person's own instruction files the account keeps, as each read hears them: written under this machine's home. */
  home?(home: MachineHome): Promise<void>
  now?(): number
}

/**
 * The person's rules and lessons that follow their account, as a cloud machine reads them (`Apexes`' layers there).
 * A turn's reading is synchronous, so it takes what was last read for its folder and asks again in the background
 * once that's a minute old; a folder is read as its workspace opens, so a Thread's first turn has them. A read before
 * the machine is linked asks nothing and stands for nothing: a machine's workspace opens before its link is up, and a
 * "none" kept from then hid the account's rules from the first turn for a minute. Once linked (`linked`), every folder
 * asked about is read again. A cloud from before, with no such route, reads as none, as does a folder that's no
 * GitHub project.
 */
export class MachineRules {
  readonly #deps: MachineRulesDeps
  readonly #read = new Map<string, { at: number; rules: ProjectRules | undefined }>()
  readonly #reading = new Map<string, Promise<ProjectRules | undefined>>()
  /** Every folder asked about, read again when the machine is linked. */
  readonly #asked = new Set<string>()

  constructor(deps: MachineRulesDeps) {
    this.#deps = deps
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  /** What the account held for the folder's project when it was last read; asks again once that's stale. */
  of(folder: string): ProjectRules | undefined {
    const held = this.#read.get(folder)
    if (!held || this.#now() - held.at > FRESH_MS) void this.read(folder)
    return held?.rules
  }

  /** Reads the folder's project's rules from the account now: one read a folder at a time. */
  read(folder: string): Promise<ProjectRules | undefined> {
    this.#asked.add(folder)
    const running = this.#reading.get(folder)
    if (running) return running
    const link = this.#deps.link()
    if (!link) return Promise.resolve(this.#read.get(folder)?.rules)
    const reading = this.#fetch(folder, link)
      .then((rules) => {
        this.#read.set(folder, { at: this.#now(), rules })
        return rules
      }, (error: Error) => {
        hostWarn("apexes", "the account's rules couldn't be read; the ones read before stand", { error: error.message })
        return this.#read.get(folder)?.rules
      })
      .finally(() => this.#reading.delete(folder))
    this.#reading.set(folder, reading)
    return reading
  }

  /**
   * Whether the person trusted the folder's repository for `harness` on any device, read from the account now, before a
   * session opens; undefined when it can't say (no link, no GitHub project, a cloud without trust).
   */
  async trusted(folder: string, harness: string): Promise<boolean | undefined> {
    const rules = await this.read(folder)
    return rules ? (rules.trusted ?? []).includes(harness) : undefined
  }

  /**
   * The person trusted the folder for `harness` on this machine's card: kept for its repository, and in what this
   * machine read, so its next session there takes it without asking. A cloud from before, with no such route, keeps it
   * on this machine alone.
   */
  async keepTrust(folder: string, harness: string): Promise<void> {
    const link = this.#deps.link()
    const project = ProjectKeySchema.safeParse(await this.#deps.projectOf(folder)).data
    if (!link || !project) return
    const held = this.#read.get(folder)
    if (held?.rules) held.rules = { ...held.rules, trusted: [...new Set([...(held.rules.trusted ?? []), harness])] }
    const response = await fetch(new URL(machineTrustPath(link.machine, harness, project), link.gatewayUrl), { method: "PUT", headers: { authorization: `Bearer ${link.credential}` }, signal: AbortSignal.timeout(READ_MS) })
    await response.body?.cancel()
    if (!response.ok && response.status !== 404) throw new Error(`Mako's cloud answered ${response.status} keeping the person's trust`)
  }

  /** The machine is linked, or its credential renewed: each folder asked about is read now, on it. */
  linked(): void {
    for (const folder of this.#asked) void this.read(folder)
  }

  async #fetch(folder: string, link: MachineLink): Promise<ProjectRules | undefined> {
    const project = ProjectKeySchema.safeParse(await this.#deps.projectOf(folder)).data
    if (!project) return undefined
    const lifetime = hostStopping()?.signal
    const within = AbortSignal.any([AbortSignal.timeout(READ_MS), ...(lifetime ? [lifetime] : [])])
    const response = await untilStopped(fetch(new URL(machineRulesPath(link.machine, project), link.gatewayUrl), { headers: { authorization: `Bearer ${link.credential}` }, signal: within }), within)
    const text = await untilStopped(response.text(), within)
    if (response.status === 404) return undefined
    if (response.status !== 200) throw new Error(`Mako's cloud answered ${response.status} for the account's rules`)
    const answer = ProjectRulesAnswerSchema.parse(JSON.parse(text))
    // Written before the read is answered, so the turn that waited on it starts with them in place.
    if (answer.home) await this.#deps.home?.(answer.home).catch((error: Error) => hostWarn("apexes", "the person's instruction files couldn't be written under this machine's home", { error: error.message }))
    return { ...answer.you && { you: answer.you }, ...answer.youInProject && { youInProject: answer.youInProject }, ...answer.shared && { shared: answer.shared }, memories: answer.memories, ...answer.memoryPriority?.length && { memoryPriority: answer.memoryPriority }, ...answer.trusted?.length && { trusted: answer.trusted } }
  }
}
