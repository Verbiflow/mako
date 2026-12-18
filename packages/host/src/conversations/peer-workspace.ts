import { lstat, stat } from "node:fs/promises"
import { isAbsolute, join, sep } from "node:path"
import type { Git, PreviewReader } from "@mako/git"
import { callDigest, CarriedAuthSchema, type CarriedAuth } from "@mako/protocol/device-trust"
import { PEER_FILES_DENIED, PEER_WORKSPACE_CHANGED as workspaceChanged } from "../contracts/host-connection.js"
import { MISSING_FILE, withheldFile } from "../contracts/git-workspace-search.js"
import { hostClient } from "../base/host-client.js"
import { hostLog } from "../base/host-log.js"
import { onWindows } from "../base/platform.js"
import { hostCallSchema } from "../contracts/host-call-inputs.js"
import type { JsonValue } from "../contracts/json.js"
import { linkableLocalFolder } from "../contracts/local-folder.js"
import type { PeerWorkspaceRead } from "../contracts/synced-project.js"
import { checkoutOf, pathInside, plainPath, worktreePathKey } from "../contracts/worktree-paths.js"
import { WorkspaceGit } from "../git/index.js"
import type { ThreadStore } from "../threads/index.js"
import { confinedRoots, MissingWorkspaceFile, openConfined, secretPath, verifyReturningWorktree, type ConversationFiles } from "../workspaces/index.js"
import type { PeerArtifacts } from "./peer-artifacts.js"
import type { PeerHistoryAccess } from "./peer-history-access.js"
import { withPublishedProject } from "./synced-project.js"
import { captureSnapshot, snapshotArgs, snapshotChannel, type SnapshotCheck, type SnapshotPermit } from "./worktree-snapshot.js"

export { workspaceChanged }
const capturing = new WeakSet<Git>()
export type WorkspacePermission = (device: string, thread: string, digest: string, proof?: CarriedAuth, snapshot?: SnapshotPermit) => Promise<SnapshotCheck>

export function workspaceDigest({ source, folder, cwd, root, channel, args }: PeerWorkspaceRead) {
  return callDigest([source.account, source.device, source.thread, source.session, source.conversation, source.generation,
    folder, cwd, root ?? null, channel, args])
}

function folderKey(path: string) {
  return worktreePathKey(plainPath(path))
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
    if (folderKey(file.real) !== folderKey(absolute)) return "withheld"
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

// The remote caller gets the same refusal for every check. Keep only the failing
// step with the owner's call correlation so diagnosing it never needs a path.
function changed(check: string, cause?: unknown) {
  hostLog("peer-workspace", "the workspace check failed", { check })
  return new Error(workspaceChanged, { cause })
}

async function checkout(cwd: string) {
  const [actual] = await confinedRoots([cwd])
  if (!actual || secretPath(actual) || folderKey(actual) !== folderKey(cwd)) throw changed("checkout")
  const info = await stat(actual, { bigint: true })
  if (!info.isDirectory()) throw changed("directory")
  return [actual, info.dev, info.ino].join("\n")
}

export async function readPeerWorkspace(request: PeerWorkspaceRead, proof: JsonValue | undefined, owner: WorkspaceOwner) {
  const { channel, source, cwd, root } = request
  const caller = hostClient()
  if (!caller.startsWith("gateway:desktop:") || (channel !== snapshotChannel && !peerWorkspaceRead(channel)) || !linkableLocalFolder(cwd, onWindows()))
    throw changed("request")
  if (!await owner.current()) throw changed("listing")
  const device = caller.slice("gateway:desktop:".length)
  if (!device || device === source.device) throw new Error(PEER_FILES_DENIED)
  return withPublishedProject(owner.access, owner.store, request, async (actual, place) => {
    if (cwd !== actual) throw changed("session folder")
    const passive = channel === snapshotChannel ? snapshotArgs.parse(request.args) : undefined
    const allowed = await owner.permission(device, source.thread, await workspaceDigest(request), proof === undefined ? undefined : CarriedAuthSchema.parse(proof),
      passive && { request, grant: passive[0], branch: passive[1], activity: passive[2] })
    if (!await allowed() || !await owner.current()) throw new Error(PEER_FILES_DENIED)
    const before = await checkout(cwd)
    const members = () => owner.store.worktrees().filter(row => pathInside(cwd, row.path))
    const registered = members()
    if (channel === snapshotChannel) {
      if (root !== undefined || place !== source.thread || !registered.length || registered.length > 8) throw new Error(workspaceChanged)
      const paths = registered.map(row => row.path)
      const check = async () => {
        owner.store.assertMovePlace(source.thread, paths)
        return registered.every(row => row.thread === place && linkableLocalFolder(row.repoRoot, onWindows()) && linkableLocalFolder(row.path, onWindows())) &&
          JSON.stringify(members()) === JSON.stringify(registered) && await checkout(cwd) === before && await owner.current() && await allowed()
      }
      if (!await check()) throw new Error(PEER_FILES_DENIED)
      if (capturing.has(owner.git)) throw new Error(workspaceChanged)
      capturing.add(owner.git)
      try {
        const reply = await captureSnapshot(owner.git, device, request, registered, Object.assign(check, { holds: allowed.holds, history: allowed.history }))
          .catch(() => { throw new Error(workspaceChanged) })
        if (!await check()) throw new Error(PEER_FILES_DENIED)
        return reply
      } finally {
        capturing.delete(owner.git)
      }
    }
    for (const row of registered) {
      if (row.thread !== place || !pathInside(checkoutOf(row), cwd) ||
          !linkableLocalFolder(row.path, onWindows()) || !linkableLocalFolder(row.repoRoot, onWindows())) throw changed("worktree placement")
      try { await verifyReturningWorktree(owner.git, row.path, row.repoRoot) }
      catch (cause) { throw changed("worktree registration", cause) }
    }
    const registeredRoot = (path: string) => !registered.length || registered.some(row => folderKey(row.path) === folderKey(path))
    if (root && !registeredRoot(root)) throw changed("registered root")
    const git = new WorkspaceGit(owner.git, cwd)
    // A folder inside an unrelated parent repository must not expose its ancestor's files.
    const repository = await owner.git.openRepository(cwd)
    if (repository && folderKey(repository.root) !== folderKey(cwd)) throw changed("repository boundary")
    const selecting = channel === "mako:git-select-repository"
    if (selecting) {
      const [folder, selected] = hostCallSchema(channel).parse(request.args)
      if (folder !== cwd || root !== selected) throw changed("selection")
    }
    const selected = root ? await git.selectRepository(cwd, root) : undefined
    if (root && selected?.root !== root) throw changed("selected root")
    const answer = selected && (selecting || channel === "mako:git-status") ? selected : await reads[channel](request, git, owner.files, owner.artifacts)
    if (channel.startsWith("mako:git-") && git.target !== cwd && !registeredRoot(git.target)) throw changed("target")
    if (JSON.stringify(members()) !== JSON.stringify(registered) || await checkout(cwd) !== before || !await owner.current() || !await allowed()) throw new Error(PEER_FILES_DENIED)
    return answer
  })
}
