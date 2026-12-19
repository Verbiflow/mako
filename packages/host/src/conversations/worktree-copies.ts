import { closeSync, existsSync, mkdirSync, openSync, statfsSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { z } from "zod"
import type { Git } from "@mako/git"
import { WorkspaceLog, workspaceFailure, WorkspaceRefusal } from "../base/workspace-log.js"
import { PEER_COPY_REFUSED } from "../contracts/host-connection.js"
import type { ListedProjectSource } from "../contracts/live-conversations.js"
import type { ProjectLinks } from "./project-links.js"
import type { PeerWorkspaceRead } from "../contracts/synced-project.js"
import { recentWorktree } from "../contracts/sync-window.js"
import { baseFile, binding, eligible, type LocalProject, missingBases, reuseCommitted, sha, snapshotBytes, snapshotChannel, snapshotCounts, snapshotHashes, snapshotManifest, type SnapshotReply, snapshotWindow } from "./worktree-snapshot.js"

export interface WorktreeTarget {
  source: ListedProjectSource
  local: string
  folder: string
  cwd: string
  activity: number
  branch: string
  grant: string
  expires: number
}

export type WorktreeProjects = Pick<ProjectLinks, "signal" | "enabled" | "worktreeProject" | "watchWorktrees">

interface Options {
  folder: string
  allowed(target: WorktreeTarget): boolean
  fetch(request: PeerWorkspaceRead): Promise<SnapshotReply>
  changed?(): void
  holds?(bytes: Buffer): boolean
  now?(): number
}

function requestFor(target: WorktreeTarget, have: string[] = [], phase = "full"): PeerWorkspaceRead {
  const { source, folder, cwd, grant, branch, activity } = target
  return { source, folder, cwd, channel: snapshotChannel, args: [grant, branch, activity, have, phase] }
}

type SavedFile = SnapshotReply["manifest"]["members"][number]["files"][number]

function changes({ head, index, work }: SavedFile) {
  const staged = head?.hash !== index?.hash || head?.mode !== index?.mode
  const unstaged = !!index && (index.hash !== work?.hash || index.mode !== work?.mode)
  return { staged, unstaged, untracked: !index && !!work, deleted: !work }
}

// Negotiating an older base can add committed paths, never a different live edit.
function revision({ manifest }: SnapshotReply) {
  return sha(JSON.stringify(manifest.members.map(({ slot, head, origin, files }) => [
    slot, head, origin, files.filter(file => {
      const { staged, unstaged, untracked } = changes(file)
      return staged || unstaged || untracked
    }),
  ])))
}

function identity(target: WorktreeTarget) {
  return binding(target.local, requestFor({ ...target, activity: 0 }))
}

const saved = z.lazy(() => z.object({ manifest: z.string(), digest: z.string() }))
const retention = z.lazy(() => z.object({ id: z.string(), expires: z.number().int() }))
const unavailable = "The saved worktree is unavailable."
const copies = 16
const maximum = copies * snapshotBytes

/** This database never contains a checkout. Only a verified manifest can make content reachable. */
export class WorktreeCopies {
  readonly #log = new WorkspaceLog()
  readonly #options: Options
  readonly #now: () => number
  readonly #pins = new Map<string, number>()
  readonly #wanted = new Map<string, WorktreeTarget>()
  // "held": the owner refused this placement for good. A new placement is a new id, and each hour asks once more.
  readonly #attempted = new Map<string, number | "deferred" | "held">()
  // At most one observation per admitted placement. A desk that opened during
  // receipt verification gets a fresh read when it completes, without polling.
  readonly #observed = new Map<string, "waiting" | "shown">()
  #projects?: { git: Git; links: WorktreeProjects; stop(): void }
  readonly #authorizations = new Map<string, { signal: AbortSignal; project?: LocalProject }>()
  #online: (device: string) => boolean = () => false
  #db?: DatabaseSync
  #running?: Promise<void>
  #hour = 0
  #spent = 0
  #closed = false

  constructor(options: Options) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  register(git: Git, links: WorktreeProjects) {
    this.#projects?.stop()
    const stop = links.watchWorktrees(matches => {
      for (const [id, target] of this.#wanted) if (matches(target)) {
        this.#authorizations.delete(id)
        this.#attempted.delete(id)
        this.#wanted.set(id, { ...target })
        this.#notify(id)
      }
      void this.#schedule()?.catch(() => undefined)
    })
    this.#projects = { git, links, stop }
    this.invalidate()
  }

  #notify(id: string) {
    if (this.#observed.delete(id)) this.#options.changed?.()
  }

  invalidate() {
    for (const id of this.#observed.keys()) this.#notify(id)
    this.#wanted.clear()
    this.#authorizations.clear()
    this.#attempted.clear()
  }

  async #authorize(id: string, target: WorktreeTarget) {
    if (!this.#projects) return
    this.#authorizations.delete(id)
    const registered = this.#projects
    const { links, git } = registered
    const { source, local, folder } = target
    const signal = links.signal()
    const current = () => !signal.aborted && registered === this.#projects &&
      this.#wanted.get(id) === target && this.#valid(target)
    const project = await links.worktreeProject(git, local)({ source, folder }, current, signal)
    if (!current()) throw new WorkspaceRefusal(unavailable, "stale-placement")
    const linked = project && { git, root: project.folder, repositories: project.repositories, signal }
    const savedCopy = this.#saved(target, id)
    if (savedCopy?.manifest.members.some(member => member.base)) {
      if (!linked || await missingBases(linked, savedCopy.manifest) || !current()) throw new Error(unavailable)
    }
    this.#authorizations.set(id, { signal, project: linked })
    if (savedCopy && this.#observed.get(id) === "waiting") this.#notify(id)
    return linked
  }

  #database(create: boolean) {
    if (this.#closed || this.#db) return this.#db
    const path = join(this.#options.folder, "worktree-copies.sqlite")
    if (!existsSync(path)) {
      if (!create) return
      mkdirSync(this.#options.folder, { recursive: true, mode: 0o700 })
      closeSync(openSync(path, "wx", 0o600))
    }
    const db = new DatabaseSync(path)
    try {
      db.exec("PRAGMA secure_delete=ON; PRAGMA auto_vacuum=FULL; PRAGMA max_page_count=8192; PRAGMA foreign_keys=ON")
      db.exec("CREATE TABLE IF NOT EXISTS snapshots(id TEXT PRIMARY KEY, activity INTEGER, expires INTEGER, digest TEXT, manifest TEXT);" +
        "CREATE TABLE IF NOT EXISTS content(hash TEXT PRIMARY KEY, bytes BLOB);" +
        "CREATE TABLE IF NOT EXISTS parts(id TEXT REFERENCES snapshots ON DELETE CASCADE, hash TEXT REFERENCES content, PRIMARY KEY(id,hash))")
      this.#db = db
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }

  #valid(target: WorktreeTarget) {
    const now = this.#now()
    return !this.#closed && recentWorktree(target.activity, now) &&
      target.expires > now && this.#options.allowed(target)
  }

  #current(id: string, target: WorktreeTarget) {
    return this.#wanted.get(id) === target && this.#valid(target) &&
      (!this.#projects || this.#authorizations.get(id)?.signal.aborted === false)
  }

  /** Replace the queue on a listing change. A connection loss cannot authorize deleting unlisted rows. */
  listed(rows: readonly WorktreeTarget[], complete: boolean, online: (device: string) => boolean) {
    if (this.#closed) return
    const next = new Map<string, WorktreeTarget>()
    let ineligible = 0
    for (const target of rows) {
      if (!this.#valid(target)) {
        ineligible++
        continue
      }
      const id = identity(target)
      const old = next.get(id)
      if (!old || target.activity > old.activity) next.set(id, target)
    }
    const db = this.#database(false)
    if (db) {
      const now = this.#now()
      for (const row of db.prepare("SELECT id,expires FROM snapshots").all()) {
        const { id, expires } = retention.parse(row)
        if (expires <= now || complete && !next.has(id)) this.#forget(db, id)
      }
    }
    const duplicates = rows.length - ineligible - next.size
    const overLimit = Math.max(0, next.size - copies)
    if (ineligible || duplicates || overLimit || !complete) this.#log.note("worktree-copy", "queue", "skipped",
      overLimit ? "budget" : !complete ? "incomplete" : ineligible ? "unverified" : "unchanged",
      { ineligible, duplicates, overLimit, complete })
    const prior = new Map(this.#wanted)
    this.#online = online
    this.#wanted.clear()
    for (const id of this.#attempted.keys()) if (!next.has(id)) this.#attempted.delete(id)
    for (const [id, target] of [...next].sort((a, b) => b[1].activity - a[1].activity || a[0].localeCompare(b[0])).slice(0, copies)) {
      const old = prior.get(id)
      this.#wanted.set(id, old?.activity === target.activity && old.expires === target.expires ? old : target)
      if (this.#authorizations.get(id)?.signal.aborted) this.#attempted.delete(id)
    }
    for (const id of this.#observed.keys()) if (prior.get(id) !== this.#wanted.get(id)) this.#notify(id)
    for (const id of this.#authorizations.keys()) if (!this.#wanted.has(id)) this.#authorizations.delete(id)
    return this.#schedule()
  }

  #schedule() {
    if (!this.#running && this.#wanted.size && !this.#closed) {
      this.#running = Promise.resolve().then(() => this.#drain()).finally(() => { this.#running = undefined })
    }
    return this.#running
  }

  // Going online is a new opportunity even if the owner's revision did not change.
  #stamp(target: WorktreeTarget) {
    return this.#online(target.source.device) ? target.activity : -target.activity
  }

  async #drain() {
    while (!this.#closed) {
      const now = this.#now()
      if (now >= this.#hour + 3_600_000) {
        this.#hour = now
        this.#spent = 0
        // Only unattempted or held work becomes due again. A lost reply is still an attempt.
        for (const [id, stamp] of this.#attempted) if (stamp === "deferred" || stamp === "held") this.#attempted.delete(id)
      }
      const item = [...this.#wanted].find(([id, target]) => {
        const stamp = this.#attempted.get(id)
        return stamp !== "deferred" && stamp !== "held" && stamp !== this.#stamp(target) && !this.#pins.has(id)
      })
      if (!item) return
      const [id, target] = item
      this.#attempted.set(id, this.#stamp(target))
      const started = performance.now()
      // An offline or over-budget job can only reopen an existing exact record.
      const online = this.#online(target.source.device)
      if ((!online || this.#spent >= copies) &&
          !this.#database(false)?.prepare("SELECT 1 FROM snapshots WHERE id=? AND activity=?").get(id, target.activity)) {
        if (this.#spent >= copies) this.#attempted.set(id, "deferred")
        this.#log.note("worktree-copy", "queue", "deferred", online ? "budget" : "owner-offline")
        continue
      }
      let linked
      try { linked = await this.#authorize(id, target) }
      catch (error) {
        this.#log.note("worktree-copy", "permission", "refused", workspaceFailure({ error }, "unverified"), { started })
        continue
      }
      if (!this.#current(id, target)) {
        this.#log.note("worktree-copy", "queue", "skipped", "stale-placement")
        continue
      }
      if (!this.#online(target.source.device) || this.#spent >= copies) {
        this.#log.note("worktree-copy", "queue", "skipped", this.#spent >= copies ? "budget" : "owner-offline")
        continue
      }
      const db = this.#database(true)!
      const previous = db.prepare("SELECT activity FROM snapshots WHERE id=?").get(id)
      if (previous && Number(previous.activity) >= target.activity) {
        this.#log.note("worktree-copy", "queue", "skipped", "unchanged")
        continue
      }
      const disk = statfsSync(this.#options.folder)
      if (disk.bavail * disk.bsize < 128 * snapshotBytes) {
        this.#log.note("worktree-copy", "queue", "deferred", "disk")
        return
      }
      const have = new Set(db.prepare("SELECT hash FROM parts WHERE id=?").all(id).flatMap(row => {
        const hash = String(row.hash)
        return this.#bytes(db, hash) ? [hash] : []
      }))
      this.#spent++
      let stage: "inventory" | "reuse" | "fetch" | "verification" | "install" = "fetch"
      let attempt = 0
      const current = () => {
        if (!this.#current(id, target)) throw new WorkspaceRefusal(unavailable, "stale-placement")
        if (!this.#online(target.source.device)) throw new WorkspaceRefusal(unavailable, "owner-offline")
      }
      try {
        let phase = "full"
        let fresh = new Map<string, Buffer>()
        if (linked) {
          let mode = "git:0"
          let captured: string | undefined
          for (;;) {
            stage = "inventory"
            attempt++
            const inventory = requestFor(target, [], mode)
            const reply = await this.#options.fetch(inventory)
            if (!this.#current(id, target)) throw new WorkspaceRefusal(unavailable, "stale-placement")
            if (reply.blobs.length || reply.manifest.binding !== binding(target.local, inventory) ||
                sha(JSON.stringify(reply.manifest)) !== reply.digest ||
                reply.manifest.members.some(member => !!member.base !== mode.startsWith("git:"))) throw new Error(unavailable)
            const requested = snapshotHashes(reply.manifest)
            const observed = revision(reply)
            if (captured && observed !== captured) throw new WorkspaceRefusal(unavailable, "changed")
            captured = observed
            const missing = await missingBases(linked, reply.manifest)
            current()
            if (missing) {
              this.#log.note("worktree-copy", stage, "deferred", "missing", { started, attempt })
              mode = mode === "git:0" ? "git:" + missing.toString(16) : "inventory"
              continue
            }
            for (const hash of have) if (!requested.has(hash)) have.delete(hash)
            phase = mode === "inventory" ? reply.digest : mode + ":" + reply.digest
            this.#log.note("worktree-copy", stage, "ok", undefined, { started, attempt, ...snapshotCounts(reply.manifest) })
            stage = "reuse"
            fresh = await reuseCommitted(linked, reply.manifest, have)
            break
          }
          current()
        }
        stage = "fetch"
        attempt++
        const request = requestFor(target, [...have, ...fresh.keys()], phase)
        const { manifest, digest, blobs } = await this.#options.fetch(request)
        stage = "verification"
        if (!this.#current(id, target)) throw new WorkspaceRefusal(unavailable, "stale-placement")
        if (this.#pins.has(id)) throw new WorkspaceRefusal(unavailable, "pinned")
        if (!this.#online(target.source.device)) throw new WorkspaceRefusal(unavailable, "owner-offline")
        const json = JSON.stringify(manifest)
        if (manifest.binding !== binding(target.local, request) || sha(json) !== digest || Buffer.byteLength(json) > snapshotBytes) throw new Error(unavailable)
        const hashes = snapshotHashes(manifest)
        if (linked ? phase.slice(-64) !== digest : manifest.members.some(member => member.base)) throw new WorkspaceRefusal(unavailable, "changed")
        let size = [...fresh.values()].reduce((sum, bytes) => sum + bytes.length, 0)
        for (const { hash, content } of blobs) {
          const bytes = Buffer.from(content, "base64")
          size += bytes.length
          if (size > snapshotBytes || !hashes.has(hash) || fresh.has(hash) || bytes.toString("base64") !== content ||
              sha(bytes) !== hash || !eligible(bytes)) throw new Error(unavailable)
          fresh.set(hash, bytes)
        }
        for (const hash of hashes) if (!fresh.has(hash)) {
          const bytes = this.#bytes(db, hash)
          if (!bytes || !have.has(hash)) throw new WorkspaceRefusal(unavailable, "incomplete")
          size += bytes.length
        }
        if (linked && manifest.members.some(member => member.base)) {
          const verified = await this.#authorize(id, target)
          if (!verified || verified.root !== linked.root || await missingBases(verified, manifest)) throw new WorkspaceRefusal(unavailable, "unverified")
        }
        if (size > snapshotBytes) throw new WorkspaceRefusal(unavailable, "budget")
        if (this.#pins.has(id)) throw new WorkspaceRefusal(unavailable, "pinned")
        if (!this.#current(id, target)) throw new WorkspaceRefusal(unavailable, "stale-placement")
        stage = "install"
        this.#publish(db, id, target, digest, json, hashes, fresh)
        const counts = snapshotCounts(manifest)
        this.#log.note("worktree-copy", stage, "ok", counts.withheld ? "withheld" : undefined,
          { started, attempt, ...counts, blobs: blobs.length, reused: hashes.size - blobs.length })
      } catch (error) {
        // New activity can't change this refusal, so the queue stops asking until the placement changes.
        if (error instanceof Error && error.message.endsWith(PEER_COPY_REFUSED)) this.#attempted.set(id, "held")
        // A refused, incomplete or stale reply cannot replace the previous snapshot.
        this.#log.note("worktree-copy", stage, "failed", workspaceFailure({ error },
          stage === "verification" || stage === "inventory" ? "unverified" : "unavailable"), { started, attempt })
      }
    }
  }

  #publish(db: DatabaseSync, id: string, target: WorktreeTarget, digest: string, json: string, hashes: Set<string>, fresh: Map<string, Buffer>) {
    db.exec("BEGIN IMMEDIATE")
    try {
      const previous = db.prepare("SELECT activity FROM snapshots WHERE id=?").get(id)
      if (previous && Number(previous.activity) >= target.activity) throw new Error(unavailable)
      db.prepare("DELETE FROM snapshots WHERE id=?").run(id)
      db.prepare("INSERT INTO snapshots VALUES(?,?,?,?,?)").run(id, target.activity, Math.min(target.expires, target.activity + snapshotWindow + 1), digest, json)
      for (const [hash, bytes] of fresh) db.prepare("INSERT OR IGNORE INTO content VALUES(?,?)").run(hash, bytes)
      for (const hash of hashes) {
        if (!this.#bytes(db, hash)) throw new Error(unavailable)
        db.prepare("INSERT INTO parts VALUES(?,?)").run(id, hash)
      }
      this.#trim(db, id)
      db.exec("COMMIT")
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }

  #trim(db: DatabaseSync, id: string) {
    const older = db.prepare("SELECT id FROM snapshots ORDER BY activity,id").all()
    let count = older.length
    for (const row of older) {
      db.exec("DELETE FROM content WHERE hash NOT IN (SELECT hash FROM parts)")
      if (count <= copies && Number(db.prepare("SELECT sum(length(bytes)) AS size FROM content").get()?.size) <= maximum) return
      const key = String(row.id)
      if (key === id) break
      if (this.#pins.has(key)) continue
      db.prepare("DELETE FROM snapshots WHERE id=?").run(key)
      count--
    }
    throw new Error(unavailable)
  }

  #forget(db: DatabaseSync, id: string) {
    db.prepare("DELETE FROM snapshots WHERE id=?").run(id)
    db.exec("DELETE FROM content WHERE hash NOT IN (SELECT hash FROM parts)")
  }

  #bytes(db: DatabaseSync, hash: string) {
    const bytes = db.prepare("SELECT bytes FROM content WHERE hash=?").get(hash)?.bytes
    if (bytes instanceof Uint8Array) {
      const data = Buffer.from(bytes)
      if (sha(data) === hash && eligible(data)) return data
    }
    return undefined
  }

  #saved(target: WorktreeTarget, id: string) {
    const db = this.#database(false)
    const row = saved.safeParse(db?.prepare("SELECT manifest,digest FROM snapshots WHERE id=? AND activity=?").get(id, target.activity)).data
    if (!db || !row || sha(row.manifest) !== row.digest) return
    const manifest = snapshotManifest.parse(JSON.parse(row.manifest))
    if (manifest.binding !== binding(target.local, requestFor(target))) return
    for (const hash of snapshotHashes(manifest)) if (!this.#bytes(db, hash)) return
    return { manifest, db, row }
  }

  /** No peer access here. Recheck authorization and integrity before every read, even on a pinned version. */
  open(target: WorktreeTarget, observe = false) {
    const id = identity(target)
    const lease = this.#wanted.get(id)
    if (!lease || lease.activity !== target.activity) return this.#log.note("worktree-copy", "open", "skipped", "stale-placement")
    const authorized = this.#current(id, lease)
    if (observe) this.#observed.set(id, authorized ? "shown" : "waiting")
    if (!authorized) return this.#log.note("worktree-copy", "open", "skipped", "unverified")
    const savedCopy = this.#saved(target, id)
    if (!savedCopy) return this.#log.note("worktree-copy", "open", "skipped", "missing")
    const { manifest, db, row } = savedCopy
    const linked = this.#authorizations.get(id)?.project
    if (!linked && manifest.members.some(member => member.base)) return this.#log.note("worktree-copy", "open", "skipped", "unverified")
    this.#log.note("worktree-copy", "reuse", "ok", undefined, snapshotCounts(manifest))
    this.#pins.set(id, (this.#pins.get(id) ?? 0) + 1)
    let closed = false
    const check = () => {
      if (closed || !this.#current(id, lease) || db.prepare("SELECT digest FROM snapshots WHERE id=?").get(id)?.digest !== row.digest) throw new Error(unavailable)
    }
    const screen = (path: string, value: { bytes: Buffer; mode: string }) => {
      if (this.#options.holds?.(Buffer.from(path)) || this.#options.holds?.(value.bytes)) throw new Error(unavailable)
      return value
    }
    const read = (slot: string, path: string, layer: "head" | "index" | "work") => {
      check()
      const file = manifest.members.find(member => member.slot === slot)?.files.find(file => file.path === path)
      if (!file) throw new Error(unavailable)
      const version = file[layer]
      if (!version) return null
      const bytes = this.#bytes(db, version.hash)
      if (!bytes) throw new Error(unavailable)
      return screen(path, { bytes, mode: version.mode })
    }
    return {
      revision: row.digest,
      catalog: () => {
        check()
        return manifest.members.map(({ head, base, slot, withheld, files }) => {
          if (this.#options.holds?.(Buffer.from(slot))) throw new Error(unavailable)
          return { head, base, slot, withheld, files: files.map(file => {
            if (this.#options.holds?.(Buffer.from(file.path))) throw new Error(unavailable)
            return { path: file.path, ...changes(file) }
          }) }
        })
      },
      members: manifest.members.map(({ head, base, slot, withheld, files }) => ({ head, base, slot, withheld, paths: files.map(file => file.path) })),
      read,
      readFile: async (slot: string, path: string, layer: "head" | "index" | "work") => {
        check()
        const repo = manifest.members.find(member => member.slot === slot)
        if (!linked || !repo?.base || repo.files.some(file => file.path === path)) return read(slot, path, layer)
        const value = await baseFile(linked, manifest, slot, path)
        check()
        return screen(path, value)
      },
      close: () => {
        if (closed) return
        closed = true
        const count = (this.#pins.get(id) ?? 1) - 1
        if (count) this.#pins.set(id, count)
        else {
          this.#pins.delete(id)
          if (this.#wanted.get(id) !== lease) void this.#schedule()?.catch(() => undefined)
        }
      },
    }
  }

  close() {
    this.#closed = true
    this.#projects?.stop()
    this.#db?.close()
    this.#db = undefined
  }
}
