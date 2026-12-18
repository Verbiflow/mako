import "./scratch-git.mjs"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { Git } from "@mako/git"
import { carry, MemoryNonceBook, newNonce, newRunnerSigner, signDeviceCall, signGrant, signRunnerCert, verifyDeviceCall } from "@mako/protocol/device-trust"
import type { ListedSession } from "@mako/protocol/thread-listing"
import { ProjectLinks } from "@mako/host/conversations/project-links"
import { projectOrigins } from "@mako/host/conversations/synced-project"
import type { PeerArtifacts } from "@mako/host/conversations/peer-artifacts"
import { readPeerWorkspace } from "@mako/host/conversations/peer-workspace"
import { ArtifactPreviews, ConversationFiles } from "@mako/host/workspaces/index"
import type { JsonValue } from "@mako/host/contracts/json"
import type { PeerWorkspaceRead } from "@mako/host/contracts/synced-project"
import { dirtyCheckout, linkedProject, localGit } from "./synced-project.js"

export async function pairedWorktree(root: string, row: ListedSession, device: string, viewer: string, withBase: boolean) {
  const { main, linked, worktrees } = linkedProject(root)
  const member = { ...worktrees[0]!, branch: "owner", thread: row.thread }
  const links = new ProjectLinks(join(root, "viewer-links"))
  const ownerLinks = new ProjectLinks(join(root, "owner-links"))
  const destination = join(root, "viewer-project")
  const git = new Git()
  const project = { folder: linked, source: { account: "a", device, session: row.session, conversation: row.conversation,
    generation: row.generation, thread: row.thread } }
  if (withBase) {
    await writeFile(join(member.path, "unchanged"), "shared")
    localGit(member.path, "add", "unchanged")
    localGit(member.path, "-c", "user.name=Example", "-c", "user.email=fixture@example.com", "commit", "-qm", "base")
    localGit(root, "clone", "--no-local", "-q", member.path, destination)
    localGit(destination, "remote", "set-url", "origin", "https://github.com/Example/engine")
    await writeFile(join(destination, "unchanged"), "local edits")
    await links.remember(project, { device: viewer, github: false, repositories: await projectOrigins(git, destination, "destination") }, destination)
  }
  const unchanged = dirtyCheckout(member.path)
  row.folder = member.path
  row.project = { folder: linked }
  row.worktree = { branch: member.branch }
  const files = new ConversationFiles(git, new ArtifactPreviews(() => []))
  const own = await newRunnerSigner(false), peer = await newRunnerSigner(false), runner = await newRunnerSigner(false)
  const at = Date.now(), expires = at + 60_000, account = "a", env = "https://example.com"
  const grant = await signGrant({ id: randomUUID(), env, account, device, at, expires,
    scope: { kind: "thread", thread: row.thread, label: "Example" }, caps: ["files"] }, own)
  const issuer = { kind: "device" as const, device: viewer, key: peer.id }
  const cert = await signRunnerCert({ env, account, issuer, runner: runner.spki, at, expires }, peer)
  const nonces = new MemoryNonceBook()
  const store = {
    journalPlacement: () => row, execution: () => ({ state: "here", generation: row.generation }),
    worktrees: () => [member], placeOf: () => row.thread,
    assertMovePlace: (thread: string) => assert.equal(thread, row.thread),
  }
  const published = { threads: new Set([row.thread]), sessions: new Set([row.session]), conversations: new Set([row.conversation]), natives: new Map() }
  // SAFETY: this synthetic Session is the only published journal.
  const access = () => ({ store, published, enrollment: device, hidden: new Set(), summary: () => ({ session: { cwd: member.path } }) }) as never
  let revoked = false
  let paired = true
  return {
    git, project, links, ownerLinks, destination, main, access,
    // SAFETY: only this owner’s placement reads are used.
    store: store as never,
    unpair: () => { paired = false },
    revoke: () => { revoked = true },
    close: () => { files.close(); unchanged() },
    options: {
      workspaceGrant: () => revoked ? undefined : grant,
      signWorkspace: async (target: string, call: { thread: string; action: string; digest: string }) =>
        carry(await signDeviceCall({ cert, grant, req: { ...call, device: target, at: Date.now(), nonce: newNonce() } }, runner)),
    },
    read: (request: PeerWorkspaceRead, proof?: JsonValue, artifacts?: PeerArtifacts) => readPeerWorkspace(request, proof, {
      git, files, artifacts,
      // SAFETY: this fixture provides only this owner's placement reads and publication.
      store: store as never,
      access,
      current: async () => !revoked,
      permission: async (caller, thread, digest, carried, permit) => {
        assert.equal(caller, viewer)
        const verdict = await verifyDeviceCall(carried?.auth, {
          env, account, device, own, now: Date.now(), platform: [], nonces, revoked: () => revoked,
          live: new Map(paired ? [[peer.id, { id: peer.id, device: viewer, name: "Viewer", posture: "file", spki: peer.spki }]] : []),
        }, { thread, action: "mako:peer-workspace", digest, needs: "files" })
        if (!verdict.ok || verdict.grant?.id !== (permit ? permit.grant : grant.id)) throw new Error("File access denied")
        return async () => paired && !revoked
      },
    }),
  }
}
