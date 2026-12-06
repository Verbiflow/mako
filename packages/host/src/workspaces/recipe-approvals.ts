import { createHash } from "node:crypto"
import { join } from "node:path"
import { gitFileText, parseGitConfig, type Git } from "@mako/git"
import type { MethodTable } from "../base/methods.js"
import { recipeRepositoryKey } from "@mako/protocol/recipes"
import { githubRepositoryUrl } from "../contracts/cloud-threads.js"
import { RECIPE_APPROVED_PROJECTS, RECIPE_APPROVED_TEXTS, type RecipeApproved } from "../contracts/preferences.js"
import type { RecipeApprovalView } from "../contracts/thread-app.js"
import { projectRoot, recipeCommands, RECIPE_PATH, type RecipeApprovalCheck, type RecipeWait, type UnapprovedRecipe } from "./thread-recipe.js"

/** The most bytes the approvals' JSON takes, under the account's limit for one preference's value. */
const APPROVED_BYTES = 15 * 1024
/** A cloud machine reads the account's approvals again at most this often while a recipe waits for one. */
const MACHINE_READ_MS = 15_000

/** Where the person's approvals are kept: the account's preference (`recipes.approved`), kept on each device too. */
export interface RecipeApprovalStore {
  read(): RecipeApproved | undefined
  /** Absent where nobody approves: a cloud machine reads the account's and never writes them. */
  write?(next: RecipeApproved): Promise<void>
  /** Reads the account's again, for a machine whose recipe waits: the person may have approved it on another device. */
  refresh?(): Promise<void>
}

/**
 * The project a checkout's committed recipe is approved for: its GitHub repository, as every place its Threads run
 * clones it (so an approval on the Mac reaches a cloud machine), or, for a project the cloud can't know, its folder on
 * this computer.
 */
export async function recipeProjectKey(git: Git, checkout: string): Promise<string> {
  // Read from the repository's own config, not asked of a process: a window asks for an app's view every few seconds.
  const common = (await git.openRepository(checkout).catch(() => null))?.commonDir
  const config = common ? await gitFileText(join(common, "config")).catch(() => undefined) : undefined
  const repository = githubRepositoryUrl(parseGitConfig(config ?? "").get("remote.origin.url")?.at(-1) ?? "")
  if (repository) return recipeRepositoryKey(repository)
  const root = await projectRoot(git, checkout)
  return `folder:${createHash("sha256").update(root).digest("hex").slice(0, 24)}`
}

/**
 * The person's approvals of committed recipes (`RecipeApprovalCheck`): a project's committed recipe runs only as a text
 * they approved, by its fingerprint. They approve on the card above a Thread's composer, or an agent does on full
 * access (`recipe_approve`), where it could run any command without asking anyway. Approving one text keeps the
 * project's few before it, so branches whose recipes differ don't take turns asking.
 */
export class RecipeApprovals implements RecipeApprovalCheck {
  readonly #git: Git
  readonly #store: RecipeApprovalStore
  /** What a full-access agent saved on a machine, which records no approvals: approved while this host runs. */
  readonly #vouched = new Set<string>()
  #readAt = 0

  constructor(git: Git, store: RecipeApprovalStore) {
    this.#git = git
    this.#store = store
  }

  async waiting(checkout: string, fingerprint: string): Promise<RecipeWait | undefined> {
    const project = await recipeProjectKey(this.#git, checkout)
    if (this.#vouched.has(`${project} ${fingerprint}`)) return undefined
    let kept = this.#store.read()?.[project]
    if (!kept?.prints.includes(fingerprint) && this.#store.refresh && Date.now() - this.#readAt > MACHINE_READ_MS) {
      this.#readAt = Date.now()
      await this.#store.refresh().catch(() => undefined)
      kept = this.#store.read()?.[project]
    }
    if (kept?.prints.includes(fingerprint)) return undefined
    return kept ? { project, changed: true } : { project }
  }

  /** Whether approvals can be recorded here: not on a cloud machine, which only reads the person's. */
  get writable(): boolean {
    return this.#store.write !== undefined
  }

  /**
   * Approves a recipe as the person or a full-access agent saved it in Mako: where approvals are recorded it's recorded
   * like the person's own, and on a cloud machine it holds while this host runs.
   */
  async vouch(project: string, fingerprint: string): Promise<void> {
    if (this.writable) return this.approve(project, fingerprint)
    this.#vouched.add(`${project} ${fingerprint}`)
  }

  /** Records the person's approval of `fingerprint` for `project`, as the card that showed its commands named them. */
  async approve(project: string, fingerprint: string, now = Date.now()): Promise<void> {
    const write = this.#store.write
    if (!write) throw new Error("A cloud machine can't approve a recipe: the person approves it from their Mac or phone.")
    if (!/^[0-9a-f]{32}$/.test(fingerprint)) throw new Error("That isn't a recipe's fingerprint.")
    const current = { ...this.#store.read() }
    const prints = [...(current[project]?.prints ?? []).filter((print) => print !== fingerprint), fingerprint].slice(-RECIPE_APPROVED_TEXTS)
    delete current[project]
    // The project approved longest ago gives way, so the newest approvals always fit.
    const others = Object.entries(current).sort(([, left], [, right]) => right.at - left.at)
    const next: RecipeApproved = { [project]: { prints, at: now } }
    for (const [key, entry] of others) {
      if (Object.keys(next).length >= RECIPE_APPROVED_PROJECTS) break
      next[key] = entry
      if (Buffer.byteLength(JSON.stringify(next)) > APPROVED_BYTES) {
        delete next[key]
        break
      }
    }
    await write(next)
  }
}

/** A committed recipe waiting for approval, as its card shows it: every command it runs and every value it sets. */
export function recipeApprovalView(unapproved: UnapprovedRecipe): RecipeApprovalView {
  const { recipe } = unapproved
  const values = [
    ...Object.entries(recipe.values),
    ...Object.values(recipe.processes).flatMap((process) => Object.entries(process.values ?? {})),
    ...(["local", "cloud"] as const).flatMap((place) => Object.entries(recipe.places?.[place]?.values ?? {})),
  ].map(([name, value]) => `${name}=${value}`)
  const view: RecipeApprovalView = {
    project: unapproved.project,
    fingerprint: unapproved.fingerprint,
    file: unapproved.draft ? `draft version ${unapproved.draft.version}` : RECIPE_PATH,
    commands: recipeCommands(recipe).map(({ label, command }) => ({ label, command })),
    values: [...new Set(values)],
  }
  const carried = (recipe.carry ?? []).map((entry) => entry.path)
  if (carried.length) view.carry = carried
  if (unapproved.changed && !unapproved.draft) view.changed = true
  if (unapproved.draft) view.draft = unapproved.draft
  return view
}

/** A committed recipe waiting for approval, in words for an agent: what it runs, and who approves it. */
export function unapprovedWords(unapproved: UnapprovedRecipe, fullAccess: boolean): string {
  const commands = recipeCommands(unapproved.recipe).map(({ label, command }) => `${label}: ${command}`)
  const who = fullAccess
    ? "This Thread is on full access, so recipe_approve approves it if the person asked for it or it's plainly what they want; read its commands first."
    : "Only the person approves it: the card above this Thread's composer shows its commands with Approve. Until then run what you need yourself on this Thread's ports."
  const what = unapproved.draft
    ? `This Thread's draft recipe (version ${unapproved.draft.version}) was saved below full access, so nothing of it runs until the person approves it as it's written now, not even in this Thread: not its setup, processes, checks or the files it carries. Publishing waits for that too.`
    : `This project commits a recipe (${RECIPE_PATH})${unapproved.changed ? " that changed since the person approved it" : ""}, and nothing of it runs until the person approves it as it's written now: not its setup, processes, checks or the files it carries.`
  return [
    what,
    commands.length ? `It runs: ${commands.join("; ")}.` : undefined,
    who,
  ].filter(Boolean).join(" ")
}


/**
 * Approve on a committed recipe's card: the person's answer, by the project and fingerprint the card showed, so an
 * edit made after they read it asks again. Below full access an agent can't call it (`AGENT_DOORS`).
 */
export function declareRecipeApprovalMethods(methods: MethodTable, approvals: RecipeApprovals | undefined) {
  methods.handle("mako:recipe-approve", async (project: string, fingerprint: string): Promise<void> => {
    if (!approvals) throw new Error("This Mako keeps no recipe approvals.")
    await approvals.approve(project, fingerprint)
  })
}
