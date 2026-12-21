import type { ChildProcess, ChildProcessWithoutNullStreams, SpawnOptions } from "node:child_process"
import { randomUUID } from "node:crypto"
import { ProviderGroups, type CommandGroups, type StartedFor } from "./command-groups.js"
import { closeHostChild, endHostChildWithParent, hostSpawnTree } from "./host-command.js"
import { PROVIDER_MARK } from "./host-environment.js"
import { hostLog } from "./host-log.js"
import { hostStopping } from "./host-scope.js"
import { trackProviderPid, untrackProviderPid } from "./provider-children.js"

/** What a followed child is recorded as (`ProviderChildren`). */
export interface FollowedAs {
  kind: string
  owner: string
  session?: string | null
}

/**
 * Starts a child that starts processes of its own, a harness or an MCP server, so that they end with it: its
 * pipes and its process group end with it, and so does what it started in other groups (`ProviderGroups`). With
 * `tracked` it's recorded from the moment it exists, so the next host ends it if this one can't. A server the agent of
 * `owner`, the Thread it's started for, leaves running is kept (`LeftServers`).
 */
export function spawnFollowed(command: string, args: readonly string[], options: Omit<SpawnOptions, "stdio">, tracked?: FollowedAs, owner?: StartedFor): ChildProcessWithoutNullStreams {
  // What it starts carries its mark, by which what it leaves is known as its own.
  const mark = randomUUID()
  // Its whole tree is the host's: on Windows in a job that ends with it, or with a host that is killed.
  const child = hostSpawnTree(command, args, { ...options, env: { ...(options.env ?? process.env), [PROVIDER_MARK]: mark }, stdio: ["pipe", "pipe", "pipe"] })
  endHostChildWithParent(child)
  const pid = child.pid
  if (!tracked || !pid) return child
  trackProviderPid({ pid, executable: child.spawnfile, ...tracked })
  // Outside any host (a test, a script) it's noted the same, and kept for no later one.
  const groups = hostStopping()?.groups ?? new ProviderGroups()
  groups.follow(pid, mark, owner)
  followed.set(child, groups)
  // The runner owns the single exit listener, leaving an SDK room for its own.
  child.once("close", () => {
    void closeHostChild(child).then(() => untrackProviderPid(pid), () => {})
    void groups.end(pid).then((left) => {
      if (left.length) hostLog("provider", "ended what a provider left running", { pid, kind: tracked.kind, owner: tracked.owner, groups: left.join(",") })
    })
  })
  return child
}

/** Where each followed child's groups are noted. */
const followed = new WeakMap<ChildProcess, ProviderGroups>()
const groupsOf = (child: ChildProcess) => followed.get(child)?.of(child.pid)

/** Notes what `child` runs, before it's asked to go; nothing to wait for when it isn't followed. */
export function noteBeforeEnd(child: ChildProcess): Promise<void> | undefined {
  return groupsOf(child) && followed.get(child)?.readBeforeEnd()
}

/**
 * For an agent whose cancelled turn leaves what it ran in the agent's own group (`AcpSource.commandGroups`): ends
 * that, and says which processes it was.
 */
export async function endStoppedTurn(child: ChildProcess): Promise<number[]> {
  return await groupsOf(child)?.endOrphans() ?? []
}

/** A conversation, `owner`'s, joins a provider it shares with others, as `part` of its mark. */
export function shareProvider(child: ChildProcess, part: string, owner: StartedFor): void {
  groupsOf(child)?.share(part, owner)
}

/**
 * Has a provider that runs on for other conversations let go of one (`leave`), and ends what that one started there
 * (`CommandGroups.endPart`). Resolves once `leave` has: ending the rest can take seconds.
 */
export async function endProviderPart(child: ChildProcess, part: string, leave: () => Promise<void>): Promise<void> {
  const groups = groupsOf(child)
  if (!groups) return leave()
  let left = () => {}
  const leaving = new Promise<void>((resolve) => { left = resolve })
  void endPart(child, groups, part, () => leave().finally(left)).catch(() => {}).finally(left)
  await leaving
}

async function endPart(child: ChildProcess, provider: CommandGroups, part: string, leave: () => Promise<void>): Promise<void> {
  const groups = await provider.endPart(part, leave)
  if (groups.length) hostLog("provider", "ended what a conversation left running on a shared provider", { pid: child.pid, groups: groups.join(",") })
}
