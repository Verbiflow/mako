import { lstat, stat } from "node:fs/promises"
import { isAbsolute, join, sep } from "node:path"
import type { Git, PreviewReader } from "@mako/git"
import { callDigest, CarriedAuthSchema, type CarriedAuth } from "@mako/protocol/device-trust"
import { PEER_COPY_REFUSED, PEER_FILES_DENIED, PEER_WORKSPACE_CHANGED as workspaceChanged } from "../contracts/host-connection.js"
import { MISSING_FILE, withheldFile } from "../contracts/git-workspace-search.js"
import { hostClient } from "../base/host-client.js"
import { workspaceLog, workspaceFailure, WorkspaceRefusal, type WorkspaceReason } from "../base/workspace-log.js"
import { onWindows } from "../base/platform.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import type { JsonValue } from "../contracts/json.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import type { PeerWorkspaceRead } from "../contracts/synced-project.js"
import { checkoutOf, pathInside, checkoutKey } from "../contracts/worktree-paths.js"
import { WorkspaceGit } from "../git/index.js"
import { SharedMovePlaceError, type ThreadStore } from "../threads/index.js"
import { confinedRoots, MissingWorkspaceFile, openConfined, secretPath, verifyReturningWorktree, type ConversationFiles } from "../workspaces/index.js"
import type { PeerArtifacts } from "./peer-artifacts.js"
import type { PeerHistoryAccess } from "./peer-history-access.js"
import { withPublishedProject } from "./synced-project.js"
import { captureSnapshot, snapshotArgs, snapshotChannel, snapshotCounts, type SnapshotCheck, type SnapshotPermit } from "./worktree-snapshot.js"

export { workspaceChanged }
/** How long a peer's status waits for its files' line counts: the desk's 120 ms, then a push, is too short for it. */
const PEER_COUNT_WAIT_MS = 2_000
const capturing = new WeakSet<Git>()
export type WorkspacePermission = (device: string, thread: string, digest: string, proof?: CarriedAuth, snapshot?: SnapshotPermit) => Promise<SnapshotCheck>

export function workspaceDigest({ source, folder, cwd, root, channel, args }: PeerWorkspaceRead) {
  return callDigest([source.account, source.device, source.thread, source.session, source.conversation, source.generation,
    folder, cwd, root ?? null, channel, args])
}

export function workspaceFilePath(path: string) {
  return path.length > 0 && path.length <= 4096 && !path.startsWith("~/") && !/[:\0]/.test(path) &&
    path.split(/[\\/]/).every(part => part && part !== ".." && part.toLowerCase() !== ".git")
}

function relativeFile(path: string) {
  if (isAbsolute(path) || !workspaceFilePath(path))
    throw new Error("Select a file in this Thread’s workspace.")
  return path
}

const readDiff: PreviewReader = async (root, path, limit) => {
  const absolute = join(root, relativeFile(path))
  // Compare Git's root with the resolved file using the owner's native separators.
  const file = await openConfined(absolute, [root.replaceAll("/", sep)])
  if (!file) {
    try { await lstat(absolute) }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return "missing"
    }
    return "withheld"
  }
  try {
    if (checkoutKey(file.real) !== checkoutKey(absolute)) return "withheld"
    const { size } = await file.handle.stat()
    if (size > limit) return "withheld"
    const bytes = Buffer.alloc(size + 1)
    const { bytesRead } = await file.handle.read(bytes)
    return bytesRead === size ? bytes.subarray(0, size) : "withheld"
  } finally {
    await file.handle.close()
  }
}

function revision(ref: string) {
  if (!/^[\w][\w./-]*$/.test(ref)) throw new Error("Select a revision in Changes.")
  return ref
}

// Use the original argument schemas. Never dispatch an arbitrary inner operation on the client's active host.
type Read = (request: PeerWorkspaceRead, git: WorkspaceGit, files: ConversationFiles, artifacts?: PeerArtifacts) => Promise<object | string | null>
const reads = {
  "mako:files-folders": ({ cwd, args }, _, files) => files.index(cwd).folders(...hostCallSchema("mako:files-folders").parse(args)),
  "mako:files-find": ({ cwd, args }, _, files) => files.index(cwd).find(...hostCallSchema("mako:files-find").parse(args)),
  "mako:files-grep": ({ cwd, args }, _, files) => files.index(cwd).grep(...hostCallSchema("mako:files-grep").parse(args)),
  "mako:list-files": ({ cwd }, _, files) => files.index(cwd).list(),
  "mako:read-file": async ({ cwd, args, source, root }, _, files, artifacts) => {
    const [path] = hostCallSchema("mako:read-file").parse(args)
    if (isAbsolute(path)) {
      if (root || !artifacts) throw changed("evidence")
      return await artifacts.lookup(source.conversation, path, undefined, source.thread)?.() ??
        withheldFile(path, "This Thread can’t share this file. Open it on the computer running the Thread.")
    }
    try {
      return await files.read(cwd, relativeFile(path), undefined, undefined, true)
    } catch (cause) {
      if (cause instanceof MissingWorkspaceFile) return withheldFile(path, MISSING_FILE)
      throw cause
    }
  },
  "mako:git-status": (_, git) => git.status(),
  "mako:git-select-repository": (_, git) => git.status(),
  "mako:git-diff": ({ args }, git) => git.diff(relativeFile(hostCallSchema("mako:git-diff").parse(args)[0]), readDiff),
  "mako:git-diff-all": (_, git) => git.diffAll(readDiff),
  "mako:git-log": ({ args }, git) => git.log(...hostCallSchema("mako:git-log").parse(args)),
  "mako:git-default-branch": (_, git) => git.defaultBranch(),
  "mako:git-changed-since": ({ args }, git) => git.changedSince(revision(hostCallSchema("mako:git-changed-since").parse(args)[0])),
  "mako:git-commit-files": ({ args }, git) => git.commitFiles(revision(hostCallSchema("mako:git-commit-files").parse(args)[0])),
  "mako:git-commit-diff-all": ({ args }, git) => git.commitDiffAll(revision(hostCallSchema("mako:git-commit-diff-all").parse(args)[0])),
  "mako:git-commit-file-diff": ({ args }, git) => {
    const [ref, file] = hostCallSchema("mako:git-commit-file-diff").parse(args)
    return git.commitFileDiff(revision(ref), relativeFile(file))
  },
  "mako:git-since-diff": ({ args }, git) => {
    const [ref, file] = hostCallSchema("mako:git-since-diff").parse(args)
    return git.sinceDiff(revision(ref), relativeFile(file), readDiff)
  },
} satisfies Record<string, Read>

export function peerWorkspaceRead(channel: string): channel is keyof typeof reads {
  return Object.hasOwn(reads, channel)
}

interface WorkspaceOwner {
  git: Git
  files: ConversationFiles
  artifacts?: PeerArtifacts
  store: ThreadStore
  access(): PeerHistoryAccess | undefined
  current(): Promise<boolean>
  permission: WorkspacePermission
}

function changed(reason: WorkspaceReason, cause?: unknown) {
  return new WorkspaceRefusal(workspaceChanged, reason, cause)
}

async function checkout(cwd: string) {
  const [actual] = await confinedRoots([cwd])
  if (!actual || secretPath(actual) || checkoutKey(actual) !== checkoutKey(cwd)) throw changed("checkout")
  const info = await stat(actual, { bigint: true })
  if (!info.isDirectory()) throw changed("directory")
  return [actual, info.dev, info.ino].join("\n")
}

export async function readPeerWorkspace(request: PeerWorkspaceRead, proof: JsonValue | undefined, owner: WorkspaceOwner) {
  const started = performance.now()
  const { channel } = request
  const op = channel === snapshotChannel ? "worktree-snapshot" : channel === "mako:read-file" ? "file-open"
    : !peerWorkspaceRead(channel) ? "peer-workspace" : channel.startsWith("mako:git-") ? "peer-git" : "peer-files"
  try {
    const result = await readPublishedWorkspace(request, proof, owner)
    if (result.snapshot) {
      const counts = snapshotCounts(result.snapshot.manifest)
      workspaceLog(owner.git).note("worktree-snapshot", "capture", "ok", counts.withheld ? "withheld" : undefined,
        { started, ...counts, blobs: result.snapshot.blobs.length })
      return result.snapshot
    }
    const reason = result.withheld === MISSING_FILE ? "missing" : result.withheld ? "withheld" : undefined
    workspaceLog(owner.git).note(op, "read", reason ? "refused" : "ok", reason, { started })
    return result.answer
  } catch (error) {
    const reason = error instanceof SharedMovePlaceError ? "shared-place" : workspaceFailure({ error })
    const stage = reason === "missing-permission" ? "permission" : reason === "busy" || reason === "withheld" ||
      reason === "changed" || reason === "unsupported-checkout" ? "capture" : reason === "unavailable" ? "read" : "placement"
    workspaceLog(owner.git).note(op, stage, reason === "busy" ? "deferred" : "refused", reason, { started })
    throw error
  }
}

async function readPublishedWorkspace(request: PeerWorkspaceRead, proof: JsonValue | undefined, owner: WorkspaceOwner) {
  const { channel, source, cwd, root } = request
  const caller = hostClient()
  if (!caller.startsWith("gateway:desktop:") || (channel !== snapshotChannel && !peerWorkspaceRead(channel)) || !linkableLocalFolder(cwd, onWindows()))
    throw changed("request")
  if (!await owner.current()) throw changed("listing")
  const device = caller.slice("gateway:desktop:".length)
  if (!device || device === source.device) throw new Error(PEER_FILES_DENIED)
  return withPublishedProject(owner.access, owner.store, request, async (actual, place) => {
    if (cwd !== actual) throw changed("session-folder")
    const passive = channel === snapshotChannel ? snapshotArgs.parse(request.args) : undefined
    const allowed = await owner.permission(device, source.thread, await workspaceDigest(request), proof === undefined ? undefined : CarriedAuthSchema.parse(proof),
      passive && { request, grant: passive[0], branch: passive[1], activity: passive[2] })
    if (!await allowed()) throw new Error(PEER_FILES_DENIED)
    if (!await owner.current()) throw new WorkspaceRefusal(PEER_FILES_DENIED, "stale-placement")
    const before = await checkout(cwd)
    const members = () => owner.store.worktrees().filter(row => pathInside(cwd, row.path))
    const registered = members()
    if (channel === snapshotChannel) {
      // These answers hold until the Thread's placement changes, and the asking device keeps them that long.
      const refused = (reason: "shared-place" | "unsupported-checkout") => new WorkspaceRefusal(PEER_COPY_REFUSED, reason)
      if (place !== source.thread) throw refused("shared-place")
      if (root !== undefined || !registered.length || registered.length > 8) throw refused("unsupported-checkout")
      const paths = registered.map(row => row.path)
      const check = async () => {
        try { owner.store.assertMovePlace(source.thread, paths) }
        catch (error) { throw error instanceof SharedMovePlaceError ? refused("shared-place") : error }
        if (!registered.every(row => row.thread === place && linkableLocalFolder(row.repoRoot, onWindows()) && linkableLocalFolder(row.path, onWindows())))
          throw refused("unsupported-checkout")
        if (JSON.stringify(members()) !== JSON.stringify(registered) || await checkout(cwd) !== before || !await owner.current())
          throw new WorkspaceRefusal(PEER_FILES_DENIED, "stale-placement")
        return allowed()
      }
      if (!await check()) throw new Error(PEER_FILES_DENIED)
      if (capturing.has(owner.git)) throw changed("busy")
      capturing.add(owner.git)
      try {
        const reply = await captureSnapshot(owner.git, device, request, registered, Object.assign(check, { holds: allowed.holds, history: allowed.history }))
          .catch(error => { throw changed(workspaceFailure({ error }, "unsupported-checkout")) })
        if (!await check()) throw new Error(PEER_FILES_DENIED)
        return { snapshot: reply }
      } finally {
        capturing.delete(owner.git)
      }
    }
    for (const row of registered) {
      if (row.thread !== place || !pathInside(checkoutOf(row), cwd) ||
          !linkableLocalFolder(row.path, onWindows()) || !linkableLocalFolder(row.repoRoot, onWindows())) throw changed("worktree-placement")
    }
    // Every read checks every member, so the checks run together: a project's read waits for its slowest, not their sum.
    await Promise.all(registered.map(row => verifyReturningWorktree(owner.git, row.path, row.repoRoot)))
      .catch((cause: unknown) => { throw changed("worktree-registration", cause) })
    const registeredRoot = (path: string) => !registered.length || registered.some(row => checkoutKey(row.path) === checkoutKey(path))
    if (root && !registeredRoot(root)) throw changed("registered-root")
    // The reader hears no later push with the counts a slow status went without, so it waits for them here.
    const git = new WorkspaceGit(owner.git, cwd, undefined, PEER_COUNT_WAIT_MS)
    // Each read's WorkspaceGit is new; the repositories it opens are shared and stay watched between reads.
    if (channel.startsWith("mako:git-")) owner.files.keepGit(cwd)
    // A folder inside an unrelated parent repository must not expose its ancestor's files.
    const repository = await owner.git.openRepository(cwd)
    if (repository && checkoutKey(repository.root) !== checkoutKey(cwd)) throw changed("repository-boundary")
    const selecting = channel === "mako:git-select-repository"
    if (selecting) {
      const [folder, selected] = hostCallSchema(channel).parse(request.args)
      if (folder !== cwd || root !== selected) throw changed("selection")
    }
    const selected = root ? await git.selectRepository(cwd, root) : undefined
    if (root && selected?.root !== root) throw changed("selected-root")
    let withheld: string | undefined
    let answer
    if (channel === "mako:read-file") {
      answer = await reads[channel](request, git, owner.files, owner.artifacts)
      withheld = answer.withheld
    } else answer = selected && (selecting || channel === "mako:git-status") ? selected : await reads[channel](request, git, owner.files)
    if (channel.startsWith("mako:git-") && git.target !== cwd && !registeredRoot(git.target)) throw changed("target")
    if (JSON.stringify(members()) !== JSON.stringify(registered) || await checkout(cwd) !== before || !await owner.current())
      throw new WorkspaceRefusal(PEER_FILES_DENIED, "stale-placement")
    if (!await allowed()) throw new Error(PEER_FILES_DENIED)
    return { answer, withheld }
  })
}
