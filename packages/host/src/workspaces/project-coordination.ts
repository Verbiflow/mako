import type { StagingRequest, StagingView } from "../contracts/project-coordination.js"
import { createHash } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { Json } from "@mako/protocol"
import { hostStopping } from "../base/host-scope.js"
import { applyProjectChange, ProjectChangeSchema, ProjectQueueSchema, type ProjectQueue, ProjectStateSchema, type ProjectChange, type ProjectCoordination, type ProjectMember, type ProjectState } from "@mako/protocol/project-coordination"
import { maskWritten } from "../base/written-mask.js"
import { projectKeyOf } from "../contracts/project-identity.js"
import { checkoutKey } from "../contracts/worktree-paths.js"

const RowSchema = z.lazy(() => z.object({ state: z.string() }))
const TextSchema = z.string()

interface CoordinationSource {
  owner(): string | undefined
  listed(owner: string | undefined): (ProjectMember & { folder: string; sessionId?: string })[]
  identities(folders: string[]): Promise<Record<string, string | null>>
}

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

/** A project exists even before its first edit. Keep just its current facts, independent of any Session journal. */
export class ProjectCoordinationStore {
  staging?: (request: StagingRequest) => Promise<StagingView | null>
  queue?: (request: { projectId: string; owner: string | undefined }) => Promise<ProjectQueue | undefined>
  exchange?: (request: { projectId: string; threadId: string; owner: string; change?: ProjectChange }) => Promise<ProjectState>

  private readonly file: string
  private readonly source: CoordinationSource

  constructor(file: string, source: CoordinationSource) {
    this.file = file
    this.source = source
  }

  read(threadId: string) {
    return this.access(threadId)
  }

  change(threadId: string, change: ProjectChange) {
    return this.access(threadId, ProjectChangeSchema.parse(change))
  }

  recordTest(threadId: string, change: Extract<ProjectChange, { kind: "evidence" }>, destination: string, permits: () => boolean) {
    return this.access(threadId, ProjectChangeSchema.parse(change), { destination, permits })
  }

  async localProject(threadId: string) {
    const { owner, projectId, own, current } = await this.membership(threadId)
    const { sessionId, folder } = own
    const permits = () => current().some(row => row.threadId === threadId && row.sessionId === sessionId && row.folder === folder)
    if (!sessionId || !permits()) throw new Error("Open a local Session in the project.")
    return { owner, projectId, sessionId, folder, permits }
  }

  async membership(threadId: string) {
    const owner = this.source.owner()
    const listed = this.source.listed(owner)
    const own = listed.find(row => row.threadId === threadId)
    if (!own) throw new Error("Reopen a local Thread in this project.")
    const folders = [...new Set(listed.map(row => row.folder))]
    const identities = await this.source.identities(folders)
    const key = (folder: string) => identities[folder] ?? "local:" + digest(checkoutKey(folder))
    const projectId = key(own.folder)
    const matching = new Set(folders.filter(folder => key(folder) === projectId))
    // Recheck after every asynchronous read. A Thread spanning two projects cannot act for either.
    const current = () => {
      if (owner !== this.source.owner()) throw new Error("Reopen the Thread on its account.")
      const rows = this.source.listed(owner)
      const outside = new Set(rows.filter(row => !matching.has(row.folder)).map(row => row.threadId))
      if (outside.has(threadId) || !rows.some(row => row.threadId === threadId && row.folder === own.folder))
        throw new Error("Reopen a Thread in one project.")
      return rows.filter(row => !outside.has(row.threadId))
    }
    return { owner, projectId, own, current }
  }

  private async access(threadId: string, change?: ProjectChange, test?: { destination: string; permits(): boolean }): Promise<ProjectCoordination> {
    const { owner, projectId, current } = await this.membership(threadId)
    let rows = current()
    if (change) checkText(change)
    let queue
    if (this.queue) {
      const result = await this.queue({ projectId, owner })
      if (result) queue = ProjectQueueSchema.parse(result)
      rows = current()
    }
    if (test && (queue?.destination !== test.destination || !test.permits()))
      throw new Error("Reconnect the enrolled queue before recording test results.")
    let state: ProjectState
    if (owner && projectKeyOf(projectId)) {
      if (!this.exchange) throw new Error("Reconnect the account before coordinating this project.")
      state = ProjectStateSchema.parse(await this.exchange({ owner, projectId, threadId, change }))
      rows = current()
    } else {
      state = this.local(digest(JSON.stringify([owner, projectId])), threadId, change)
    }
    const members = new Map<string, ProjectMember>()
    for (const { threadId, title, parentThreadId } of rows)
      members.set(threadId, { threadId, title: maskWritten(title), parentThreadId })
    const threads = [...members.values()]
    for (const member of threads) {
      if (member.parentThreadId && !members.has(member.parentThreadId)) delete member.parentThreadId
    }
    const snapshot = { ...state, projectId, threads, ...(queue && { queue }) }
    checkText(snapshot)
    return snapshot
  }

  private local(key: string, threadId: string, change?: ProjectChange): ProjectState {
    const db = new DatabaseSync(this.file)
    try {
      db.exec("CREATE TABLE IF NOT EXISTS projects (scope TEXT PRIMARY KEY, state TEXT NOT NULL)")
      if (change) db.exec("BEGIN IMMEDIATE")
      const row = db.prepare("SELECT state FROM projects WHERE scope = ?").get(key)
      const current = row ? ProjectStateSchema.parse(JSON.parse(RowSchema.parse(row).state)) :
        { version: 0, claims: [], decisions: [], evidence: [] }
      if (!change) return current
      const next = applyProjectChange(current, threadId, change, Date.now())
      db.prepare("INSERT OR REPLACE INTO projects VALUES (?, ?)").run(key, JSON.stringify(next))
      db.exec("COMMIT")
      return next
    } finally {
      db.close()
    }
  }
}

function checkText(value: ProjectState | ProjectChange) {
  if (!hostStopping()?.masked) return
  JSON.stringify(value, (_key, field: Json | undefined) => {
    const text = TextSchema.safeParse(field).data
    if (text && maskWritten(text) !== text)
      throw new Error("Remove private values before sharing project information.")
    return field
  })
}
