import { createHash } from "node:crypto"
import { watch } from "node:fs"
import { access, lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import type { Git } from "@mako/git"
import { IntegrationCommitSchema, IntegrationKeySchema } from "@mako/protocol/project-coordination"
import { z } from "zod"
import { untilStopped } from "../base/host-stopping.js"
import { acquireHostLock } from "../base/host-lock.js"
import { hostWarn } from "../base/host-log.js"
import { ensurePrivateDirectory } from "../base/private-directory.js"
import { ThreadIdSchema } from "../contracts/thread-identity.js"
import { IntegrationQueue, type IntegrationWorker } from "./integration-queue.js"

// A fresh, local integration branch is the only destination. No checkout, remote, command or
// alternate publication method can be supplied by a submission.
const GrantSchema = z.lazy(() => z.strictObject({
  projectId: IntegrationKeySchema,
  scope: z.union([z.strictObject({ owner: IntegrationKeySchema }), z.strictObject({ localOnly: z.literal(true) })]),
  threadId: ThreadIdSchema,
  destination: IntegrationKeySchema,
  publication: z.literal("local-integration-only"),
  test: z.literal("git-diff-check"),
  base: IntegrationCommitSchema,
  pin: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  policy: IntegrationKeySchema.optional(),
}))
export interface ProjectResults {
  policy: string
  read(request: { projectId: string; owner?: string; candidate: string; policy: string; signal: AbortSignal }): Promise<{
    candidate: string; policy: string; expiresAt: number; passed: boolean
  } | undefined>
}

type Enrollment = z.infer<typeof GrantSchema>

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex")
}

function key(grant: Enrollment) {
  return digest(JSON.stringify([grant.projectId, grant.scope]))
}

async function load(root: string) {
  return GrantSchema.parse(JSON.parse(await readFile(join(root, "grant.json"), "utf8")))
}

function journal(git: Git, root: string, grant: Enrollment) {
  return new IntegrationQueue(git, root, "integration", {
    mode: "direct", batch: 1, review: false, revision: digest(JSON.stringify(grant)),
  })
}

async function initializeBare(git: Git, root: string, branch: string, head: string) {
  const format = head.length === 64 ? "sha256" : "sha1"
  await git.output(root, ["init", "--bare", "--template=", "--object-format=" + format, "-b", branch])
}

async function importCommit(git: Git, root: string, source: string, head: string, ref: string) {
  // Never run upload-pack in the checkout. Give a throwaway bare repository only its objects.
  const repository = resolve(source, ".git")
  const objects = join(repository, "objects")
  if (/[\r\n]/.test(objects) || !(await lstat(repository)).isDirectory() || !(await lstat(objects)).isDirectory() ||
      (await readdir(join(objects, "info"))).includes("alternates")) throw new Error("Open a standalone Git project.")
  const view = await mkdtemp(join(root, "import-"))
  try {
    await initializeBare(git, view, "input", head)
    await writeFile(join(view, "objects", "info", "alternates"), objects + "\n")
    await git.output(view, ["update-ref", "refs/heads/input", head])
    await git.output(root, ["-c", "protocol.allow=never", "-c", "protocol.file.allow=always", "fetch",
      "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "--", view, head + ":" + ref])
  } finally {
    await rm(view, { recursive: true, force: true })
  }
  if (await git.output(root, ["cat-file", "-t", head]) !== "commit") throw new Error("Submit an exact commit.")
}

/** Owner entry point. Never initialize a journal over a pre-existing repository. */
export async function provisionProjectQueue(git: Git, dataRoot: string, source: string, input: string, validate?: () => void) {
  const grant = GrantSchema.parse(JSON.parse(input))
  if (grant.pin && !validate) throw new Error("Enable staging on this desktop.")
  const directory = join(dataRoot, "project-queues")
  await ensurePrivateDirectory(directory, "project queues")
  const root = join(directory, key(grant))
  await mkdir(root, { mode: 0o700 })
  try {
    await initializeBare(git, root, "integration", grant.base)
    await git.output(root, ["config", "user.name", "Mako integration"])
    await git.output(root, ["config", "user.email", "integration@example.com"])
    await importCommit(git, root, source, grant.base, "refs/heads/integration")
    await journal(git, root, grant).initialize()
    await mkdir(join(root, "requests"))
    validate?.()
    await writeFile(join(root, "grant.json"), JSON.stringify(grant), { flag: "wx", mode: 0o600 })
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
  return root
}

/** The owner imports the object first. An empty file named for the pinned commit is the durable request. */
export async function submitProjectChange(git: Git, root: string, source: string, commit: string, validate?: () => void) {
  const head = IntegrationCommitSchema.parse(commit)
  const grant = await load(root)
  if (head.length !== grant.base.length || head === grant.base) throw new Error("Submit a new commit from the same project.")
  if (grant.pin && (!validate || (await readdir(root)).includes("disabled"))) throw new Error("Submit from the enrolled desktop.")
  await journal(git, root, grant).read()
  await importCommit(git, root, source, head, "refs/mako/input/" + head)
  await git.output(root, ["merge-base", "--is-ancestor", grant.base, head])
  validate?.()
  await writeFile(join(root, "requests", head), "", { mode: 0o600 })
}

export async function projectAuthorities(git: Git, dataRoot: string) {
  const directory = join(dataRoot, "project-queues")
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  if (!entries.length) return []
  await ensurePrivateDirectory(directory, "project queues")
  const authorities = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue
    const root = join(directory, entry.name)
    try {
      await ensurePrivateDirectory(root, "project queue")
      const grant = await load(root)
      if (entry.name !== key(grant)) throw new Error("This grant belongs to another project.")
      const disabled = (await readdir(root)).includes("disabled")
      authorities.push({ root, grant, disabled, queue: journal(git, root, grant) })
    } catch {
      hostWarn("integration", "Skipped an incomplete or revoked project queue.")
    }
  }
  return authorities
}

export type Authority = Awaited<ReturnType<typeof projectAuthorities>>[number]

export async function startProjectWorker(git: Git, authority: Authority, hostSignal: AbortSignal, checkMembership: () => Promise<void>,
  run: (worker: IntegrationWorker, action: "reconcile" | "run") => Promise<{ outcome: string; recorded: boolean }>, results?: ProjectResults) {
  const closing = new AbortController()
  const signal = AbortSignal.any([hostSignal, closing.signal])
  const { grant, root, queue } = authority
  const requests = join(root, "requests")
  const check = async () => {
    signal.throwIfAborted()
    if (authority.disabled || JSON.stringify(await load(root)) !== JSON.stringify(grant) ||
        await git.output(root, ["rev-parse", "--is-bare-repository"]) !== "true" ||
        await git.output(root, ["remote"]) !== "") throw new Error("Reconnect the local authority.")
    signal.throwIfAborted()
  }
  const worker: IntegrationWorker = {
    async authorize(change, _base, candidate) {
      await check()
      const pinned = await git.output(root, ["rev-parse", "--verify", "refs/mako/input/" + change.head])
      await access(join(requests, change.head))
      if (candidate && grant.pin && results?.policy !== grant.policy) return { allowed: false, approved: false }
      if (candidate && grant.policy) {
        const { projectId, policy, scope } = grant
        signal.throwIfAborted()
        const result = results?.policy === policy && await untilStopped(results.read({
          projectId, policy, candidate, signal, ...("owner" in scope && { owner: scope.owner }),
        }), signal)
        if (!result || result.candidate !== candidate || result.policy !== policy || result.passed !== true ||
            !Number.isSafeInteger(result.expiresAt) || result.expiresAt <= Date.now()) return { allowed: false, approved: false }
      }
      return { allowed: pinned === change.head, approved: false }
    },
    async test(candidate) {
      const result = await git.run({ cwd: root, args: ["diff", "--no-ext-diff", "--no-textconv", "--check", candidate + "^1", candidate], codes: [0, 2] })
      return result.code === 0 ? "pass" : "fail"
    },
  }
  const drain = async () => {
    await check()
    await checkMembership()
    const { turn, changes } = await queue.read()
    if (turn?.phase === "testing" && !await queue.recover(turn.owner)) return
    if (changes.length && !(await run(worker, "reconcile")).recorded) return
    let queued = changes.some(row => row.status === "queued")
    // Dispatch survives any shutdown. Only a receipt can release later submissions.
    if (turn?.phase === "dispatch") {
      const receipt = await run(worker, "run")
      if (!receipt.recorded || receipt.outcome !== "landed") return
    }
    const known = new Set(changes.map(row => row.head))
    for (const head of await readdir(requests)) {
      if (known.has(head) || !IntegrationCommitSchema.safeParse(head).success) continue
      await check()
      await checkMembership()
      await queue.submit({ id: "Change " + (known.size + 1), head, dependencies: [], core: true })
      known.add(head)
      queued = true
    }
    if (!queued) return
    while (!signal.aborted) {
      const result = await run(worker, "run")
      if (!result.recorded || !["landed", "failed", "blocked"].includes(result.outcome)) break
    }
  }
  // Only a new lock holder can reclaim interrupted testing. Events during a pass coalesce into one more pass.
  const lock = await acquireHostLock(root, { purpose: "integration" })
  if (lock.kind !== "held") throw new Error("The queue already has a worker.")
  let active: Promise<void> | undefined
  let pending = false
  let paused = false
  const wake = () => {
    if (signal.aborted) return
    pending = true
    active ??= (async () => {
      try {
        while (pending && !signal.aborted) {
          pending = false
          try { paused = false; await drain() }
          catch { paused = true; if (!signal.aborted) hostWarn("integration", "Project queue paused until the next request or restart.") }
        }
      } finally { active = undefined }
    })()
  }
  try {
    const watcher = watch(requests, { persistent: false, signal }, wake)
    watcher.on("error", () => hostWarn("integration", "Restart to resume watching project submissions."))
    wake()
    return { wake, paused: () => paused, async stop() {
      closing.abort()
      pending = false
      watcher.close()
      await active
      await lock.release()
    } }
  } catch (error) {
    await lock.release()
    throw error
  }
}
