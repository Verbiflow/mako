import { RuntimeIdSchema, type ThreadOutboxStats } from "@mako/protocol"
import type { BorrowPush } from "@mako/protocol/borrow"
import { z } from "zod"
import { AWS_ROLE_ARN, CLOUD_KINDS } from "./cloud-access.js"
import { CLOUD_SIGN_IN_MAX_HARNESSES, CloudAccountSignInSchema, CloudSignInSchema, type CloudSignInInstall, type CloudWantedAccount } from "./cloud-sign-ins.js"
import { GitHubPersonSchema } from "./github-person.js"

/**
 * On a cloud machine, the host is started by the machine's agent, which runs as root and holds what the host
 * mustn't: enrolment, the machine's identity and its secrets. The agent gives the host one channel, a socket on the
 * file descriptor `MAKO_MACHINE_AGENT_FD` names, carrying a JSON message per line each way. Nothing else on the
 * machine can reach it: the host's own children don't inherit it, so a harness never sees the machine's credential.
 */
/**
 * 2: the host takes `sign-ins`. 3: and `workspace`. 4: and says `warm` once it has loaded what every start loads, which
 * the agent waits for before it calls the host ready. 5: and takes `prepare`, answering `prepared`. 6: and takes
 * `prefetch`, and sends its start's lines as `log`. 7: and takes `carried-files`, asking for them again as a move
 * arrives (`carried-files-refresh`). 8: and asks `github-person-refresh` before a pull request, answered with
 * `github-person`. 9: and takes `ssh`, where the machine's SSH server listens. 10: and passes on the gateway's `borrow`
 * frames as `borrow`. 11: and takes `workspace`'s `folder`, on a slot of a person's own machine (`SlotFolders`). 12: and
 * takes `borrow-placing` and `borrow-placed`, so its agent links it while what its Thread borrows is still being placed
 * (`MachineRuntime.held`). 13: and takes `prepare`'s `setup`, the recipe version a snapshot is built with, answering
 * `prepared` with what its setup did (`setup`), and runs the recipe's refresh as its workspace opens and as it wakes.
 * 14: and sends `sign-ins-wanted`, the accounts its Thread is pinned to, taking `sign-ins`' `accounts`: each one's
 * sign-in by name, or that no device sent it yet. 15: and takes `desktop`, how the machine's desktop stands, which the agent
 * sends once after `hello` and again for each `desktop-start` (`answers`): the host asks for one as its agents first
 * use the computer, and the agent starts it unless its Thread turned Desktop off, or its image has none.
 * 16: and takes `carried`, an operation its Thread handed the machine's agent as the machine woke, answering
 * `carried-reply`: run as one the link delivers, under the same generation, and once whichever way it came first.
 * An agent sends only what the host's `hello` says it takes.
 */
export const MACHINE_AGENT_PROTOCOL = 16

/**
 * Set by the agent as it starts the host: the folder in memory that holds the machine's GitHub access, an hour-long
 * token for its Thread's repository that `gh` and Git read for each call (`token`), beside who the Thread's person is
 * on GitHub (`access.json`: `{ repository, expiresAt, permissions, user: { id, login, name, email } }`). The agent
 * writes and renews it; the host only reads who the person is.
 */
export const MACHINE_GITHUB_ENV = "MAKO_GITHUB_ACCESS"

/**
 * Set by the agent as it starts the host: the folder in memory where it keeps its Thread's cloud logins
 * (`cloud-access.ts`): 15-minute tokens it renews, and what every shell exports for each cloud's own SDKs and CLIs.
 * Beside them `access.json` lists the Thread's targets without tokens. When this folder is configured, only a
 * valid list without an AWS target permits copying a device's AWS profile.
 */
export const MACHINE_CLOUD_ACCESS_ENV = "MAKO_CLOUD_ACCESS"

/** One target as `access.json` lists it: AWS's with its role, any other cloud by its kind alone. */
export const MachineAwsAccessSchema = z.lazy(() => z.object({
  kind: z.literal("aws"),
  roleArn: z.string().regex(AWS_ROLE_ARN),
  region: z.string().min(1).max(64).optional(),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
}).loose())
export const MachineCloudAccessSchema = z.lazy(() => z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  targets: z.array(z.object({ kind: z.enum(CLOUD_KINDS) }).loose()).max(20),
}).loose())
export type MachineCloudAccess = z.infer<typeof MachineCloudAccessSchema>

/**
 * Set by the agent as it starts the host: the folder in memory where it keeps the person's own GitHub token while they
 * open pull requests as themselves (`github-person.ts`). Git's credential helper and `gh` read it; the host never does,
 * and learns the state from `github-person`. A Git or `gh` call the host makes with `MACHINE_GITHUB_AS` set to `app`
 * goes as Mako's App: only when the person chose that for one pull request.
 */
export const MACHINE_GITHUB_PERSON_ENV = "MAKO_GITHUB_PERSON"
export const MACHINE_GITHUB_AS = "MAKO_GITHUB_AS"

/**
 * Who the machine's commits and pull requests are authored as (`github-authorship.ts`), one value per file, which the
 * agent writes before any harness runs and again on each answer the account gives: `name` and `email`, which it also
 * sets as Git's global `user.name` and `user.email` and every harness shell exports as `GIT_AUTHOR_*` and
 * `GIT_COMMITTER_*`; `as`, `you` or `mako`; `pull-requests`, `you`, `mako` or `mako-fallback` (`you` without a saved
 * GitHub token); and in `mako` mode `co-author`, the person as `Name <email>`, which the machine's Git adds as a
 * `Co-authored-by` trailer. Its push refuses new commits naming anyone else. The host reads only `pull-requests`, so a
 * Thread's first pull request reply says when the bot opened it for want of a token.
 */
export const MACHINE_IDENTITY_DIR = "/run/mako/secrets/identity"

/**
 * One of the project's carried files the agent placed in the Thread's checkout (its `.env`, a local settings file):
 * its path and the variables it defines, never a value. The host checks a recipe's named secrets against them.
 */
export const CarriedFileSchema = z.lazy(() => z.object({
  path: z.string().min(1).max(300),
  names: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/)).max(200),
}).strict())
export type CarriedFile = z.infer<typeof CarriedFileSchema>

/** What the agent tells the host. */
export const AgentMessageSchema = z.lazy(() => z.discriminatedUnion("type", [
  /**
   * Connect as this runtime with this credential: after enrolling, and again whenever either changes. The same
   * runtime with another credential is a renewal: the connection goes on, and the next one carries it.
   */
  z
    .object({
      type: z.literal("link"),
      gatewayUrl: z.url({ protocol: /^https?$/ }),
      runtimeId: RuntimeIdSchema,
      credential: z.string().min(16).max(512),
      machine: z.string().min(1).max(64),
      generation: z.number().int().positive(),
    })
    .strict(),
  /** Stop speaking for the machine at once: it's a copy of another, or its generation moved on. */
  z.object({ type: z.literal("unlink"), reason: z.string().min(1).max(300) }).strict(),
  /** The machine just woke: any connection from before is dead, so connect again now. */
  z.object({ type: z.literal("wake") }).strict(),
  /** Report the runtime's state now, for the agent's own state page. */
  z.object({ type: z.literal("inspect") }).strict(),
  /**
   * The Thread's folder couldn't be made: the step that failed (asking for it, cloning, fetching) and why, so a call that
   * needs the folder says why it isn't there, and no start runs outside it (`mako:boot` fails with `reason`, which is
   * written for the Thread's person). An older host ignores it.
   */
  z.object({ type: z.literal("workspace-failed"), path: z.string().min(1).max(1024).optional(), step: z.string().min(1).max(40), reason: z.string().min(1).max(2_000) }).strict(),
  /**
   * The sign-ins the machine's harnesses run under, all of them each time: the host writes each where its harness
   * reads it, keeping secret files in `secrets`, a folder in memory the agent made for the host alone.
   */
  z
    .object({
      type: z.literal("sign-ins"),
      secrets: z.string().regex(/^\/[^\0]*$/),
      signIns: z.array(CloudSignInSchema).max(CLOUD_SIGN_IN_MAX_HARNESSES),
      /** The accounts the host asked for (`sign-ins-wanted`, protocol 14): each one's sign-in, or that it's missing. */
      accounts: z.array(CloudAccountSignInSchema).max(CLOUD_SIGN_IN_MAX_HARNESSES).optional(),
      /**
       * For each harness, the version a device of the account runs: accepted from an older agent, read by nothing. A
       * machine runs Mako's own pinned builds (`PinnedBuilds`), whatever the account's devices run.
       */
      versions: z.record(z.string(), z.unknown()).optional(),
    })
    .strict(),
  /** The folder the machine's Thread works in, the clone of its repository: the host's tabs and turns open there. */
  // `folder`: on a slot of a person's own machine, the folder moves name for the clone at `path` (`SlotFolders`).
  z.object({ type: z.literal("workspace"), path: z.string().regex(/^\/[^\0]*$/).max(4_096), folder: z.string().regex(/^\/[^\0]*$/).max(4_096).optional() }).strict(),
  // What the Thread borrows is being placed, and then is (protocol 12): no turn starts in between (`MachineRuntime.held`).
  z.object({ type: z.literal("borrow-placing") }).strict(),
  z.object({ type: z.literal("borrow-placed") }).strict(),
  /**
   * A project base's clone, before its snapshot: the host does there what a start does first (every harness's MCP
   * servers, two listed by running their CLIs), so a copy's start finds it done. Answered with `prepared`.
   */
  // `setup` (protocol 13): run the recipe's setup too, the account's published version when it's given (`version` and
  // `recipe`), else the one committed in the clone. Without it, only what a start does first.
  z.object({
    type: z.literal("prepare"),
    path: z.string().regex(/^\/[^\0]*$/).max(4_096),
    setup: z.object({ version: z.number().int().positive().optional(), recipe: z.unknown().optional() }).strict().optional(),
  }).strict(),
  /**
   * The harness the machine's Thread was made for, as the machine boots: the host runs what its start runs first, so
   * the start finds it in memory (`startPrefetch`). A hint: another harness's start runs as it would have.
   */
  z.object({ type: z.literal("prefetch"), harness: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/) }).strict(),
  /**
   * The project's carried files the agent placed in the Thread's checkout, from the account's secret store: as the
   * machine starts, and as a move arrives (`answers` the host's `carried-files-refresh`). `problem`: why the store's
   * couldn't be placed this time; the checkout keeps what it had.
   */
  z.object({
    type: z.literal("carried-files"),
    files: z.array(CarriedFileSchema).max(40),
    problem: z.string().min(1).max(2_000).optional(),
    answers: z.string().max(100).optional(),
  }).strict(),
  /** Whether the machine's pull requests open as its person, asked again just now: `answers` the host's `github-person-refresh`. Never the token. */
  z.object({ type: z.literal("github-person"), answers: z.string().max(100), person: GitHubPersonSchema }).strict(),
  /**
   * The machine's SSH server listens on the loopback at `port`, the agent's to keep to the person's key: their editor
   * reaches it through the Thread's link (`SshRelay`), never from the network. Without it, every SSH stream is refused.
   */
  z.object({ type: z.literal("ssh"), port: z.number().int().min(1).max(65_535) }).strict(),
  // The machine's desktop (protocol 15): `running` with its display and session bus; `none` yet, one starts at its agents'
  // first computer use; `off` while its Thread's Desktop switch is off; `unavailable` on an image with none; `failed`
  // with why. `answers` the `desktop-start` it answers, with `ms` when it started the desktop for it.
  /**
   * An operation the machine's Thread handed the agent as it woke, before the host's link to the gateway is back
   * (protocol 16): the operation as the gateway encodes it (`encodeOperation`), for `threadId` under `generation`. The
   * host runs it as it would one from the link, refused as fenced unless it runs the Thread under that generation, and
   * answers `carried-reply` with this `id`. Only an operation whose repeat reaches the same end is carried, and the
   * link's delivery of the same one joins this run (`CarriedOperations`).
   */
  z.object({
    type: z.literal("carried"),
    id: z.string().min(1).max(100),
    threadId: z.string().min(1).max(200),
    generation: z.number().int().positive(),
    operation: z.string().min(2).max(4 * 1024 * 1024),
  }).strict(),
  z.object({
    type: z.literal("desktop"),
    answers: z.string().min(1).max(100).optional(),
    state: z.enum(["none", "off", "running", "unavailable", "failed"]),
    display: z.string().regex(/^:\d{1,3}$/).optional(),
    bus: z.string().regex(/^unix:path=\/[^\0]{1,200}$/).optional(),
    ms: z.number().nonnegative().optional(),
    reason: z.string().min(1).max(500).optional(),
  }).strict(),
]))
export type AgentMessage = z.infer<typeof AgentMessageSchema>

/**
 * What a snapshot's builder ran of the recipe's setup (protocol 13): where the recipe came from, its version when the
 * account keeps it, each step's end and the end of the output. The builder holds no secret, so the log holds none.
 */
export type PreparedSetup = {
  source: "account" | "committed" | "none"
  version?: number
  ok: boolean
  ms: number
  steps: Array<{ name: string; ok: boolean; code: number | null; ms: number; timedOut?: true }>
  log: string
}

/** The recipe's refresh as the machine last ran it: when, why, how it ended; its output stays on the machine. */
export type MachineRefresh = { at: string; why: string; ok: boolean; ms: number; failed?: string }

/** The machine runtime as the host sees it, for the agent's state page and the host's log. */
export type MachineRuntimeState = {
  /** `none` before the agent's first link, `silent` after an unlink. */
  link: "none" | "connecting" | "connected" | "offline" | "silent"
  since: string
  runtimeId?: string
  machine?: string
  generation?: number
  /** Enrolments on this runtime ID, and why its last link ended. */
  enrolls: number
  lastEnrolledAt?: string
  lastEnding?: string
  /** Why the agent last silenced it. */
  unlinked?: string
  threads: ThreadOutboxStats[]
  events: { emitted: number; invalidated: number; dropped: number }
  /** Times the host found its clock had jumped, as after the machine was paused and resumed. */
  resumes: number
  lastResume?: { at: string; gapMs: number }
  /**
   * The agent's last word that the machine woke (`at`, when the host heard it) and how its link to the Thread came
   * back (`WokenLink`), in `ms`: the agent holds the wake's chores until it reads this, at or after its wake.
   */
  lastWake?: { at: string; how: "kept" | "replaced" | "down"; ms: number }
  /** What became of the sign-ins the agent last gave, one per harness. */
  signIns: CloudSignInInstall[]
  /** The carried files the agent last placed in the checkout: paths and variable names, never values. */
  carried?: { files: CarriedFile[]; at: string; problem?: string }
  /** The workspace the agent last gave, once the host has opened it or failed to. */
  workspace?: { path: string; status: "opened" | "failed"; at: string; reason?: string }
  /**
   * A machine that replaced a lost one restores its Thread's save before its runtime connects: where that stands, and
   * why its last try failed while it tries again. `failed` as the state: it gave up after `MACHINE_RESTORE_TRIES` and
   * never connects; `told` once its Thread's object heard so.
   */
  restore?: { state: "restoring" | "restored" | "none" | "failed"; at: string; attempts: number; from?: number; ms?: number; failed?: string; step?: string; told?: boolean }
  /** The machine's recordings and artifacts against their caps, as last swept (`MachineArtifacts`). */
  artifacts?: ArtifactCapState
  /** The recipe's refresh, as it last ran in the workspace (protocol 13). */
  refresh?: MachineRefresh
}

export type ArtifactKind = "recordings" | "artifacts" | "media"

export type ArtifactCapState = {
  at: string
  kinds: Array<{ kind: ArtifactKind; bytes: number; items: number; capBytes: number; removed: number; removedBytes: number }>
  /** The last thing removed to keep its kind under its cap, by its path in its kind's folder. */
  lastRemoved?: { at: string; kind: ArtifactKind; path: string; bytes: number; ageMs: number }
  failing?: string
}

/** What the host tells the agent. */
export type HostMessage =
  | { type: "hello"; protocol: number; pid: number; version: string; build: string }
  | { type: "state"; state: MachineRuntimeState }
  /**
   * The accounts the machine's Thread is pinned to, one per harness (protocol 14): the agent asks Mako Cloud for them
   * by name now and at every read after, and gives them in `sign-ins`' `accounts`.
   */
  | { type: "sign-ins-wanted"; accounts: CloudWantedAccount[] }
  /** The host's clock jumped: the machine was paused, or this is a copy of it. The agent checks which and answers. */
  | { type: "resumed"; gapMs: number }
  /**
   * The host has loaded what every start loads (its heavy packages, each harness's version, which reads its binary):
   * a snapshot taken from here, as the machine image's is, wakes with all of it loaded.
   */
  | { type: "warm"; ms: number; loaded: string[] }
  /** A `prepare` is done, or failed and left to the start. */
  | { type: "prepared"; path: string; ms: number; ok: boolean; setup?: PreparedSetup }
  /**
   * The Thread's folder wasn't made (`workspace-failed`) and a move or a start asks for it: the agent asks the gateway
   * and clones again, and says how it went as it did the first time (`workspace`, `workspace-failed`).
   */
  | { type: "workspace-retry" }
  /**
   * A move arrived: the agent fetches the project's carried files from the account's store again and places them in
   * the checkout, answering with `carried-files` that `answers` this `id`, so what changed on the person's Mac since the
   * machine started is what the Thread's app reads.
   */
  | { type: "carried-files-refresh"; id: string }
  /**
   * A pull request is about to be opened, edited or merged: the agent asks the account again whether it goes as the
   * person, keeps the answer where Git and `gh` read it, and answers `github-person` for this `id`.
   */
  | { type: "github-person-refresh"; id: string }
  /**
   * An agent here is about to use the computer and the machine has no desktop it may use: the agent asks its Thread
   * whether Desktop is on, starts the desktop if it is, and answers `desktop` for this `id` (protocol 15).
   */
  | { type: "desktop-start"; id: string }
  /** A `carried` operation's answer, as the gateway decodes a runtime's reply (`encodeReply`), for that `id` (protocol 16). */
  | { type: "carried-reply"; id: string; reply: string }
  /**
   * What the machine's Thread borrows changed, as the gateway said on the link (`borrow` frames): the agent, which
   * places what the Thread borrows, acts on it, and asks for the pushes from its last `seq` when it sees a gap.
   */
  | { type: "borrow"; threadId: string; seq: number; push: BorrowPush }
  /**
   * One of the host's lines a machine's timeline shows beside the agent's (`npm run timeline`): each launch's phases,
   * what the machine runtime does, a held event loop, and every warning and error. The agent keeps them with its own.
   */
  | { type: "log"; at: string; level: "info" | "warn" | "error"; scope: string; message: string; fields?: Record<string, string | number | boolean | null> }

/**
 * What a cloud machine's host gets when its agents first use the computer (`MachineRuntime.desktop`): the desktop's
 * environment, and whether it started for this ask (`started`, in `ms`), or why there's none, in one line.
 */
export type MachineDesktopAnswer =
  | { env: { DISPLAY: string; DBUS_SESSION_BUS_ADDRESS?: string }; started: boolean; ms: number }
  | { refused: string }

/** Why an agent's computer use is refused on a cloud Thread whose person turned its Desktop switch off: the one way on. */
export const DESKTOP_OFF = "Computer use is off for this cloud Thread. Turn on Desktop in its Cloud chip to let the agent use it."
/** A cloud machine whose agent predates desktops: the next machine of the Thread has one. */
export const DESKTOP_AGENT_OLDER = "This cloud machine can't start a desktop: its machine agent is older than this Mako. The Thread's next machine will have one."
