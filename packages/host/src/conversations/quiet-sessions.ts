import { dirname, relative, sep } from "node:path"
import { projectKey } from "@mako/protocol/account-rules"
import { HISTORY_WRITE_ROWS, ArchiveSessionSchema, type ArchiveSession } from "@mako/protocol/session-history"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { isJournalRecords } from "@mako/sessions/journal-records"
import { locateCheckout } from "../base/checkout-location.js"
import { syncArea, type SyncAreaReporter } from "../base/sync-areas.js"
import type { CloudAccount, HistoryIndex } from "../usage/index.js"
import type { CheckoutRepositories } from "./listed-repositories.js"
import { SWEEP_MS, type ArchiveSource } from "./session-report.js"

/** Read the same repository key as the caller, including the folder inside a monorepo. */
export async function historyProject(repositories: Pick<CheckoutRepositories, "read">, folder: string) {
  const repository = await repositories.read(folder)
  if (!repository) return
  const checkout = await locateCheckout(folder)
  if (!checkout) return
  const prefix = relative(checkout.linked?.path ?? dirname(checkout.gitDir), folder)
  if (prefix.startsWith("..")) return
  return projectKey(repository.url, prefix.split(sep).join("/"))
}

type Owner = Pick<CloudAccount, "accountId" | "sessionEnrollment" | "deviceId" | "historyHeads" | "publishHistory">
type Inventory = Map<string, ArchiveSession>


interface Publication {
  inventory: Inventory
  changed: ArchiveSession[]
  withdrawn?: string[]
  missing: Set<string>
  offset: number
}

/** A complete inventory on startup, then independently committed changes. Only the latest waiting sweep matters. */
export class QuietSessions {
  readonly #account: () => Owner | undefined
  readonly #project: (folder: string) => Promise<string | undefined>
  readonly #index?: HistoryIndex
  readonly #now: () => number
  #owner?: { account: string; device: string; enrollment?: string }
  #sent?: Inventory
  #revision?: number
  #interrupted?: Publication
  #missing = new Set<string>()
  #nextCheck = 0
  readonly #projects = new Map<string, string | undefined>()
  #desktop = false
  #probedThrough = 0
  #probeDue = false
  #pending?: { account: string; rows: ReportedSession[]; archive?: ArchiveSource[]; preserve: boolean; enrollment?: string }
  #writing?: Promise<void>
  /** One line per publication, and one per refusal, so a silent inventory can't happen again (`docs/tracing.md`). */
  readonly #area: SyncAreaReporter

  constructor(account: () => Owner | undefined, project: (folder: string) => Promise<string | undefined>, now = Date.now, index?: HistoryIndex,
    area = syncArea("history-inventory", "Older Threads listed in the account")) {
    this.#area = area
    this.#index = index
    this.#account = account
    this.#project = project
    this.#now = now
  }

  /** An upload can finish just after a missing-head check. Ask the next full report for one fresh page. */
  uploaded(at: number): boolean {
    if (!this.#desktop || !this.#missing.size || at <= this.#probedThrough) return false
    this.#probedThrough = at
    if (this.#probeDue) return false
    this.#probeDue = true
    return true
  }

  update(rows: ReportedSession[], preserve = false, archive?: ArchiveSource[]): Promise<void> {
    const account = this.#account()?.accountId?.()
    if (!account) return Promise.resolve()
    this.#pending = { account, rows, archive, preserve, enrollment: this.#account()?.sessionEnrollment?.() }
    this.#writing ??= this.#drain().catch((error: Error) => {
      this.#area.outcome({ op: "publish inventory", outcome: "failed", failure: { error } })
      throw error
    }).finally(() => { this.#writing = undefined })
    return this.#writing
  }

  async #drain() {
    while (this.#pending) {
      const { account, rows, archive, preserve, enrollment } = this.#pending
      this.#pending = undefined
      const cloud = this.#account()
      if (!cloud?.publishHistory || !cloud.historyHeads || cloud.accountId?.() !== account) continue
      const changed = () => cloud.accountId?.() !== account || cloud.sessionEnrollment?.() !== enrollment
      const device = await cloud.deviceId()
      if (!device || changed()) continue
      if (this.#owner?.account !== account || this.#owner.device !== device || this.#owner.enrollment !== enrollment) {
        this.#owner = { account, device, enrollment }
        this.#revision = undefined
        this.#sent = undefined
        this.#interrupted = undefined
        this.#missing.clear()
        this.#desktop = false
        this.#probedThrough = 0
        this.#probeDue = false
        this.#nextCheck = 0
      }
      const now = this.#now()
      const due = now >= this.#nextCheck
      if (!due && this.#revision === undefined) continue
      if (due) {
        this.#projects.clear()
        this.#nextCheck = now + SWEEP_MS
      }
      let inventory = await this.#prepare(this.#desktop && archive ? archive : rows)
      let retry = this.#interrupted
      const probeDue = this.#probeDue || due
      const save = () => enrollment && archive && this.#desktop && !changed()
        ? this.#index?.replace(enrollment, inventory, this.#missing, archive) : undefined
      if (!retry && inventory === this.#sent && !(probeDue && this.#missing.size) && !(due && archive && !this.#desktop)) {
        await save()
        continue
      }
      if (changed()) continue

      // Check one rotating page on the regular slow sweep. A missing head never causes another upload.
      const probe = []
      if (probeDue && !retry) {
        this.#probeDue = false
        for (const id of this.#missing) {
          const row = inventory.get(id)
          if (row) probe.push({ session: id, harness: row.harness, nativeId: row.nativeId })
          if (probe.length === HISTORY_WRITE_ROWS) break
        }
      }
      const checked = await cloud.historyHeads({ account, device, rows: probe })
      if (!checked) {
        if (due) this.#area.stands({ op: "publish inventory", outcome: "held", reason: "no-history-route" })
        continue
      }
      if (changed()) continue
      // Old gateways accept only project-scoped quiet coordinates. Negotiate on the existing heads read.
      const desktop = !!archive && checked.desktop === true
      if (desktop !== this.#desktop) {
        this.#desktop = desktop
        this.#interrupted = undefined
        retry = undefined
        inventory = await this.#prepare(desktop && archive ? archive : rows)
        if (changed()) continue
      }
      const current = checked.revision === this.#revision
      // While some Sessions' ownership is under review, a replacement could withdraw rows that are still this device's.
      // Add to a finished inventory instead, withdrawing nothing. Every real device has native Sessions with no journal
      // owner, so review stays on: skipping here, as this once did after every restart, published nothing for months.
      // Only an inventory a previous writer left partway (the account says so) is replaced whole, since it can't be
      // added to.
      const additive = preserve && checked.revision > 0 && checked.complete !== false
      this.#revision = checked.revision
      const ready = new Set(checked.held)
      for (const { session } of probe) {
        this.#missing.delete(session)
        this.#missing.add(session)
      }

      // After a lost answer, resume only at the last acknowledged revision. A different revision
      // needs a fresh owner report. The account rejects any page that races another writer.
      const edits = current && !retry ? this.#sent : undefined
      const work: Publication = current && retry?.inventory === inventory ? retry : {
        inventory,
        changed: [...inventory.values()].filter(row => edits?.get(row.session) !== row || ready.has(row.session)),
        withdrawn: additive ? [] : edits && [...edits.keys()].filter(id => !inventory.has(id)),
        missing: edits ? new Set([...this.#missing].filter(id => inventory.has(id))) : new Set(),
        offset: 0,
      }
      this.#interrupted = work
      const removed = work.withdrawn?.length ?? 0
      const count = Math.max(work.withdrawn ? 0 : 1, removed + work.changed.length)
      while (work.offset < count) {
        if (changed()) break
        const end = work.offset + HISTORY_WRITE_ROWS
        const page = work.changed.slice(Math.max(0, work.offset - removed), Math.max(0, end - removed))
        const receipt = await cloud.publishHistory({
          account, device, revision: this.#revision, rows: page,
          first: !!work.withdrawn || work.offset === 0, last: !!work.withdrawn || end >= count,
          withdrawn: work.withdrawn?.slice(work.offset, end),
        })
        if (changed()) break
        this.#revision = receipt.revision
        for (const row of page) {
          if (receipt.held.includes(row.session)) work.missing.delete(row.session)
          else work.missing.add(row.session)
        }
        work.offset = end
      }
      if (work.offset >= count) {
        this.#sent = inventory
        this.#missing = work.missing
        this.#interrupted = undefined
        // Rows still without a reading copy wait for one: the account shows them as gaps until it comes.
        if (count) this.#area.outcome({ op: "publish inventory", outcome: "ok", pending: work.missing.size, fields: {
          mode: work.withdrawn ? "edit" : "replace", rows: inventory.size, sent: work.changed.length, withdrawn: removed,
          held: inventory.size - work.missing.size, missing: work.missing.size, revision: this.#revision, desktop: this.#desktop,
          ...preserve && { review: true },
        } })
        await save()
      }
    }
  }

  /** Whole foreground reports reuse unchanged coordinates. Resolve each folder once on a slow sweep. */
  async #prepare(rows: ArchiveSource[]) {
    const prior = this.#interrupted?.inventory ?? this.#sent
    const inventory: Inventory = new Map()
    const projects = this.#projects
    let changed = false
    for (const { session, thread, conversation, harness, nativeId, generation, activityAt, project, kind, parent } of rows) {
      if (!nativeId || (!project && !kind) || isJournalRecords(harness)) continue
      const old = prior?.get(session)
      if (project && !projects.has(project.folder)) projects.set(project.folder, await this.#project(project.folder))
      const key = project && projects.get(project.folder)
      if (!key && !kind) continue
      const activity = Date.parse(activityAt)
      if (old && old.project === key && old.thread === thread && old.conversation === conversation &&
        old.harness === harness && old.nativeId === nativeId && old.generation === generation && old.activity === activity &&
        old.kind === kind && old.parent?.session === parent?.session && old.parent?.thread === parent?.thread) {
        inventory.set(session, old)
        continue
      }
      const row = ArchiveSessionSchema.safeParse({ session, thread, conversation, harness, nativeId, generation, activity, project: key, ...kind && { kind }, ...parent && { parent } })
      if (row.success) {
        inventory.set(session, row.data)
        changed = true
      }
    }
    return !changed && prior?.size === inventory.size ? prior : inventory
  }
}
