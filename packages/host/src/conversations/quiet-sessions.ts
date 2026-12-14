import { createHash } from "node:crypto"
import { dirname, relative, sep } from "node:path"
import { projectKey } from "@mako/protocol/account-rules"
import { HISTORY_WRITE_ROWS, QuietSessionSchema, type QuietSession } from "@mako/protocol/session-history"
import type { ReportedSession } from "@mako/protocol/thread-listing"
import { locateCheckout } from "../base/checkout-location.js"
import type { CloudAccount } from "../usage/index.js"
import type { CheckoutRepositories } from "./listed-repositories.js"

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

type Owner = Pick<CloudAccount, "accountId" | "deviceId" | "historyRevision" | "publishHistory">

/** A complete owner report, outside the recent feed. Coalesce sweeps while a write is in flight. */
export class QuietSessions {
  readonly #account: () => Owner | undefined
  readonly #project: (folder: string) => Promise<string | undefined>
  #sent?: string
  #pending?: { account: string; rows: ReportedSession[] }
  #writing?: Promise<void>

  constructor(account: () => Owner | undefined, project: (folder: string) => Promise<string | undefined>) {
    this.#account = account
    this.#project = project
  }

  update(rows: ReportedSession[]): Promise<void> {
    const account = this.#account()?.accountId?.()
    if (!account) return Promise.resolve()
    this.#pending = { account, rows }
    this.#writing ??= this.#drain().finally(() => { this.#writing = undefined })
    return this.#writing
  }

  async #drain() {
    while (this.#pending) {
      const { account, rows } = this.#pending
      this.#pending = undefined
      const cloud = this.#account()
      if (!cloud?.publishHistory || !cloud.historyRevision || cloud.accountId?.() !== account) continue
      const device = await cloud.deviceId()
      if (!device) continue
      const quiet: QuietSession[] = []
      const projects = new Map<string, string | undefined>()
      for (const { session, thread, conversation, harness, nativeId, generation, activityAt, project } of rows) {
        if (!nativeId || !project) continue
        if (!projects.has(project.folder)) projects.set(project.folder, await this.#project(project.folder))
        const row = QuietSessionSchema.safeParse({ session, thread, conversation, harness, nativeId, generation, activity: Date.parse(activityAt), project: projects.get(project.folder) })
        if (row.success) quiet.push(row.data)
      }
      const hash = createHash("sha256").update(account).update(device)
      for (const row of quiet) hash.update(JSON.stringify(row))
      const digest = hash.digest("hex")
      if (digest === this.#sent || this.#pending || cloud.accountId?.() !== account) continue
      // Read the revision first, including after an uncertain write. Never repeat a write blindly.
      let revision = await cloud.historyRevision()
      if (revision === undefined) continue
      this.#sent = undefined
      for (let i = 0; i < Math.max(1, quiet.length); i += HISTORY_WRITE_ROWS) {
        if (cloud.accountId?.() !== account || this.#pending) break
        const last = i + HISTORY_WRITE_ROWS >= quiet.length
        revision = await cloud.publishHistory({ account, device, revision, first: i === 0, last, rows: quiet.slice(i, i + HISTORY_WRITE_ROWS) })
        if (last) this.#sent = digest
      }
    }
  }
}
