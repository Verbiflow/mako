import { createHash, randomUUID } from "node:crypto"
import { readdir, rename, rm } from "node:fs/promises"
import { join } from "node:path"
import { OUTPUT_MAX_BYTES, OutputWriteSchema, type OutputWrite, type OutputReceipt, type OutputRevision } from "@mako/protocol/run-artifacts"
import type { AutomationOutput, AutomationRun } from "../contracts/automations.js"
import type { ArtifactBlobRequest } from "../contracts/artifact-blobs.js"
import { evidenceStat, snapshot } from "./evidence-file.js"
import { measure } from "./artifact-files.js"
import { sendArtifactFile } from "./artifact-accounts.js"

interface OutputCloud {
  currentDevice?(): { account: string; origin: string } | undefined
  accountHeard?(): boolean
  artifactBlob?(sha256: string, ...args: Parameters<ArtifactBlobRequest>): ReturnType<ArtifactBlobRequest>
  outputKeep?(write: OutputWrite): Promise<OutputReceipt>
  outputHistory?(series: string): Promise<OutputRevision[]>
  outputRead?(series: string, revision: number): Promise<string>
}

const hash = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex")
const failed = (output: AutomationOutput, why: string): AutomationOutput => ({ ...output, state: "error", why })

interface OutputSources {
  folder: string
  cloud(): OutputCloud | undefined
  project(project: string): Promise<string | undefined>
  data(conversation: string): string | undefined
}

const refusal = {
  "account-cap": "The account has no room for this output.",
  conflict: "This run already saved another version. Check its history.",
  expired: "This run is older than the retained history.",
  missing: "The file did not reach the account. Generate it again.",
}

/** The approved names are fixed before launch. A run never asks the general Thread collector to keep anything. */
export class AutomationOutputs {
  readonly #deps: OutputSources

  constructor(deps: OutputSources) {
    this.#deps = deps
  }

  async series(project: string, id: string): Promise<string> {
    const key = await this.#deps.project(project)
    const device = this.#deps.cloud()?.currentDevice?.()
    if (!key || key.startsWith("device:")) throw new Error("Choose a project with a shared identity to keep outputs.")
    if (!device) throw new Error("Sign in to keep outputs for this project.")
    return hash(device.origin, device.account, key, id)
  }

  async history(project: string, id: string): Promise<AutomationOutput[]> {
    const series = await this.series(project, id)
    const rows = await this.#deps.cloud()?.outputHistory?.(series)
    if (!rows) throw new Error("Connect to read output history.")
    return rows.map(row => ({ ...row, state: "kept" }))
  }

  async read(series: string, revision: number): Promise<string> {
    const data = await this.#deps.cloud()?.outputRead?.(series, revision)
    if (!data) throw new Error("Connect to read this output.")
    return data
  }

  #path(output: AutomationOutput): string {
    return join(this.#deps.folder, hash(output.series, output.occurrence, output.name))
  }

  async stage(run: AutomationRun, output: AutomationOutput): Promise<AutomationOutput> {
    const folder = run.thread && this.#deps.data(run.thread.conversation)
    const source = folder ? join(folder, output.file) : undefined
    const info = source ? await evidenceStat(source) : undefined
    if (!source || !info || !info.isFile() || info.nlink !== 1 || !info.size || info.size > OUTPUT_MAX_BYTES || info.mtimeMs < (run.startedAt ?? run.at) - 2000)
      return failed(output, "Write a new regular file of up to 4 MiB in the Thread data folder.")
    const pending = await readdir(this.#deps.folder).catch(() => [])
    if (pending.length >= 64) return failed(output, "Connect to finish saving earlier outputs, then run again.")
    const temp = join(this.#deps.folder, randomUUID())
    try {
      await snapshot(source, info, temp)
      const { sha256, bytes } = await measure(temp)
      await rename(temp, this.#path(output))
      return { ...output, sha256, bytes }
    } catch {
      return failed(output, "The file changed or could not be saved. Generate it again.")
    } finally {
      await rm(temp, { force: true })
    }
  }

  /** A restart or network failure leaves this exact snapshot pending. Never reopen the agent's original file. */
  async deliver(run: AutomationRun, output: AutomationOutput): Promise<AutomationOutput> {
    const cloud = this.#deps.cloud()
    if (!cloud?.accountHeard?.() || !cloud.artifactBlob || !cloud.outputKeep) return output
    const device = cloud.currentDevice?.()
    const check = () => {
      const current = cloud.currentDevice?.()
      if (!device || current?.account !== device.account || current.origin !== device.origin) throw new Error("Account changed")
    }
    if (output.series !== await this.series(run.project, run.automation)) return output
    const { name, file, series, occurrence, at, bytes, sha256 } = output
    const write = OutputWriteSchema.parse({ name, file, series, occurrence, at, bytes, sha256 })
    const path = this.#path(output)
    const request = cloud.artifactBlob
    let reason: string | undefined
    try {
      await sendArtifactFile({ ...write, path, mime: "application/octet-stream" }, async (...args) => {
        // A held hash needs no local read, even after a crash between receiving and saving a receipt.
        if (args[0] === "PUT") {
          const saved = await evidenceStat(path)
          if (!saved?.isFile() || saved.nlink !== 1 || saved.size !== bytes || (await measure(path)).sha256 !== sha256) {
            reason = "The pending copy changed. Check history before generating another."
            throw new Error(reason)
          }
        }
        check()
        const answer = await request(write.sha256, ...args)
        if (answer.status === 413) reason = refusal["account-cap"]
        return answer
      })
    } catch (error) {
      if (reason) return failed(output, reason)
      throw error
    }
    check()
    const receipt = await cloud.outputKeep(write)
    check()
    if (receipt.state === "error") return failed(output, refusal[receipt.why])
    if (receipt.series !== series || receipt.occurrence !== occurrence || receipt.sha256 !== sha256 || receipt.name !== name) return output
    return receipt
  }

  async release(output: AutomationOutput): Promise<void> {
    await rm(this.#path(output), { force: true })
  }
}
