import type { ThreadRef } from "@mako/sessions"
import { writeMessage } from "@mako/sessions/context-wire"
import { findThreadReference, parseThreadToken, referenceItems, threadReferenceId, threadToken } from "@mako/sessions/thread-references"
import type { AgentContextInput, AgentsThreads } from "../contracts/agent-tools.js"
import { APEX_WORD, FIN_WORD, type AgentRefused, type ThreadParent } from "../contracts/agents.js"
import { finName } from "../contracts/children.js"
import type { PromptAttachment } from "../contracts/providers-acp.js"
import { ThreadIdSchema, type ThreadId } from "../contracts/thread-identity.js"
import { threadHandle } from "../contracts/thread-handles.js"
import type { ThreadWorktree } from "../contracts/thread-worktrees.js"
import { projectFolder } from "../contracts/worktree-paths.js"
import type { ThreadStore } from "../threads/index.js"
import { heldReferences, treeEdges } from "./thread-tree.js"
import { noteLine } from "./agent-tool-compact.js"
import { APEX_PREFIX, THREAD_PREFIX } from "./apex-messages.js"
import { type AgentPlaces, placeName } from "./agent-places.js"
import { filesToSend, tooMuchToCarry } from "./sent-files.js"
import { hostCorrelation, withHostClient } from "../base/host-client.js"
import type { AgentsDeps, OtherApexRef } from "./agent-deps.js"
import { type Apex, placeOf } from "./queued-starts.js"
import type { FinIndex } from "./fin-index.js"
import type { FinStates } from "./fin-states.js"

/** Conversations `agents_list` with `scope: threads` answers with. */
const THREADS_LISTED = 20

/**
 * The rows of a harness each exact id can mean: a Fin's reach looks up every row it lists, so a walk of all of them for
 * each would be a walk of their square. An id with no row of its own may be a short one, which only that walk can tell.
 */
function referenceIndex(rows: readonly ThreadRef[]): Map<string, ThreadRef[]> {
  const byId = new Map<string, ThreadRef[]>()
  for (const row of rows)
    for (const id of new Set([row.nativeId, threadReferenceId(row)])) {
      const held = byId.get(id)
      if (held) held.push(row)
      else byId.set(id, [row])
    }
  return byId
}

export const NO_CLOUD_FILES = `Files don't go to a ${FIN_WORD} in the cloud yet: commit and push them on its branch, and name the commit.`

export function olderForFiles(where: string): string {
  return `${where} runs a Mako from before messages carried files: commit and push them, and name the commit, or update Mako there.`
}

/** Runs what sends `files` as this host: it read them for the agent, on whoever's call this is, and only a caller here may name a path (`LiveAssets`). */
export function asHost<Result>(files: readonly PromptAttachment[], run: () => Result): Result {
  return files.some((file) => file.path) ? withHostClient("app", run, false, hostCorrelation()) : run()
}

/** What `ThreadReach` is built on. */
interface ThreadReachParts {
  deps: Pick<AgentsDeps, "archived" | "catalog" | "live" | "references" | "threadData">
  store: () => ThreadStore | undefined
  places: AgentPlaces | undefined
  index: FinIndex
  states: FinStates
}

/**
 * What a brief or a message brings with it: the Threads it refers to, as far as its sender may reach them, and the files
 * it carries. It also finds the person's other top-level Threads by name and handle.
 */
export class ThreadReach {
  private readonly deps: ThreadReachParts["deps"]
  private readonly store: () => ThreadStore | undefined
  private readonly places: AgentPlaces | undefined
  private readonly index: FinIndex
  private readonly states: FinStates

  constructor(parts: ThreadReachParts) {
    this.deps = parts.deps
    this.store = parts.store
    this.places = parts.places
    this.index = parts.index
    this.states = parts.states
  }

  /** The files an agent named, held to what it may read (`filesToSend`): its folder, and the data of its Threads. */
  filesFrom(sender: Apex, paths: readonly string[] | undefined): Promise<PromptAttachment[] | { refused: string }> {
    const cwd = sender.conversation ? this.deps.live.session(sender.conversation)?.cwd : undefined
    const data = this.deps.threadData
    const own = data && paths?.length ? [sender.thread, ...treeEdges(this.store()!.edges(), sender.thread).map((edge) => edge.child)].map((thread) => data(thread)) : []
    return filesToSend(paths, { ...(cwd && { cwd }), tier: this.states.tierOf(sender), folders: own })
  }

  /** Sends a message whose files are kept first, off the send's own turn, as a window's are (`LiveConversations.holdAttachments`). */
  withFiles<Result>(request: string, files: readonly PromptAttachment[], run: () => Promise<Result>): Promise<Result> {
    return files.length ? asHost(files, async () => {
      await this.deps.live.holdAttachments?.(request, files)
      return run()
    }) : run()
  }

  /** Why files can't go to a Fin on another place with a message: undefined when they can. */
  async whyNoFiles(edge: ThreadParent, files: readonly PromptAttachment[]): Promise<string | undefined> {
    if (!edge.placed || !this.places) return undefined
    const { target } = edge.placed
    if (target.kind === "cloud") return NO_CLOUD_FILES
    const offers = await this.places.capabilities(target, placeOf(edge.asked.place))
    return "refused" in offers ? offers.why : offers.files !== 1 ? olderForFiles(placeName(target)) : tooMuchToCarry(files, placeName(target))
  }

  /**
   * The Threads `context` names as `thread:<harness>:<id>` refs, each what a person's picker would have written, or a
   * refusal naming the one that isn't known or isn't this caller's to attach (`reachOf`). A ref goes as it is: a
   * reference the catalog can't place says so in its item, as a chip's does.
   */
  threadRefs(apex: Apex, context: readonly AgentContextInput[] | undefined): readonly string[] | AgentRefused {
    if (!context?.length) return []
    const reach = this.reachOf(apex)
    const refs: string[] = []
    for (const { thread } of context) {
      const found = this.threadRef(apex, thread)
      if (found && "refused" in found) return found
      const ref = found?.ref
      if (!ref) return { refused: "unknown-thread", why: `${thread} isn't a Thread here: name it by a thread:<harness>:<id> ref, a Thread's handle or ID, or a ${FIN_WORD}'s name. agents_list with scope threads finds one.` }
      if (!reach(ref)) return { refused: "access", why: `${thread} is outside this ${FIN_WORD}'s reach: it attaches Threads of its own tree and those it holds by reference. Its lead can hand one down with context.` }
      refs.push(ref)
    }
    return refs
  }

  /**
   * What this caller may attach or find, the one check for both, since what's attached can be read and exported
   * (`thread_history`). The person's picker offers everything to the Apex they talk to, whose every attach shows as a
   * chip in its Thread. A Fin below reaches its own tree and what it holds by reference, so a Thread comes down only as
   * an Apex deliberately hands it on. This scopes what agents are offered and can ask Mako for; it isn't a sandbox. A
   * Fin's shell runs as the person, so `mako send` reaches the host as them, and a chip written that way is theirs.
   * Keys are the harness and the ids a ref can carry, so spellings of one session match.
   */
  private reachOf(apex: Apex): (ref: string) => boolean {
    const store = this.store()!
    if (!store.edges().of(apex.thread)) return () => true
    // Each harness's rows, once: a list is capped after it's filtered, so one of everything can hide all of a harness.
    const listed = new Map<string, { rows: ThreadRef[]; byId: Map<string, ThreadRef[]> }>()
    const listOf = (harness: string) => {
      const held = listed.get(harness)
      if (held) return held
      const rows = this.deps.references?.list({ harness }) ?? []
      const list = { rows, byId: referenceIndex(rows) }
      listed.set(harness, list)
      return list
    }
    const keysOf = (ref: string): string[] => {
      const token = parseThreadToken(ref)
      if (!token) return []
      const { rows, byId } = listOf(token.harness)
      const row = findThreadReference(byId.get(token.id) ?? rows, token.harness, token.id)
      return [token.id, ...(row ? [row.nativeId, threadReferenceId(row)] : [])].map((id) => `${token.harness}\0${id}`)
    }
    const tree = treeEdges(store.edges(), apex.thread)
    const family = [apex.thread, tree[0]?.parent, ...tree.map((edge) => edge.child)].flatMap((thread) => (thread ? this.refsOfThread(ThreadIdSchema.parse(thread)) : []))
    const held = heldReferences(this.index.conversationsOfThread(apex.thread).flatMap((conversation) => this.deps.live.snapshot(conversation)?.requests ?? []))
    const reached = new Set([...family, ...held.map((reference) => reference.ref)].flatMap(keysOf))
    return (ref) => keysOf(ref).some((key) => reached.has(key))
  }

  /**
   * A ref as written, or the ref of a Thread by its ID or its handle, or of a Fin of the caller's tree by its name: a
   * Fin's name first, so one that reads as a handle names the Fin. A handle several Threads share is refused with them.
   */
  private threadRef(apex: Apex, named: string): { ref: string } | AgentRefused | undefined {
    const bare = named.trim().replace(/^@/, "")
    if (parseThreadToken(bare)) return { ref: bare }
    const store = this.store()!
    const name = finName(bare)
    const known = treeEdges(store.edges(), apex.thread).find((edge) => edge.child === bare || edge.name === name)?.child ?? ThreadIdSchema.safeParse(bare).data
    const handled = known ? undefined : this.threadByHandle(bare, "unknown-thread")
    if (handled && "refused" in handled) return handled
    const thread = known ?? handled?.thread
    const ref = thread && store.thread(thread) ? this.refOfThread(thread) : undefined
    return ref === undefined ? undefined : { ref }
  }

  /** A Thread's ref: its newest session its harness keeps; `thread_history` reads every session of the Thread from any. */
  private refOfThread(thread: ThreadId): string | undefined {
    const natives = this.nativesOf(thread)
    const session = [...natives].reverse().find((native) => this.deps.catalog.nativePath({ harness: native.harness, nativeId: native.nativeId })) ?? natives.at(-1)
    return session && threadToken(session.harness, session.nativeId).slice(1)
  }

  private refsOfThread(thread: ThreadId): string[] {
    return this.nativesOf(thread).map((native) => threadToken(native.harness, native.nativeId).slice(1))
  }

  /**
   * The native sessions a Thread ran in, oldest first, from what's listed: a Fin's reach walks every Thread of its
   * tree, and reading each conversation in for this read 74 journals back at once.
   */
  private nativesOf(thread: ThreadId): { harness: string; nativeId: string }[] {
    const conversation = this.index.conversationOf(thread)
    const bindings = conversation ? this.deps.live.nativeIds(conversation).map(({ provider, nativeId }) => ({ harness: provider, nativeId })) : []
    if (bindings.length) return bindings
    const store = this.store()!
    return (store.thread(thread)?.sessions ?? []).flatMap((session) => store.sessionContents(session).natives.flatMap(({ path }) => {
      const row = this.deps.catalog.ref(path)
      return row ? [{ harness: row.harness, nativeId: row.nativeId }] : []
    }))
  }

  /**
   * An agent's words as a message, with the Threads `refs` names attached in the one format a person's chip writes and
   * stored as its grants. Its words go through the format too, so a block it spelled out is text, and draws as text.
   */
  async withContext(words: string, refs: readonly string[]): Promise<{ text: string; grants?: string[] }> {
    const references = this.deps.references
    const items = refs.length && references
      ? await referenceItems(refs, (harness, id) => findThreadReference(references.list({ harness }), harness, id), (threads) => Promise.all(threads.map((thread) => references.transcriptArtifact(thread.path))))
      : []
    const grants = items.flatMap((item) => (item.attrs.ref ? [item.attrs.ref] : []))
    return { text: writeMessage({ body: words, items }), ...(grants.length > 0 && { grants }) }
  }

  /** What an `@` picker offers this caller (`reachOf`): by a Thread's ID or a Fin's name, else the conversations whose titles hold the words, newest first. */
  threadsMatching(apex: Apex, query: string | undefined): AgentsThreads {
    const references = this.deps.references
    const reach = this.reachOf(apex)
    const rows = references?.list({}) ?? []
    const refOf = (row: ThreadRef) => threadToken(row.harness, threadReferenceId(row)).slice(1)
    const one = query ? this.threadRef(apex, query) : undefined
    const named = one && !("refused" in one) ? one.ref : undefined
    if (named) {
      const token = parseThreadToken(named)
      const exact = token ? findThreadReference(rows, token.harness, token.id) : undefined
      return { threads: reach(named) ? [{ ref: named, harness: token?.harness ?? "", ...(exact?.title && { title: exact.title }), ...(exact?.updatedAt && { updatedAt: exact.updatedAt }) }] : [] }
    }
    const words = query?.trim().toLowerCase()
    const found = (words ? rows.filter((row) => row.title?.toLowerCase().includes(words)) : rows).filter((row) => reach(refOf(row))).slice(0, THREADS_LISTED)
    return { threads: found.map((row) => ({ ref: refOf(row), harness: row.harness, ...(row.title && { title: row.title }), ...(row.updatedAt && { updatedAt: row.updatedAt }) })) }
  }

  /**
   * Every top-level Thread of the person's on this host but the caller's own tree's: no Thread above it, a
   * conversation here that isn't archived or run from another device, read from the listing and the store, so one this
   * host hasn't read in since it started is one too. The conversation that speaks for each is its front (`frontOf`).
   */
  topThreads(caller: Apex): OtherApexRef[] {
    const store = this.store()!
    this.index.sync()
    const edges = store.edges()
    const own = this.index.rootOf(caller.thread)
    const found = new Map<string, string | undefined>()
    for (const summary of this.deps.live.listed()) {
      const id = summary.session.id
      const thread = store.journalPlacement(id)?.thread
      if (!thread || thread === own || edges.of(thread) || summary.elsewhere !== undefined || this.deps.archived?.(id)) continue
      if (!found.get(thread)) found.set(thread, summary.session.title)
    }
    return [...found].flatMap(([thread, said]) => {
      const record = store.thread(ThreadIdSchema.parse(thread))
      const first = record?.sessions[0]
      const conversation = first && this.index.frontOf(thread, first)
      if (!conversation || this.deps.archived?.(conversation)) return []
      const title = record.title ?? said
      return [{ thread, conversation, ...(title && { title }) }]
    })
  }

  /**
   * Another top-level Thread by its Thread, its title or its handle (`topThreads`): a title before a handle, so
   * one that reads as a handle still names its own Thread. A title two share is refused with their handles, and a
   * handle several Threads share with each a character longer.
   */
  otherApexNamed(caller: Apex, ref: string): OtherApexRef | AgentRefused {
    const others = this.topThreads(caller)
    const words = ref.trim().toLowerCase()
    const found = others.filter((other) => other.thread === ref.trim() || other.title?.trim().toLowerCase() === words)
    if (found.length === 1) return found[0]
    if (found.length) return { refused: "unknown-apex", why: `${found.length} Threads are titled ${ref}: name one by its handle: ${found.map((other) => `${this.store()!.apex(other.thread) ? APEX_PREFIX : THREAD_PREFIX}${this.handleOf(other.thread)}`).join(", ")}.` }
    const handled = this.threadByHandle(ref, "unknown-apex")
    if (handled && "refused" in handled) return handled
    const thread = handled?.thread ?? ThreadIdSchema.safeParse(ref.trim()).data
    const named = thread && others.find((other) => other.thread === thread)
    if (named) return named
    // A Thread it does name, which isn't one to message: a Fin, whose Apex is; or the caller's own tree.
    const above = thread && this.store()!.edges().of(thread)
    if (above) return { refused: "unknown-apex", why: `${ref} is a ${FIN_WORD} of ${above.parent}, which speaks for it: message that Thread, at the top of its tree, instead. Nothing was sent.` }
    if (thread && this.index.rootOf(thread) === this.index.rootOf(caller.thread)) return { refused: "unknown-apex", why: `${ref} is this Thread's own. Nothing was sent.` }
    // The Apexes here, as `scope: apexes` lists them: an ordinary Thread is named only by whoever knows it.
    const apexes = others.filter((other) => this.store()!.apex(other.thread))
      .map((other) => `${APEX_PREFIX}${this.handleOf(other.thread)}${other.title ? ` ("${noteLine(other.title, 60)}")` : ""}`).join(", ")
    return { refused: "unknown-apex", why: `No other top-level Thread of the person's here is ${ref}${apexes ? `; their ${APEX_WORD}es here are ${apexes}` : ""}. Name one by its handle, title or Thread ID.` }
  }

  /**
   * A Thread's handle as an agent reads and writes it (`threadHandle`): its project's word, from the folder its
   * conversation works in or the project its worktree was made from, and as many characters of its code as name it
   * alone among the person's Threads here, so a handle copied from a list finds one Thread.
   */
  handleOf(thread: string, length?: number, worktrees?: readonly ThreadWorktree[]): string {
    const store = this.store()!
    const conversation = this.index.conversationOf(thread)
    const cwd = conversation ? this.deps.live.session(conversation)?.cwd : undefined
    return threadHandle(thread, projectFolder(worktrees ?? store.worktrees(), cwd) ?? cwd, length ?? store.handleLength(thread))
  }

  /**
   * The Thread a typed handle names (`ThreadStore.threadByHandle`); a refusal naming those that share what was typed,
   * each by a handle that finds it alone; or undefined when it isn't a handle or no Thread has it.
   */
  private threadByHandle(typed: string, refused: AgentRefused["refused"]): { thread: ThreadId } | AgentRefused | undefined {
    const found = this.store()!.threadByHandle(typed)
    if (found?.kind === "found") return { thread: ThreadIdSchema.parse(found.thread) }
    if (found?.kind !== "ambiguous") return undefined
    const named = found.threads.map(({ thread, length }) => {
      const title = this.store()!.thread(ThreadIdSchema.parse(thread))?.title
      return `${this.handleOf(thread, length)}${title ? ` ("${noteLine(title, 60)}")` : ""}`
    })
    return { refused, why: `${found.threads.length + found.more} Threads share the handle ${typed.trim()}: ${named.join(", ")}${found.more ? ` and ${found.more} more` : ""}. Name one with more of its characters.` }
  }
}
