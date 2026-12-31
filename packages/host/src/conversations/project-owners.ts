import type { ProjectBinding, ProjectRelease } from "../contracts/project-identity.js"
import { AdmissionRefusedError } from "../contracts/host-connection.js"
import { namedUuid } from "./cloud-moves.js"
import { randomUUID } from "node:crypto"
import type { ProjectApexReply, ProjectApexRequest, ProjectApexState } from "@mako/protocol/project-apex"
import type { ListedSession } from "@mako/protocol/thread-listing"
import type { ThreadStore } from "../threads/index.js"

export interface ProjectAuthority {
  device: string
  current(): boolean
  apex(request: ProjectApexRequest): Promise<ProjectApexReply>
}

interface Scope {
  project: string
  account: ProjectAuthority
  store: ThreadStore
  local: string
  owner: string
  current(): boolean
  binding(first: string): ProjectBinding
}

type Reserved = Extract<ProjectApexState, { kind: "reserved" }>
type Confirmed = Extract<ProjectApexState, { kind: "confirmed" }>
const reconnect = "Reconnect the project’s device and reopen the project. Check the original Thread before sending again."

function check(scope: Scope) {
  if (!scope.current() || !scope.account.current()) throw new Error(reconnect)
}

async function exchange(scope: Scope, request: ProjectApexRequest) {
  check(scope)
  const answer = await scope.account.apex(request).catch(() => { throw new Error(reconnect) })
  check(scope)
  if (request.kind !== "read" && answer.applied !== true) throw new Error(reconnect)
  return answer.state
}

/** A move can change the owner of a Session, never its identity. The local journal must agree with the listing. */
function placement(scope: Scope, conversation: string) {
  const placed = scope.store.journalPlacement(conversation)
  if (!placed || !scope.store.journalBelongsTo(conversation, scope.owner)) return
  const execution = scope.store.execution(placed.session)
  return !execution || execution.state === "here"
    ? { threadId: placed.thread, session: placed.session, placement: execution?.generation ?? 1 }
    : undefined
}

function admission(scope: Scope, state: Confirmed) {
  return namedUuid(JSON.stringify([scope.project, state.deviceId, state.generation, state.conversationId, state.threadId, state.session, state.placement]))
}

export class ProjectOwners {
  private revision = 0
  private readonly releasing = new Set<string>()
  private readonly pending = new Map<string, { scope: Scope; state: Reserved }>()
  private readonly opened = new Map<string, { scope: Scope; state: Confirmed | Reserved }>()

  /** The sender may still see the old listing. Check the owner's binding at the instant of admission. */
  admit(id: string, proof: string | undefined) {
    for (const { scope, state } of this.opened.values()) {
      if (state.kind !== "confirmed" || state.deviceId !== scope.account.device || state.conversationId !== id ||
          !scope.current() || !scope.account.current() || admission(scope, state) !== proof) continue
      const at = placement(scope, id)
      if (at?.session === state.session && at.threadId === state.threadId && at.placement === state.placement &&
          scope.binding(id).conversation === id) return
    }
    throw new AdmissionRefusedError("Reopen the project on its current device before sending.")
  }

  reset() {
    this.revision++
    this.pending.clear()
    this.opened.clear()
  }

  /** Unlisting can also mean a move or an older row leaving the sync window. It never authorizes release. */
  unlisted(sessions: readonly string[]) {
    this.revision++
    if (!this.opened.size) return
    const gone = new Set(sessions)
    for (const [key, { state }] of this.opened) {
      if (state.kind === "confirmed" && gone.has(state.session)) this.opened.delete(key)
    }
  }

  private remember(scope: Scope, state: Confirmed | Reserved) {
    this.opened.delete(scope.local)
    this.opened.set(scope.local, { scope, state })
    if (this.opened.size > 128) this.opened.delete(this.opened.keys().next().value!)
  }

  /** Preview and confirmation both read authority. Never infer release from disappearance or retry a lost write. */
  async release(scope: Scope, listing: (session: string) => ListedSession | undefined, choice?: string): Promise<ProjectRelease> {
    const read = () => exchange(scope, { kind: "read", project: scope.project })
    const state = await read()
    if (state.kind === "released") return { kind: "released" }
    if (state.kind !== "confirmed" || state.deviceId !== scope.account.device) {
      if (choice !== undefined || state.kind === "reserved") throw new Error(reconnect)
      return { kind: state.kind === "empty" ? "unlinked" : "elsewhere" }
    }
    const at = placement(scope, state.conversationId)
    const row = listing(state.session)
    if (!at || at.threadId !== state.threadId || at.session !== state.session || at.placement !== state.placement ||
        scope.binding(state.conversationId).thread !== state.threadId || !row?.apex || row.move || row.continued || row.capture ||
        row.state === "moving" || row.runsOn.kind !== "device" || row.runsOn.deviceId !== state.deviceId ||
        row.session !== state.session || row.conversation !== state.conversationId || row.thread !== state.threadId ||
        row.generation !== state.placement || row.project?.identity !== scope.project) throw new Error(reconnect)
    const current = JSON.stringify([scope.project, state.deviceId, state.generation, state.conversationId, state.threadId, state.session, state.placement])
    if (choice === undefined) return { kind: "owner", choice: current }
    if (current !== choice || this.releasing.has(scope.project)) throw new Error(reconnect)
    this.releasing.add(scope.project)
    this.revision++
    for (const [key, held] of this.opened) {
      if (held.scope.project === scope.project) this.opened.delete(key)
    }
    this.pending.delete(state.conversationId)
    const result = await exchange(scope, {
      kind: "release", project: scope.project, generation: state.generation, conversationId: state.conversationId, op: randomUUID(),
    }).catch(read).finally(() => this.releasing.delete(scope.project))
    if (result.kind !== "released" || result.generation !== state.generation + 1) throw new Error(reconnect)
    return { kind: "released" }
  }

  async reserve(scope: Scope) {
    // Only generation zero can start work here. A released or stranded binding needs explicit recovery.
    const state = await exchange(scope, { kind: "reserve", project: scope.project, op: randomUUID(), generation: 0, conversationId: scope.local })
    if (state.kind !== "reserved" || state.deviceId !== scope.account.device || state.conversationId !== scope.local) throw new Error(reconnect)
    this.remember(scope, state)
    if (this.pending.size >= 128) this.pending.delete(this.pending.keys().next().value!)
    this.pending.set(scope.local, { scope, state })
  }

  /** Publication may follow launch. Only a matching listing can finish that reservation. A lost answer waits for reopen. */
  listed(rows: readonly ListedSession[]) {
    if (!this.pending.size) return
    for (const row of rows) {
      const held = this.pending.get(row.conversation)
      if (!held || row.state === "failed" || row.move || row.continued || row.capture || row.state === "moving" || !row.apex || row.project?.identity !== held.scope.project || row.runsOn.kind !== "device" ||
          row.runsOn.deviceId !== held.scope.account.device) continue
      this.pending.delete(row.conversation)
      void this.publish(held.scope, held.state).catch(() => { /* Reconcile from the authority on the next explicit open. */ })
    }
  }

  private async publish(scope: Scope, previous: Reserved | Confirmed | { kind: "empty"; generation: 0; conversationId: string }) {
    check(scope)
    const at = placement(scope, previous.conversationId)
    if (!at || scope.binding(previous.conversationId).thread !== at.threadId) throw new Error(reconnect)
    const revision = this.revision
    const state = await exchange(scope, {
      kind: previous.kind === "empty" ? "adopt" : previous.kind === "reserved" ? "confirm" : "transfer", project: scope.project, op: randomUUID(),
      generation: previous.generation, conversationId: previous.conversationId, ...at,
    })
    if (revision !== this.revision || this.releasing.has(scope.project) || state.kind !== "confirmed" || state.deviceId !== scope.account.device || state.conversationId !== previous.conversationId ||
        state.threadId !== at.threadId || state.session !== at.session || state.placement !== at.placement) throw new Error(reconnect)
    this.remember(scope, state)
    return state
  }

  async resolve(scope: Scope, remote: (conversation: string) => ListedSession | undefined, expected?: string, link?: string): Promise<ProjectBinding> {
    check(scope)
    if (this.releasing.has(scope.project)) throw new Error(reconnect)
    const revision = this.revision
    const held = this.opened.get(scope.local)
    if (expected && (!held || held.scope.project !== scope.project || !held.scope.current() || !held.scope.account.current())) throw new Error(reconnect)
    let state = expected && held ? held.state : await exchange(scope, { project: scope.project, kind: "read" })
    if (revision !== this.revision) throw new Error(reconnect)
    if (link && (expected || state.kind !== "empty")) throw new Error(reconnect)
    if (state.kind === "empty") {
      const local = scope.binding(scope.local)
      if (!local.thread && !link) return local
      if (!local.thread || !placement(scope, scope.local)) throw new Error(reconnect)
      const choice = JSON.stringify([scope.project, scope.local, local.thread])
      if (!link) return { ...local, link: choice }
      if (link !== choice) throw new Error(reconnect)
      state = await this.publish(scope, { ...state, conversationId: scope.local })
    }
    if (state.kind === "released") throw new Error(reconnect)
    const first = state.conversationId
    const prior = scope.store.journalPlacement(scope.local)
    if (prior && scope.local !== first) throw new Error("Two project Apexes disagree. Open the original Thread from project details.")
    let local = placement(scope, first)
    if (state.kind === "reserved") {
      if (state.deviceId !== scope.account.device || !local || first !== scope.local) throw new Error(reconnect)
      if (expected && expected === first) return scope.binding(first)
      if (expected) throw new Error(reconnect)
      this.pending.delete(first)
      state = await this.publish(scope, state)
      local = placement(scope, first)
    } else if (!expected && local && local.threadId === state.threadId && local.session === state.session && local.placement > state.placement) {
      state = await this.publish(scope, state)
      local = placement(scope, first)
    }
    let result: ProjectBinding
    if (state.deviceId === scope.account.device) {
      if (!local || local.threadId !== state.threadId || local.session !== state.session || local.placement !== state.placement) throw new Error(reconnect)
      result = scope.binding(first)
    } else {
      const row = remote(first)
      if (local || !row || row.runsOn.kind !== "device" || row.runsOn.deviceId !== state.deviceId || row.thread !== state.threadId ||
          row.session !== state.session || row.generation !== state.placement || row.conversation !== first || row.project?.identity !== scope.project ||
          !row.apex || row.state === "failed" || row.state === "waiting" || row.move || row.continued || row.capture || row.state === "moving") throw new Error(reconnect)
      result = { thread: row.thread, conversation: row.conversation, first, ownerSession: row.session, localDraft: scope.local, admission: admission(scope, state) }
    }
    if (revision !== this.revision || (expected && expected !== result.conversation)) throw new Error(reconnect)
    this.remember(scope, state)
    return result
  }
}
