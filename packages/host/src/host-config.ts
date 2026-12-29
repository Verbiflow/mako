import { basename, dirname, resolve } from "node:path"
import { DEV_HOST_BUILD_ENV } from "./base/dev-host-build.js"
import { MACHINE_RUNTIME_ENV } from "./contracts/machine-start.js"
import { processHostEnvironment, type HostEnvironment } from "./base/host-environment.js"
import { onWindows } from "./base/platform.js"
import type { KeptPipe } from "./base/kept-pipe.js"
import { drawHostPipe, publishedHostPipe, runtimeIdentity, windowsRuntimeDirectory } from "./transport/index.js"

/** Set by a cloud machine's agent, which starts the host with its channel on this descriptor (`contracts/machine-agent.ts`). */
const MACHINE_AGENT_FD_ENV = "MAKO_MACHINE_AGENT_FD"

/** What a host is started with: where it keeps its data, where clients reach it, and what it may launch. */
export interface HostConfig {
  /** Only a trusted host owner supplies enrollment. An unsigned device is a separate scope. */
  project?: {
    scope: { owner: string } | { localOnly: true }
    projectId: string
    peers?: {
      enrollment: string
      includes(thread: string): boolean
      /** Opt in on both desktops. Rotate enrollment when a pinned Session moves. */
      placements?(): readonly { thread: string; device: string; session: string; generation: number }[]
      /** A single owner-approved direction. Each invocation accepts at most one live contact. */
      machineContact?: {
        grant: import("@mako/protocol/machine-peer").MachineContact
        bind(listen: () => Promise<string>): void
      }
      canContact(sender: string, recipient: string): boolean
    }
    integration?: {
      queue: import("./git/index.js").IntegrationQueue
      destination: string
      /** The trusted destination owner alone gets this capability. Omit it for a read-only mirror. */
      dispatch?: {
        worker: import("./git/index.js").IntegrationWorker
        permits(threadId: string): boolean
        connect(run: (threadId: string, action: "run" | "reconcile") => Promise<{ outcome: string; recorded: boolean }>, signal: AbortSignal): void
      }
    }
  }
  /**
   * One data directory per instance. The host's lock is per data directory
   * (`./base/host-lock.js`), so a source checkout that shared the installed app's
   * directory could never run beside it — and developing Mako from inside
   * Mako needs exactly that: the desk you work in stays up while the build
   * under test comes and goes. Dev defaults to its own profile; `MAKO_PROFILE`
   * names any other, for a second checkout or a throwaway test instance.
   */
  environment: HostEnvironment
  /**
   * Every client reaches the host here: the desktop, the agent views app, browsers through the gateway. On Windows a
   * pipe this start drew for itself (`transport/pipe.ts`), published once it listens.
   */
  socket: string
  /** On Windows, this start's pipe and its secret, published in `runtimeDirectory` once it listens. */
  pipe?: KeptPipe
  /** Where a host already serving this data root answers: `socket`, or on Windows the pipe published now. */
  answeredOn: string
  /** The host's own folder beside its socket: its leases, and on Windows its published pipe. */
  runtimeDirectory: string
  /** What `hostCommand` starts this host with again: Mako's Electron executable, or plain Node. */
  executable: string
  /**
   * Electron, which runs the agent views app. A host under plain Node, such as
   * on a cloud machine, has none: agents there get no Mako windows of its own.
   */
  desktopExecutable: string | undefined
  /**
   * A fixture desk host serves agents a look at the interface. It keeps its own
   * profile and refuses every host call outside the fixture allowlist, from
   * every client, for its whole life.
   */
  fixtureDesk: boolean
  /**
   * A development host's compiled build, by content, when its launcher handed it over (`DEV_HOST_BUILD_ENV`), and the
   * renderer it was started for. Without one the host hashes its build once it answers (`devHostBuildLater`).
   */
  development: { build: string | undefined; devServerUrl: string | null } | undefined
  /** Every Git process is logged (`MAKO_GIT_TRACE=1`), not only the slow ones. */
  gitTrace?: boolean
  /**
   * On a cloud machine, each harness launch also profiles the host's own JavaScript (`MAKO_LAUNCH_PROFILE=1`). Off by
   * default: sampling every millisecond slows the launch it measures.
   */
  launchProfile?: boolean
  /** On a cloud machine, the agent's channel (`contracts/machine-agent.ts`): the host serves as the machine's runtime. */
  machineAgentFd?: number | undefined
  /**
   * On a booted cloud machine, the machine runtime its agent started this host as (`<machine>.g<generation>`), which
   * the host's start on its data root carries (`takeHostStart`), so a restored or forked machine's epochs are its own.
   */
  machineRuntime: string | undefined
  /**
   * Cloud Fins open on this host for a proof run (`MAKO_CLOUD_FIN_PROOF=open`), only on a host isolated from the
   * person's own (`HostEnvironment.isolated`): no shipping build or profile opens them, and a cloud whose starts are
   * closed still refuses each one.
   */
  cloudFinProof?: boolean
}

/** The host this process was started as, or why it can't be one. */
export function processHostConfig(env: NodeJS.ProcessEnv = process.env): HostConfig | { refused: string; code: number } {
  const environment = processHostEnvironment(env)
  const socket = env.MAKO_WEB_SOCKET
  if (!socket) return { refused: "The Mako host needs MAKO_WEB_SOCKET, the socket its clients reach it on; start it with `ensureRuntime`", code: 64 }
  const fixtureDesk = env.MAKO_FIXTURE_DESK === "1"
  if (fixtureDesk && !/(^|-)fixture-/.test(basename(environment.dataRoot)))
    return { refused: "A fixture desk host needs a fixture profile of its own", code: 78 }
  const cloudFinProof = env.MAKO_CLOUD_FIN_PROOF === "open"
  if (cloudFinProof && (!environment.isolated || environment.packaged))
    return { refused: "MAKO_CLOUD_FIN_PROOF opens cloud Fins only on a proof's host, one isolated from the person's own; leave it unset here", code: 78 }
  // A proof names the cloud it runs against; the one a build was stamped with is the person's, never a proof's.
  if (cloudFinProof && (!env.MAKO_CLOUD_URL || env.MAKO_CLOUD_URL === environment.build.makoCloud))
    return { refused: "MAKO_CLOUD_FIN_PROOF needs MAKO_CLOUD_URL naming the proof's own cloud, not this build's", code: 78 }
  const executable = env.MAKO_HOST_EXECUTABLE ?? process.execPath
  const agentFd = env[MACHINE_AGENT_FD_ENV]
  if (agentFd !== undefined && !/^[3-9]$/.test(agentFd)) return { refused: `${MACHINE_AGENT_FD_ENV} names the agent's channel, a descriptor from 3 to 9`, code: 64 }
  // Only hashed into the data root's name: any the agent gives is its own, and none (an unbooted machine's) leaves it random.
  const machineRuntime = agentFd === undefined ? undefined : env[MACHINE_RUNTIME_ENV] || undefined
  // Windows: a pipe drawn for this start alone, whatever its launcher named; it is published once it listens.
  const identity = runtimeIdentity(environment.dataRoot)
  const pipe = onWindows() ? drawHostPipe(identity) : undefined
  const runtimeDirectory = pipe ? windowsRuntimeDirectory(identity) : dirname(socket)
  return {
    environment,
    socket: pipe?.pipe ?? socket,
    ...(pipe && { pipe }),
    answeredOn: pipe ? publishedHostPipe(runtimeDirectory, identity) : socket,
    runtimeDirectory,
    executable,
    desktopExecutable: process.versions.electron ? executable : undefined,
    fixtureDesk,
    development: environment.development
      ? { build: env[DEV_HOST_BUILD_ENV] || undefined, devServerUrl: env.VITE_DEV_SERVER_URL ?? null }
      : undefined,
    gitTrace: env.MAKO_GIT_TRACE === "1",
    launchProfile: env.MAKO_LAUNCH_PROFILE === "1",
    machineAgentFd: agentFd === undefined ? undefined : Number(agentFd),
    machineRuntime,
    cloudFinProof,
  }
}

/** How another host's refusal names this one. */
export function hostLabel({ environment }: HostConfig): string {
  if (environment.profile) return `Mako's ${environment.profile} host`
  if (resolve(environment.dataRoot) !== resolve(environment.defaultDataRoot))
    return `another Mako host (${basename(environment.dataRoot)})`
  return environment.packaged ? "the installed Mako app" : "Mako's default host"
}
