import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import type { Git } from "@mako/git"
import { writeFileAtomically } from "@mako/lazy/atomic-file"
import { MoveCheckpointSchema, type MoveCheckpoint } from "@mako/protocol/moves"
import { errorMessage } from "../base/error-message.js"
import { hostLog, hostWarn } from "../base/host-log.js"
import { decodeRuntimeValue, type EncodedValue } from "../contracts/runtime-value.js"
import { verifyReturningWorktree, prepareProjectCheckpoints, captureMoveCheckpoint, sameCheckout, type ProjectCheckpoint, MoveCheckpointError } from "../workspaces/index.js"
import { MovePlanSchema, onBranchHere, repositoriesHere, unplaced } from "./cloud-moves.js"
import type { cloudRootOf } from "../contracts/cloud-folder.js"
import { hereOf, placedInCloud, placesHere, thereOf } from "./cloud-place.js"
import type { CloudWorktrees } from "./cloud-worktrees.js"

/**
 * The Mac's worktree of a Thread that runs in the cloud, following it: at each of the cloud Thread's turn ends, the
 * machine's checkout (`mako:move-follow`, each repository's checkpoint) is laid into the worktree here, so its files are
 * there to open and the Changes panel reads them. A mirror, never a second writer: each repository is laid only while
 * it still reads exactly as the checkpoint last laid there (or, before any, the one the move sent). When the person
 * changed it, following stops, nothing of theirs is written over, and the way back merges both (`planReturnMerge`, from
 * `laid`). One follow at a time per cloud Thread; a turn that ends meanwhile follows again after. Its writes and the way
 * back's are one owner's (`CloudWorktrees`), so the two never overlap, and a follow that a way back began during lays
 * nothing.
 *
 * Its state is a file per cloud Thread (`<data root>/cloud/follow/<cloud Thread>.json`): the checkpoint last laid in
 * each repository, and when the person's edit stopped it.
 */

const FollowStateSchema = z.lazy(() => z.object({
  cloudThread: z.string(),
  /** By repository's path, the checkpoint last laid there. */
  laid: z.record(z.string(), MoveCheckpointSchema).default({}),
  /** When following stopped because the person changed the worktree here, and where. */
  edited: z.object({ at: z.number(), folders: z.array(z.string()) }).optional(),
}))
export type FollowState = z.infer<typeof FollowStateSchema>

const FollowAnswerSchema = z.lazy(() => z.object({ repositories: z.array(z.object({ path: z.string(), checkpoint: MoveCheckpointSchema })) }))

type CloudFollowOptions = {
  /** `<data root>/cloud/follow`. */
  folder: string
  /** Where moves' plans are: a followed Thread is one a move took to the cloud and nothing brought back. */
  moves: string
  git: Git
  readCheckpoint(cloudThread: string, sha256: string, file: string): Promise<void>
  /** The plan of a continue joined here with its folder and what the cloud began from known (`CloudMoves.placed`); throws while they can't be. */
  placed?(move: string): Promise<z.infer<typeof MovePlanSchema>>
  callThread(cloudThread: string, channel: string, args: readonly unknown[]): Promise<EncodedValue>
  /** Whether a return of this cloud Thread is under way: nothing follows a Thread coming back. */
  returning(cloudThread: string): boolean
  /** The owner of the worktrees' writes, which the way back writes through too. */
  worktrees: CloudWorktrees
  /** Where a cloud machine holds a Thread's folder: `cloudRootOf`, which a test whose checkouts are temporary ones replaces. */
  cloudRoot?: typeof cloudRootOf
  /** Following stopped: the person changed the worktree here (`edited`), said to the windows. */
  stopped(cloudThread: string, state: FollowState): void
}

export class CloudFollow {
  readonly #options: CloudFollowOptions
  /** By cloud Thread: the follow running, and whether a turn ended while it ran. */
  readonly #running = new Map<string, { again: boolean }>()

  constructor(options: CloudFollowOptions) {
    this.#options = options
  }

  /** A turn of the cloud Thread ended: its checkout is followed into the worktree here, once at a time. */
  turnEnded(cloudThread: string): void {
    const running = this.#running.get(cloudThread)
    if (running) {
      running.again = true
      return
    }
    const run = { again: false }
    this.#running.set(cloudThread, run)
    void (async () => {
      do {
        run.again = false
        const started = performance.now()
        // Each turn's end says what following did, so a worktree that didn't follow says why in the host's log.
        await this.follow(cloudThread).then(
          (outcome) => hostLog("follow", "a cloud Thread's turn ended", { cloudThread, outcome, ms: Math.round(performance.now() - started) }),
          (error: Error) => hostWarn("follow", "a cloud Thread's worktree couldn't follow it here", { cloudThread, error: errorMessage({ error }) }),
        )
      } while (run.again)
    })().finally(() => this.#running.delete(cloudThread))
  }

  /** How the worktree here follows `cloudThread`: what was laid and whether the person's edit stopped it; undefined if never. */
  async state(cloudThread: string): Promise<FollowState | undefined> {
    const read = await readFile(this.#file(cloudThread), "utf8").catch(() => undefined)
    return read === undefined ? undefined : FollowStateSchema.parse(JSON.parse(read))
  }

  /** The checkout last laid in `path` for `cloudThread`, which a way back merges from; undefined before any was. */
  async laid(cloudThread: string, path: string): Promise<MoveCheckpoint | undefined> {
    return (await this.state(cloudThread))?.laid[path]
  }

  /**
   * `path` was deleted here and is made again as `now`: what's there is weighed from that, by the next follow or the way
   * back, and an edit that stopped the following in it went with the folder.
   */
  async relaid(cloudThread: string, path: string, now: MoveCheckpoint): Promise<void> {
    const state = (await this.state(cloudThread)) ?? { cloudThread, laid: {} }
    const folders = state.edited?.folders.filter((folder) => folder !== path) ?? []
    await this.#write({ ...state, laid: { ...state.laid, [path]: now }, edited: folders.length && state.edited ? { ...state.edited, folders } : undefined })
  }

  /** Where `path` of `cloudThread`'s machine is in the copy kept here; undefined without one (a Thread not moved from here). */
  async here(cloudThread: string, path: string): Promise<string | undefined> {
    const [state, plan] = await Promise.all([this.state(cloudThread), this.#forward(cloudThread)])
    return state && plan && hereOf(plan, path)
  }

  /**
   * Where `folder`, of the checkout here, is on `cloudThread`'s machine; undefined for a Thread no move took there from
   * here, or a folder outside its checkout.
   */
  async there(cloudThread: string, folder: string): Promise<string | undefined> {
    const plan = await this.#forward(cloudThread)
    if (!plan) return undefined
    try {
      return thereOf(plan, folder)
    } catch {
      return undefined
    }
  }

  /** Every cloud Thread whose following the person's edit stopped. */
  async stoppedThreads(): Promise<FollowState[]> {
    const states: FollowState[] = []
    for (const name of await readdir(this.#options.folder).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const state = await this.state(name.slice(0, -".json".length)).catch(() => undefined)
      if (state?.edited) states.push(state)
    }
    return states
  }

  /** The Thread came back: nothing follows it any more. */
  async forget(cloudThread: string): Promise<void> {
    await rm(this.#file(cloudThread), { force: true })
  }

  /**
   * One follow: each repository's worktree checked as last laid, then the machine's checkout laid into it. Both run as
   * writes of the worktree's (`CloudWorktrees`), the machine asked and its checkout downloaded between them. Right before
   * anything is laid, the worktree is read again: what's laid replaces only what Mako laid there, never an edit the person
   * made while the machine answered, and nothing is laid once a way back began.
   */
  async follow(cloudThread: string): Promise<"followed" | "unchanged" | "stopped" | "not-followed"> {
    if (this.#options.returning(cloudThread)) return "not-followed"
    const found = await this.#forward(cloudThread)
    // While its folder here can't be named this throws, so the log says why; it follows once it can be.
    const plan = found && unplaced(found) && this.#options.placed ? await this.#options.placed(found.move) : found
    if (!plan?.checkpoint || plan.unplaced) return "not-followed"
    const worktrees = this.#options.worktrees
    // A Thread that was in the main checkout has no worktree to follow in until it first comes back.
    if (plan.continued?.home && !worktrees.has(plan.thread)) return "not-followed"
    const began = worktrees.returnWrites(cloudThread)
    const bases = new Map([[plan.folder, { checkpoint: onBranchHere(plan.checkpoint, plan), origin: plan.repository.url }]])
    for (const other of plan.others) {
      if (!other.checkpoint || bases.has(other.path)) return "not-followed"
      bases.set(other.path, { checkpoint: onBranchHere(other.checkpoint, plan, other), origin: other.url })
    }
    await mkdir(this.#options.folder, { recursive: true })
    const scratch = await mkdtemp(join(this.#options.folder, "follow-"))
    try {
      // The person's worktree first: one they changed since the last lay stops following before the cloud is asked.
      const first = await worktrees.write(cloudThread, () => this.#asLaid(plan, bases, scratch))
      if (first === "stopped") return "stopped"
      const answer = FollowAnswerSchema.parse(decodeRuntimeValue(await this.#options.callThread(cloudThread, "mako:move-follow", [{ folder: thereOf(plan, plan.folder) }])))
      // The machine names its own folders; each repository is laid in this device's.
      const here = placesHere(plan, [...bases.keys()])
      const repositories = answer.repositories.map(({ path, checkpoint }) => ({ path: here.get(path) ?? path, checkpoint }))
      const paths = new Set(repositories.map(row => row.path))
      if (paths.size !== repositories.length || paths.size !== bases.size || [...bases.keys()].some(path => !paths.has(path)))
        throw new Error("The cloud project changed. Check its repositories before following it.")
      const due: Array<{ path: string; checkpoint: MoveCheckpoint; file: string }> = []
      for (const { path, checkpoint } of repositories) {
        const was = first.snapshots.get(path)?.like
        // One made again here has the same checkpoint's index, but not its files.
        if (!was || was.sha256 === checkpoint.sha256 && was.work === checkpoint.work) continue
        const file = join(scratch, `${checkpoint.sha256}.bundle`)
        await this.#options.readCheckpoint(cloudThread, checkpoint.sha256, file)
        due.push({ path, checkpoint: onBranchHere(checkpoint, plan, plan.others.find((other) => other.path === path)), file })
      }
      if (!due.length) return "unchanged"
      return await worktrees.write(cloudThread, async () => {
        // A way back that began while the machine answered owns the worktree from then.
        if (this.#options.returning(cloudThread) || worktrees.returnWrites(cloudThread) !== began) return "not-followed"
        const checked = await this.#asLaid(plan, bases, scratch)
        if (checked === "stopped") return "stopped"
        const { state, snapshots } = checked
        try {
          const pending = await prepareProjectCheckpoints(this.#options.git, due.map((member) => {
            const before = snapshots.get(member.path)
            if (!before) throw new Error("The checkout is no longer part of this project.")
            return { ...member, before }
          }))
          for (const { path, checkpoint } of due) {
            await pending.get(path)!()
            state.laid[path] = checkpoint
            await this.#write(state)
          }
        } catch (error) {
          if (error instanceof MoveCheckpointError && error.kind === "mismatch" && await this.#asLaid(plan, bases, scratch) === "stopped") return "stopped"
          throw error
        }
        return "followed"
      })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  /**
   * The follow's state, once each repository's worktree reads exactly as the checkpoint last laid there (or, before any,
   * the one the move sent); `stopped` when one doesn't, which stops following and is said to the windows once.
   */
  async #asLaid(plan: z.infer<typeof MovePlanSchema>, bases: ReadonlyMap<string, { checkpoint: MoveCheckpoint; origin: string }>, scratch: string): Promise<"stopped" | { state: FollowState; snapshots: Map<string, ProjectCheckpoint["before"]> }> {
    const { cloudThread } = plan
    const roots = this.#options.worktrees.roots(plan.thread, repositoriesHere(plan))
    const state = (await this.state(cloudThread)) ?? { cloudThread, laid: {} }
    if (state.edited) return "stopped"
    const snapshots = new Map<string, ProjectCheckpoint["before"]>()
    const edited: string[] = []
    for (const [path, { checkpoint: sent, origin }] of bases) {
      const repoRoot = roots.get(path)!
      await verifyReturningWorktree(this.#options.git, path, repoRoot, origin)
      const was = state.laid[path] ?? sent
      const now = await captureMoveCheckpoint(this.#options.git, path, await mkdtemp(join(scratch, "here-")), undefined, was)
      if (was.branch !== now.checkpoint.branch || !await sameCheckout(this.#options.git, path, was, now)) edited.push(path)
      snapshots.set(path, { repoRoot, origin, checkpoint: now.checkpoint, trees: now.trees, like: was })
    }
    if (!edited.length) return { state, snapshots }
    state.edited = { at: Date.now(), folders: edited }
    await this.#write(state)
    hostLog("follow", "the person changed a followed worktree here; following stops and the way back merges", { cloudThread, folders: edited.join(", ") })
    this.#options.stopped(cloudThread, state)
    return "stopped"
  }

  /** The move that took this cloud Thread there, started and not brought back. */
  async #forward(cloudThread: string): Promise<z.infer<typeof MovePlanSchema> | undefined> {
    for (const name of await readdir(this.#options.moves).catch(() => [])) {
      if (!name.endsWith(".json")) continue
      const plan = MovePlanSchema.safeParse(JSON.parse(await readFile(join(this.#options.moves, name), "utf8").catch(() => "null"))).data
      if (plan?.phase === "started" && plan.cloudThread === cloudThread) return placedInCloud(plan, this.#options.cloudRoot)
    }
    return undefined
  }

  #file(cloudThread: string): string {
    return join(this.#options.folder, `${cloudThread}.json`)
  }

  async #write(state: FollowState): Promise<void> {
    await mkdir(this.#options.folder, { recursive: true })
    await writeFileAtomically(this.#file(state.cloudThread), JSON.stringify(FollowStateSchema.parse(state)))
  }
}
