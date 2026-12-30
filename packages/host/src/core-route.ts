import { z } from "zod"
import { encodeRuntimeValue } from "./contracts/runtime-value.js"
import { within } from "./base/path-style.js"
import type { CloudCheckpointItem, HandOffChange, MoveTarget, ThreadMoveTarget, ThreadHandOff, ThreadReturnOptions, ThreadReturnOutcome } from "./contracts/cloud-threads.js"
import { localStageRead } from "./base/staged-attachments.js"
import { ThreadIdSchema } from "./contracts/thread-identity.js"
import type { ArchiveAnswer, ArchiveCommand, CloudArchiveOutcome } from "./contracts/thread-lifecycle.js"
import { hostWarn } from "./base/host-log.js"
import { WorkspaceClients, answeredElsewhere, argsThere, ElsewhereBoards, namesFolder, openElsewhereWords, type AgentHost } from "./workspaces/index.js"
import { GATEWAY_CLIENT, hostClient, hostSocketCall } from "./base/host-client.js"
import type { KeepAwakeSettings } from "./contracts/keep-awake.js"
import { CloudArchives, CloudContinues, CloudConversations, CloudHandOffs, CloudMoves, CloudReturns, KeepAwake, type Conversations } from "./conversations/index.js"
import type { Core } from "./core.js"
import type { LateParts, WebHost } from "./core-parts.js"
import type { ThreadLifecycle, Threads } from "./threads/index.js"

/** The path `mako:open-in-editor` and `mako:reveal` open, first of their arguments. */
const OPENED_PATH = z.lazy(() => z.tuple([z.string()]).rest(z.unknown()))

/** What a window's call reads to go where it belongs: a cloud Thread's machine, a peer's folder, or this host. */
interface RouteParts {
  staged: string
  withHost: <T>(run: (host: AgentHost) => T | Promise<T>) => Promise<T>
  workspaceClients: WorkspaceClients
  cloudConversations: CloudConversations | undefined
  late: LateParts
  cloudBoards: ElsewhereBoards
  cloudArchives: CloudArchives | undefined
  cloudReturns: CloudReturns | undefined
  lifecycle: ThreadLifecycle
  archiveInCloud: (cloudThread: string, command: ArchiveCommand) => Promise<CloudArchiveOutcome>
  threads: Threads
  returnTarget: (name: string) => Promise<{ here: true; } | { device: string; name: string; } | { why: string; }>
  returnOn: (device: { device: string; name: string; }, conversationId: string, move: string) => Promise<ThreadReturnOutcome>
  cloudMoves: CloudMoves | undefined
  cloudContinues: CloudContinues | undefined
  keepAwake: KeepAwake | undefined
  cloudHandOffs: CloudHandOffs | undefined
  web: () => WebHost | undefined
  heldConversations: (sessions: readonly string[]) => string[]
  opened: Conversations
}

/**
 * The core's router, which every window's and client's call passes before its method: a cloud Thread's calls go to
 * its machine, a peer's folder answers from there, and the moves, returns, archives and hand-offs that span places
 * are settled here before `Conversations.route` takes the rest.
 */
export function hostRoute({ staged, withHost, workspaceClients, cloudConversations, late, cloudBoards, cloudArchives, cloudReturns, lifecycle, archiveInCloud, threads, returnTarget, returnOn, cloudMoves, cloudContinues, keepAwake, cloudHandOffs, web, heldConversations, opened }: RouteParts): Core["route"] {
  return async (channel, args, here) => {
    // A window whose folder is a conversation's on its machine reads and changes it there, and is told what only
    // this Mac can do.
    const attachment = localStageRead(staged, channel, args)
    if (attachment) return { handled: true, value: encodeRuntimeValue(await withHost(host => host.readStaged(attachment))) }
    const tab = workspaceClients.opened(hostClient())?.active
    const elsewhere = tab?.elsewhere
    if (tab && elsewhere) {
      // The peer owns the path. Never watch a local file of the same name.
      if (channel === "mako:watch-file") return { handled: true, value: undefined }
      // Its folder opens in an editor or Finder only where this Mac keeps a copy: the worktree of a Thread moved from
      // here, which follows each cloud turn.
      const opened = channel === "mako:open-in-editor" || channel === "mako:reveal" ? OPENED_PATH.safeParse(args) : undefined
      if (opened?.success && within(tab.workspace, opened.data[0])) {
        const cloudThread = await cloudConversations?.cloudThreadOf({ conversationId: elsewhere.conversation })
        const [path, ...rest] = opened.data
        const copy = cloudThread === undefined ? undefined : await late.cloudFollow?.here(cloudThread, path)
        if (copy === undefined) throw new Error(openElsewhereWords(elsewhere.where))
        return { handled: false, args: [copy, ...rest] }
      }
      if (answeredElsewhere(channel, args, tab.workspace) || ((channel === "mako:board-pull" || channel === "mako:board-issue") && cloudBoards.opens(args, tab.workspace))) {
        // A call that names the folder names it as its machine has it: a Thread moved from Windows is elsewhere there.
        const cloudThread = namesFolder(channel, args, tab.workspace) ? await cloudConversations?.cloudThreadOf({ conversationId: elsewhere.conversation }) : undefined
        const there = cloudThread === undefined ? undefined : await late.cloudFollow?.there(cloudThread, tab.workspace)
        const answered = await elsewhere.call(channel, there === undefined ? args : argsThere(channel, args, tab.workspace, there))
        if (tab.elsewhere !== elsewhere || workspaceClients.opened(hostClient())?.active !== tab)
          throw new Error("The active project changed. Try again in the selected Thread.")
        // Its Thread came back: the folder is this Mac's again, and this host answers it.
        if (answered !== "here") {
          if (channel === "mako:project-board") cloudBoards.heard(tab.workspace, answered.value)
          return { handled: true, value: answered.value }
        }
      }
    }
    if (channel === "mako:thread-marks" && cloudConversations) {
      return { handled: true, value: encodeRuntimeValue(cloudConversations.listedMarks(threads.store?.marks())) }
    }
    if (channel === "mako:thread-archive" && cloudArchives && cloudConversations && cloudReturns) {
      // A cloud Thread's archive is its own object's, never a key here: archived or restored there, for every device.
      // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-archive`'s schema before routing it.
      const [command] = args as [ArchiveCommand]
      const identity = lifecycle.identity(command.target)
      const cloudThread = await cloudConversations.cloudThreadOf(identity)
      if (cloudThread) {
        const cloud = await archiveInCloud(cloudThread, command)
        return { handled: true, value: encodeRuntimeValue({ ...threads.archives.snapshot(), cloud } satisfies ArchiveAnswer) }
      }
      // Another device's Session is archived by that device: its list drops it everywhere, and nothing here keeps it.
      if (identity.conversationId && (await cloudConversations.archiveOnOwner(identity.conversationId, command)))
        return { handled: true, value: encodeRuntimeValue(threads.archives.snapshot() satisfies ArchiveAnswer) }
    }
    if (channel === "mako:thread-return" && cloudReturns) {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-return`'s schema before routing it.
      const [conversationId, move, options] = args as [string, string, ThreadReturnOptions | undefined]
      // Toward another of the person's devices: relayed there, and that device takes the Thread.
      const target = options?.to ? await returnTarget(options.to.name) : undefined
      if (target && "why" in target) return { handled: true, value: encodeRuntimeValue({ kind: "stayed", reason: target.why } satisfies ThreadReturnOutcome) }
      if (target && "device" in target) return { handled: true, value: encodeRuntimeValue(await returnOn(target, conversationId, move)) }
      return { handled: true, value: encodeRuntimeValue(await cloudReturns.bringBack(conversationId, move, options?.project !== undefined ? { project: options.project } : {})) }
    }
    if (channel === "mako:thread-harness-check" && cloudMoves) {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-harness-check`'s schema before routing it.
      const [conversationId] = args as [string]
      return { handled: true, value: encodeRuntimeValue(await cloudMoves.harnessCheck(conversationId)) }
    }
    if (cloudContinues) {
      if (channel === "mako:thread-continue-offer") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-continue-offer`'s schema before routing it.
        const [conversationId] = args as [string]
        return { handled: true, value: encodeRuntimeValue(await cloudContinues.offer(conversationId)) }
      }
      if (channel === "mako:thread-continue") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-continue`'s schema before routing it.
        const [conversationId, op] = args as [string, string]
        return { handled: true, value: encodeRuntimeValue(await cloudContinues.press(conversationId, op)) }
      }
      if (channel === "mako:continue-readings") return { handled: true, value: encodeRuntimeValue(cloudContinues.readings()) }
    }
    if (keepAwake) {
      if (channel === "mako:keep-awake") return { handled: true, value: encodeRuntimeValue(await keepAwake.state()) }
      if (channel === "mako:keep-awake-set") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:keep-awake-set`'s schema before routing it.
        const [change] = args as [Partial<KeepAwakeSettings>]
        return { handled: true, value: encodeRuntimeValue(await keepAwake.set(change)) }
      }
    }
    if (cloudConversations && (channel === "mako:cloud-thread-machine" || channel === "mako:cloud-keep-awake")) {
      // SAFETY: the dispatcher parsed this call's arguments with the channel's schema before routing it.
      const [conversationId, until] = args as [string, number | null | undefined]
      const machine = channel === "mako:cloud-keep-awake" ? await cloudConversations.keepAwake(conversationId, until ?? null) : await cloudConversations.threadMachine(conversationId)
      return { handled: true, value: encodeRuntimeValue(machine ?? null) }
    }
    if (cloudConversations && channel === "mako:cloud-machine-time") return { handled: true, value: encodeRuntimeValue(await cloudConversations.machineTime()) }
    if (cloudConversations && channel === "mako:cloud-desktop") {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-desktop`'s schema before routing it.
      const [conversationId, on] = args as [string, boolean | undefined]
      return { handled: true, value: encodeRuntimeValue((await cloudConversations.desktop(conversationId, on)) ?? null) }
    }
    // A Thread another device runs is moved by that device, wherever to: asked of it through the account.
    if (channel === "mako:thread-move" || channel === "mako:thread-move-check") {
      const owner = await cloudConversations?.route(channel, args)
      if (owner?.handled) return owner
    }
    if (channel === "mako:thread-move-check" && cloudMoves) {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-move-check`'s schema before routing it.
      const [conversationId, to] = args as [string, MoveTarget]
      return { handled: true, value: encodeRuntimeValue(await cloudMoves.check(conversationId, to)) }
    }
    if (channel === "mako:thread-move" && cloudMoves) {
      // SAFETY: the dispatcher parsed this call's arguments with `mako:thread-move`'s schema before routing it.
      const [conversationId, move, handOff, to] = args as [string, string, ThreadHandOff | undefined, ThreadMoveTarget | undefined]
      if (!to?.withFins) late.agentAsks?.retire(conversationId, "move")
      const desktopRead = !hostClient().startsWith(GATEWAY_CLIENT) && !hostSocketCall()?.sessionProof
      return { handled: true, value: encodeRuntimeValue(await cloudMoves.move(conversationId, move, handOff, to ? { to, desktopRead } : {})) }
    }
    if (cloudHandOffs) {
      if (channel === "mako:handoff-candidates") return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.candidates()) }
      if (channel === "mako:handoff-settings") return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.settings()) }
      if (channel === "mako:handoff-settings-set") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-settings-set`'s schema before routing it.
        const [onSleep] = args as [boolean]
        return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.setOnSleep(onSleep)) }
      }
      if (channel === "mako:handoff-settings-change") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-settings-change`'s schema before routing it.
        const [change] = args as [HandOffChange]
        const settings = await cloudHandOffs.change(change)
        // Turned off: what this Mac kept in the account goes with it.
        if (change.checkpoints === false) void late.checkpoints?.forgetAll().catch((error: Error) => hostWarn("checkpoints", "cloud checkpoints weren't all let go as they were turned off", { error: error.message }))
        return { handled: true, value: encodeRuntimeValue(settings) }
      }
      if (channel === "mako:cloud-checkpoints") {
        const listed = (await late.checkpoints?.list())?.threads ?? []
        // The account's Threads are this host's by ID: each one's title, from this store when it keeps it.
        const ids = listed.map((each) => ThreadIdSchema.safeParse(each.thread).data)
        const titles = threads.store?.titlesOf(ids.filter((id) => id !== undefined))
        const items: CloudCheckpointItem[] = listed.map((each, at) => {
          const title = ids[at] && titles?.get(ids[at])?.title
          return { thread: each.thread, ...title && { title }, at: each.at, bytes: each.bytes, changed: each.changed, unpushed: each.unpushed, left: each.left }
        })
        return { handled: true, value: encodeRuntimeValue(items) }
      }
      if (channel === "mako:cloud-checkpoints-delete") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:cloud-checkpoints-delete`'s schema before routing it.
        const [thread] = args as [string | undefined]
        if (thread) await late.checkpoints?.forget(thread, true)
        else await late.checkpoints?.forgetAll()
        return { handled: true, value: encodeRuntimeValue(true) }
      }
      if (channel === "mako:handoff-away-held") {
        // A window opening after startup missed the steps that restored these holds. Only that window needs them.
        for (const held of cloudMoves?.heldMoves() ?? []) web()?.event({ type: "thread-move-step", ...held }, hostClient())
        return { handled: true, value: encodeRuntimeValue(heldConversations(late.awayNotes?.held() ?? [])) }
      }
      if (channel === "mako:handoff-run-here") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff-run-here`'s schema before routing it.
        const [conversationId] = args as [string]
        const thread = threads.store?.journalPlacement(conversationId)?.thread
        const sessions = thread ? (threads.store?.threadSessions(thread) ?? []).map((each) => each.session) : []
        return { handled: true, value: encodeRuntimeValue((await late.awayNotes?.runHere(sessions)) ?? 0) }
      }
      if (channel === "mako:handoff") {
        // SAFETY: the dispatcher parsed this call's arguments with `mako:handoff`'s schema before routing it.
        const [handOff, why] = args as [string, "quit"]
        return { handled: true, value: encodeRuntimeValue(await cloudHandOffs.handOff(handOff, why)) }
      }
    }
    const cloud = await cloudConversations?.route(channel, args, here)
    return cloud?.handled || cloud?.local || cloud?.elsewhere ? cloud : opened.route(channel, args)
  }
}
