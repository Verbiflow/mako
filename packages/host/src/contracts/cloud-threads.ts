import type { ContinueOffer } from "@mako/protocol/continues"
import type { MoveLeft, TreeCut } from "@mako/protocol/moves"
import type { SessionSettings } from "@mako/sessions/settings"
import { z } from "zod"
import { MOVE_REASON_MAX } from "@mako/protocol/moves"
import { decodeRuntimeValue, type EncodedValue } from "./runtime-value.js"

/** A public GitHub repository a cloud Thread's machine clones and works in, as the cloud takes it. */
export const CloudRepositorySchema = z.lazy(() => z
  .object({
    url: z
      .string()
      .max(200)
      .regex(/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "expected https://github.com/<owner>/<repository>"),
    branch: z
      .string()
      .max(200)
      .regex(/^(?![-/.])(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9_./-]+(?<![./])$/, "expected a branch name")
      .optional(),
  })
  .strict())

export type CloudRepository = z.infer<typeof CloudRepositorySchema>

/** A new cloud conversation's start, as its window shows it: its machine coming up, the folder's changes laid on its clone when brought, then its harness. */
export type CloudStartStep = "preparing" | "bringing" | "starting"

/**
 * What a `mako:cloud-prepare` did while the person writes a new cloud conversation's first message: its Thread is
 * `ready`, or still `preparing`; `later` asks again after more writing (the last few made ahead went unused); `none`
 * when this Mac or folder can't start one in the cloud.
 */
export type CloudPrepareOutcome = "ready" | "preparing" | "later" | "none"

/** What onboarding's offer of this Mac's recent projects did: `asked` for their bases, `already` offered, or `none` to offer. */
export type CloudProjectsOffer = "asked" | "already" | "none"

/** The harness and settings the composer would start a new cloud conversation with, to start it ahead on its machine. */
export interface CloudPrepareLaunch {
  harness: string
  modeId?: string
  tuning?: SessionSettings
}

/**
 * Where a new conversation runs: on a cloud machine of the account's, in a clone of `repository`, or without one,
 * of the GitHub repository the folder's `origin` names, on its upstream branch when it has one there.
 */
export interface CloudPlacement {
  repository?: CloudRepository
  /**
   * Bring the folder's changes: its machine's clone is laid over with the folder's checkout (its branch, unpushed
   * commits, index and files) before the harness runs there, what never leaves this Mac left here as a cloud checkpoint
   * leaves it (ignored files, secrets, dependency and build folders, large files). Without it, the clone is as pushed.
   */
  bring?: true
  /**
   * Its machine gets a desktop: a display, a window manager and computer use, its browser headed on the same picture,
   * which its preview shows whole. Asked as the Thread is made; a Thread made without one never gets one.
   */
  desktop?: true
}

const SSH_REMOTE = /^(?:ssh:\/\/)?git@github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/
const HTTPS_REMOTE = /^https:\/\/(?:[^@/]+@)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/

/** The GitHub repository a Git remote's URL names, as the cloud takes it; undefined for any other host. */
export function githubRepositoryUrl(remote: string): string | undefined {
  const match = SSH_REMOTE.exec(remote.trim()) ?? HTTPS_REMOTE.exec(remote.trim())
  return match ? `https://github.com/${match[1]}/${match[2]}` : undefined
}

/**
 * A Thread's move to the cloud as its windows show it: `packing` while its checkout and sessions are sent ahead,
 * nothing here changed yet; `pausing` while a handoff stops its running turn to take it along, the turn continuing
 * where the Thread lands; `handing-over` once this Mac released it and its machine takes it, when nothing runs it
 * anywhere; `resuming` once the cloud claimed it and its sessions resume there; `moved`. `kept-here` says why it
 * didn't move, with everything as it was. An `unsettled` move waits for the owner's answer. Its reason says
 * whether this computer keeps checking or the move needs explicit recovery.
 */
export type ThreadMoveStep =
  /**
   * A Thread in the main checkout moving onto its own branch first, taking only its own changes; `to`, once there, when
   * the conversation that goes on is another (its harness couldn't resume in another folder, so it forked): the rest of
   * the move's steps are that conversation's.
   */
  | { kind: "own-branch"; to?: string }
  /**
   * Its checkout and records going ahead while its machine gets ready. `sent`: of the checkout's bytes that have to go,
   * how many have, said again as they go (a quarter second apart at most).
   */
  | { kind: "packing"; sent?: MoveSent }
  | { kind: "pausing" }
  | { kind: "handing-over" }
  | { kind: "resuming"; whileAway?: MoveWhileAway }
  /** Every conversation of the Thread that moved, each the cloud's now under its own id; `continued`: a turn the handoff paused goes on there. */
  | { kind: "moved"; conversations: string[]; deviceName?: string; fins?: FinMoveResult[]; continued?: boolean; carried?: MoveCarried; whileAway?: MoveWhileAway }
  /**
   * `continued`: a turn the handoff had paused goes on here. `tree`: its tree of agents keeps it (`treeCut`), which
   * no asking again changes: a window says the reason once, and offers no retry.
   */
  | { kind: "kept-here"; reason: string; continued?: boolean; tree?: TreeCut["kind"]; access?: MoveAccess }
  | { kind: "unsettled"; reason: string }

/**
 * A move another device made while this Mac was off (Continue in the cloud), which this Mac joined when it was back.
 * `behind`: the account's copy of what the person read took something after this Mac's originals last did, so the
 * newest turns may not be in what the cloud continued from; they stay here. `finsLeft`: it led that many Fins that
 * hadn't ended, which stayed on this Mac, where their reports no longer reach it; bringing it back joins them again.
 */
export type MoveWhileAway = { behind: boolean; finsLeft?: number }

/** How much of a move's checkout has gone to the cloud: `bytes` of `of`, which grows as each repository's is packed. */
export type MoveSent = { bytes: number; of: number }

/**
 * A move of a Thread whose agents may be working (rule 2 of moves): each running turn is paused, the Thread moves,
 * and the turn continues where it lands. `why` says who asked: the person (`asked`), a quit with agents running, or
 * this Mac going to sleep or shutting down, when it must be released by `releaseBy` (wall-clock ms). One a Mac going
 * off couldn't release in time stays here with its turns paused (`goesOff`), for Continue in the cloud from another
 * device, and goes on here once this Mac hears its account again (`CloudMoves.unpark`).
 */
export type ThreadHandOff = { why: "asked" | "quit" | "sleep" | "shutdown"; releaseBy?: number }

/**
 * Where a move the person or an agent asked for goes when it isn't the cloud: another of the account's devices, by its
 * ID (`name` as the account lists it, for what's said). The Thread arrives there as that device's own, in its store and
 * on its sign-ins (docs/device-network.md). A cloud selection names its quoted rate and has no device ID.
 */
export type MoveTarget = { device: string; name?: string; withFins?: string[] }
export type CloudGroupTarget = { cloud: true; withFins: string[]; centsPerHour: number }
export type ThreadMoveTarget = MoveTarget | CloudGroupTarget
type FinMoveResult = { name: string; at: "source" | "destination" | "unconfirmed"; reason?: string }

/** Whether a handoff is this Mac going off: asleep or shut down, it can't carry on a turn it paused. */
export function goesOff(handOff: Pick<ThreadHandOff, "why"> | undefined): boolean {
  return handOff?.why === "sleep" || handOff?.why === "shutdown"
}

/** A Thread of this Mac's whose agents are working, as a quit or a sleep would hand it to the cloud. */
export type HandOffCandidate = {
  /** The conversation at work, whose window shows the move's steps. */
  conversationId: string
  thread: string
  title?: string
  harness: string
  /** Why it can't go to the cloud now (it isn't in its own worktree, say); absent when it can. */
  refusal?: string
}

/**
 * A change to the handoff settings: cloud checkpoints for every project or one, moving Threads when this Mac goes
 * offline, and the first checkpoint's notice read (`noticed`).
 */
export type HandOffChange = { checkpoints?: boolean; project?: { folder: string; checkpoints: boolean }; offline?: boolean; noticed?: true }

/**
 * A Thread's cloud checkpoint as Settings lists it (`mako:cloud-checkpoints`): its name, when it was taken, its bundles'
 * size, what it holds and what stayed on this Mac.
 */
export type CloudCheckpointItem = { thread: string; title?: string; at: number; bytes: number; changed: number; unpushed: number; left: MoveLeft[] }

/** How a handoff went for one Thread. */
export type HandOffResult = { conversationId: string; outcome: ThreadMoveOutcome }

/** The person's choice about handing agents to the cloud when this Mac sleeps, and whether this Mac can. */
export type HandOffSettings = {
  /** Hand working agents to the cloud as this Mac goes to sleep (a closed lid, the Apple menu). */
  onSleep: boolean
  /**
   * Keep a cloud checkpoint of every Thread with unpushed work, idle ones included, so Continue in the cloud goes on
   * from it while this Mac is off: the person's choice (`checkpointsChosen`), else the account's default.
   */
  checkpoints: boolean
  checkpointsChosen?: true
  /**
   * Move this Mac's Threads to the cloud when it goes offline (a dead battery, a crash, a lost network): the account's
   * switch. Absent while the account can't be asked.
   */
  offline?: boolean
  /** Projects the person keeps out of cloud checkpoints, by folder. */
  checkpointsOff?: string[]
  /** This Mac kept its first cloud checkpoint and the person hasn't read what that means yet: said once, inline. */
  checkpointsNotice?: true
  /**
   * Threads kept out of cloud checkpoints because an unpushed commit holds a secret (`path`, in the Thread's checkout),
   * with the project that opts out of them. Each goes once the commit drops it or the project is opted out.
   */
  checkpointsHeld?: Array<{ thread: string; project: string; path: string }>
  /** Why this Mac can't hand off on sleep, when it can't (signed out of the cloud, not a Mac); absent when it can. */
  unavailable?: string
}

/** The device a Thread moved to, when it went to one rather than the cloud (its `cloudThread` is then empty). */
export type MovedDevice = { id: string; name?: string }

/**
 * What `mako:thread-move` came to: the Thread runs on a cloud Thread now, or it stayed here, and why. `released`, only
 * for a quit's handoff: this Mac let go of the Thread and its host carries the rest (the last changes sent, the claim,
 * the start), so the window can close; the move's steps say how it ends.
 * `conversation`: the conversation that went, when it isn't the one asked (a Thread in the main checkout whose harness
 * forked onto its own branch).
 */
export type ThreadMoveOutcome = { kind: "moved"; cloudThread: string; fins?: FinMoveResult[]; conversation?: string; device?: MovedDevice } | { kind: "released"; cloudThread: string; device?: MovedDevice } | { kind: "kept-here"; reason: string; tree?: TreeCut["kind"]; access?: MoveAccess } | { kind: "unsettled"; reason: string }

/**
 * A move kept here because a cloud machine couldn't clone one of its repositories: which (`owner/name`), and the page of
 * Mako's GitHub App that gives it access, when that's what fixes it. Asking again once access lands moves it.
 */
export type MoveAccess = { repository: string; install?: string }

/** What the cloud says of a machine's GitHub access to a repository: `install` is the page that fixes `not-installed`. */
export type GitHubAccessAnswer = { state: "granted" | "not-installed" | "denied" | "no-github" | "none"; install?: string }

/**
 * Continue in the cloud pressed on this Mac for another device's Thread while that device is off
 * (`mako:thread-continue`), as its windows show it: `asking` before the account's first word, then its phases
 * (`making`, `arriving`), then `continued` or `failed` with the account's reason. `unconfirmed`: an answer was lost on
 * the way, and the account is asked again under the same op, which carries it on all the same.
 */
export type ThreadContinueStep =
  | { kind: "asking" }
  | { kind: "making" }
  | { kind: "arriving" }
  | { kind: "unconfirmed"; reason: string }
  | { kind: "continued"; cloudThread: string }
  | { kind: "failed"; reason: string }

/** What `mako:thread-continue` came to: the account's last word, or `stopped` when this host stopped following it. */
export type ThreadContinueOutcome = { kind: "continued"; cloudThread: string } | { kind: "failed"; reason: string } | { kind: "stopped" }

/** What a continue would take, as the account says it before the press (`mako:thread-continue-offer`), and the messages that wait for it. */
export type ThreadContinueOffer = { offer: ContinueOffer; waiting: number }

/**
 * A way back refused before the cloud let go, because the Thread's worktree here has no project to come back into:
 * `project`, the repository its worktree was made from, isn't on this Mac anymore (moved or deleted), and `folder` is
 * the worktree. Bringing it back with the project's folder as it is now (`ThreadReturnOptions.project`) brings it there.
 */
export const ReturnProjectMissingSchema = z.lazy(() => z.object({ folder: z.string(), project: z.string().optional() }))
export type ReturnProjectMissing = z.infer<typeof ReturnProjectMissingSchema>

/**
 * `project`: the folder its project is in now, when the one its worktree was made from moved. `to`: another of the
 * person's devices, by its name or ID, which takes the Thread: the host asked relays the return to that device's own
 * (docs/device-network.md).
 */
export type ThreadReturnOptions = { project?: string; to?: { name: string } }

/**
 * Who a return is waiting on, when it's unsettled: `cloud`, an answer this Mac didn't hear; `here`, work of this Mac's
 * own that failed after the cloud let go. Either way it's asked again by the same return.
 */
export type ReturnWaitsOn = "cloud" | "here"

/**
 * What a Thread's agent does in the cloud so its files can come: `rename` one whose name this computer can't hold, or
 * holds as one with another the cloud has or with a file of the person's (`here`); `commit` its changes to files this
 * computer holds as one, which would leave only the last of them.
 */
export const ReturnFixSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rename"), there: z.array(z.string()).min(1), here: z.array(z.string()).optional() }),
  z.object({ kind: z.literal("commit"), there: z.array(z.string()).min(1) }),
]))
export type ReturnFix = z.infer<typeof ReturnFixSchema>

/** A Thread coming back from the cloud, step by step, as the window it was asked from shows it. */
export type ThreadReturnStep =
  /** Its machine stops taking work and packs the checkout and the records. */
  | { kind: "packing" }
  /** The checkout and each Session's records are arriving here. */
  | { kind: "bringing" }
  /** Every conversation of the Thread runs here again, under its own id. */
  | { kind: "back"; conversations: string[]; landed?: ReturnLanded }
  /**
   * `missing`: its project isn't on this Mac; choosing where it is now lets it come. A harness's version never keeps
   * it: a session the build here can't read goes on from Mako's transcript. `fix`: what its agent does there first.
   */
  | { kind: "stayed"; reason: string; missing?: ReturnProjectMissing; fix?: ReturnFix }
  | { kind: "unsettled"; reason: string; waitsOn: ReturnWaitsOn }

/**
 * What a move took besides its checkout, as the person reads it: how many repositories and outside files went, and
 * what stayed and why (`MoveLeft`), from the move's carry.
 */
export type MoveCarried = { repositories: number; outside: number; left: MoveLeft[] }

/**
 * How a Thread's work landed here as it came back, where it wasn't simply laid down: `merged`, files the person had
 * changed in its worktree meanwhile that kept both sides; `conflicts`, files both changed, left with Git's markers;
 * `mine`, the branch the person's own commits there were kept on; `outside`, its files outside the worktree, put in
 * place, removed, or `waiting`: the person changed them here since, so theirs stayed and the cloud's copies are kept apart.
 * `unsent`: files the cloud wrote outside the worktree that never left this Mac, kept apart and never put in place, since
 * only what this Mac sent forward comes back to its place. `failed`: each one that couldn't be written here, and why.
 * `guessed`: nothing could say what the cloud began from, so something either side had undone may be back; `mine` is then
 * the worktree as it was here before. `apart`: its conversations that couldn't go on in the folder its files are in, which
 * still work in the project's own.
 */
export type ReturnLanded = {
  merged: string[]
  conflicts: string[]
  mine?: string
  guessed?: true
  apart?: { folder: string; conversations: string[] }
  /** `kept`: the folder the cloud's copies of the `waiting` and `unsent` files are kept in, each at its own path beneath it. */
  outside: { placed: string[]; removed: string[]; waiting: string[]; unsent?: string[]; failed?: Array<{ path: string; why: string }>; kept?: string }
}

/** What `mako:thread-return` came to: the Thread runs here again, or it stayed in the cloud, and why. */
export type ThreadReturnOutcome =
  | { kind: "back"; landed?: ReturnLanded }
  | { kind: "stayed"; reason: string; missing?: ReturnProjectMissing; fix?: ReturnFix }
  | { kind: "unsettled"; reason: string; waitsOn: ReturnWaitsOn }

/** What a start reads of the cloud host's boot: the folder of its tab in front, which is the clone. */
const BootTabsSchema = z.lazy(() => z.object({
  activeTabId: z.string(),
  tabs: z.array(z.object({ id: z.string(), session: z.object({ meta: z.object({ cwd: z.string() }).loose() }).loose() }).loose()),
}).loose())

/** The folder a cloud host works in, read from its boot: its tab in front, which is the clone. */
export function bootFolder(boot: EncodedValue): string {
  const tabs = BootTabsSchema.parse(decodeRuntimeValue(boot))
  const cwd = tabs.tabs.find((tab) => tab.id === tabs.activeTabId)?.session.meta.cwd
  if (!cwd) throw new Error("The cloud machine has no folder to work in")
  return cwd
}

/**
 * Why a cloud Thread's start stopped before its harness: the machine couldn't make the Thread's folder, a clone of its
 * repository, even asked again. Its boot fails with these words (`mako:boot`), so no client starts a harness outside
 * the repository; `reason` is the machine agent's, which names what to do when it knows (Mako's GitHub App to install,
 * with its page).
 */
export function folderUnmade(reason: string): string {
  return `This Thread's repository couldn't be set up in the cloud, so nothing was started. ${sentence(reason)}`
}

/** The page where a person gives Mako's GitHub App access to a repository, as GitHub names it for any App. */
const GITHUB_APP_INSTALL = /\s+at\s+(https:\/\/github\.com\/apps\/[A-Za-z0-9-]+\/installations\/new)(?=[.\s]|$)/

/**
 * A start's failure as its person reads it: the words, and apart from them the GitHub page where they give Mako's
 * GitHub App access to the repository, when that's what's missing (the same page the cloud's turn-on card offers).
 */
interface StartFailure {
  said: string
  install?: string
  /** Mako doesn't know the person's GitHub account to check the repository against: Connect GitHub fixes it. */
  connect?: true
}

/** A machine's words for a clone Mako has no GitHub account of the person's for, as its agent says them, older and newer. */
const NO_GITHUB = /:\s*(?:Connect GitHub in Mako[^.]*|sign in to Mako with GitHub)\.?$/

/** A start's failure read for its person (`StartFailure`). */
export function startFailure(message: string): StartFailure {
  const unknown = NO_GITHUB.exec(message)
  if (unknown) return { said: `${message.slice(0, unknown.index)}.`, connect: true }
  const found = GITHUB_APP_INSTALL.exec(message)
  if (!found?.[1]) return { said: message }
  return { said: message.replace(found[0], ""), install: found[1] }
}

/** The agent's words as a sentence: Git's `fatal:` dropped, a capital first, a stop at the end. */
function sentence(words: string): string {
  const said = words.trim().replace(/^(?:fatal|error):\s*/i, "") || "No reason was given."
  return `${said[0]?.toUpperCase() ?? ""}${said.slice(1)}${/[.!?]$/.test(said) ? "" : "."}`
}

/** A reason the cloud keeps beside a move or a return: within `MOVE_REASON_MAX`, cut with an ellipsis rather than refused. */
export function clipReason(reason: string): string {
  const said = reason.trim() || "No reason was given."
  return said.length <= MOVE_REASON_MAX ? said : `${said.slice(0, MOVE_REASON_MAX - 1)}…`
}

/** The cloud's word to a cloud Thread's person when their own work is affected (`cloud-machine-notice`). */
export type { ThreadMachineNotice } from "@mako/protocol/saves"
