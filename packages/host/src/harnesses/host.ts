import type { BuildGate } from "../contracts/build-gate.js"
import { randomUUID } from "node:crypto"
import type { ProviderAuthoringCapability, ProviderEditingCapability, ProviderMcpEditing, ProviderMcpSource, ProviderSkillSource } from "../tools/index.js"
import type { ProviderArtifactPreview } from "../workspaces/index.js"
import type { WriteHolds } from "./write-holds.js"
import type { ProviderAccountCapability } from "./account-capability.js"
import type { ProviderAcpSource } from "./acp-source.js"
import type { ProviderConnectionCapability } from "./connection-capability.js"
import type { DecoderLoader } from "./decoder-source.js"
import type { HarnessRecord } from "./harness-definition.js"
import { nativeHarnesses, type NativeRunner } from "./native-runner.js"
import type { OneShotCapability } from "./one-shot.js"
import type { ProviderProcessProbe } from "../threads/index.js"
import type { ProviderProfileLoader } from "./profile-loader.js"
import type { ProviderUpdateSource } from "./update-source.js"
import type { HarnessStorage, ProviderUsageHistory } from "../usage/index.js"
import { ProviderRegistry } from "./registry.js"
import { DiscoveryProcesses } from "./discovery-process.js"
import { LiveDrivers } from "./live-drivers.js"
import { LaunchReadings, runtimeFloor } from "./runtime-floor.js"
import { accountAdmission } from "./execution-admission.js"
import { HarnessAccounts } from "./accounts.js"
import { AccountRoot } from "./accounts-common.js"
import { join } from "node:path"
import type { NativeStores } from "@mako/sessions/read-only-sqlite"
import { detachedSecrets, type DomainSecrets } from "../base/host-secrets.js"
import { unwatchedWork, type HostWork } from "../base/event-loop.js"
import { ModelConnections, modelConnectionsPath } from "./model-connections.js"
import { declaredModelRoutes } from "./model-routes.js"

export interface ProviderHost {
  /** Every installed harness, with what it said it has no capability for. */
  harnesses: ProviderRegistry<HarnessRecord>
  hooks: ProviderRegistry<ProviderAuthoringCapability>
  commands: ProviderRegistry<ProviderAuthoringCapability>
  toolEditing: ProviderRegistry<ProviderAuthoringCapability>
  skillEditing: ProviderRegistry<ProviderEditingCapability>
  mcpEditing: ProviderRegistry<ProviderMcpEditing>
  artifactPreviews: ProviderRegistry<ProviderArtifactPreview>
  liveDrivers: LiveDrivers
  /** Each harness's native-event decoder, for fixtures and the decode tool. */
  decoders: ProviderRegistry<DecoderLoader>
  nativeRunners: ProviderRegistry<NativeRunner>
  /** Each harness's small tool-free completion, for titles and suggestions (`one-shot.ts`). */
  oneShots: ProviderRegistry<OneShotCapability>
  acpSources: ProviderRegistry<ProviderAcpSource>
  profiles: ProviderRegistry<ProviderProfileLoader>
  processProbes: ProviderRegistry<ProviderProcessProbe>
  mcpSources: ProviderRegistry<ProviderMcpSource>
  skillSources: ProviderRegistry<ProviderSkillSource>
  accountCapabilities: ProviderRegistry<ProviderAccountCapability>
  /** The accounts each harness can run on, over `accountCapabilities`. */
  accounts: HarnessAccounts
  /** Transports with their own sign-in, shown and driven from Settings. */
  connections: ProviderRegistry<ProviderConnectionCapability>
  /** How each provider's runtime updates — and whether Mako can run it. */
  updateSources: ProviderRegistry<ProviderUpdateSource>
  /** Each harness's own spend records, read for Settings › Usage. */
  usageHistories: ProviderRegistry<ProviderUsageHistory>
  /** Each harness's collector of what it leaves under Mako's user root, run and shown by Settings › Maintenance. */
  storage: ProviderRegistry<HarnessStorage>
  /** The CLIs run to discover settings, accounts and versions, bounded together. */
  discovery: DiscoveryProcesses
  /** The installed version each launch would start, bound to the runtime readings once the harnesses open. */
  launchReadings: LaunchReadings
  /** The gateways, local servers and endpoints the person connected, routed into each launch whose harness's adapter takes them. */
  modelConnections: ModelConnections
}

/** Each check sees new installs and removals. A working native runner already proves the harness is present. */
export function installedHarnesses(host: ProviderHost, appRoot: string): Set<string> {
  const installed = new Set(nativeHarnesses(host.nativeRunners))
  for (const driver of host.liveDrivers.list()) {
    if (!installed.has(driver.provider) && driver.available(appRoot)) installed.add(driver.provider)
  }
  return installed
}

/** What the host a harness serves gives it: where its files go, its secrets and the person's screen. */
export interface HarnessContext {
  /** The host's data root; a launch keeps the native approvals it observed under `approval-evidence`. */
  readonly dataRoot: string
  /** What the host keeps per user (`HostEnvironment.userRoot`): a driver's kept outputs, and the accounts Mako keeps (`AccountRoot`). */
  readonly userRoot: string
  /** The app's own files, where a harness's bundled adapter is found. */
  readonly appRoot: string
  /** The host's secrets, which a harness keeps its keys in. */
  readonly secrets: DomainSecrets
  /** How this host opens a harness's own databases: strict on the fixture desk, which writes none. */
  readonly stores: NativeStores
  /** Opens a page for the person, such as a sign-in. */
  openUrl(url: string): Promise<void>
  /** The host's named work, which launches report their phases to. */
  readonly work: HostWork
  /** Where each launch keeps the frames its harness sent (`native-stream.ts`), in the record store's `streams` folder; a host without one keeps none. */
  readonly streams?: string
  /** Where a harness that holds its agent's tools asks whether they may write yet (`ProviderLiveDriver.firstWrite`). */
  readonly writeHolds?: WriteHolds
  /** Where a build an agent starts from its shell waits for room on the machine, for a harness that gates its calls in process. */
  readonly builds?: BuildGate
  /** Where the person's trust in a project's own files is kept beyond this host (`ProjectTrust`); a host without one keeps it in the harness alone. */
  readonly projectTrust?: ProjectTrust
}

/**
 * The person's trust in a project's own files for a harness that reads them only in a folder they trust (Grok's folder
 * trust), as the account keeps it by repository (`trust:<harness>:<repository>`, `@mako/protocol/account-rules`): a
 * Mac keeps the trust its person gives, and a cloud machine, where nobody trusted anything, reads it before asking.
 */
export interface ProjectTrust {
  /** On a cloud machine: the person's card is answered from whichever of their devices they're on. */
  readonly cloud: boolean
  /** Whether the person trusted the folder's repository for `harness` on any device; undefined when the account can't say. */
  trusted(folder: string, harness: string): Promise<boolean | undefined>
  /** The person trusted the folder for `harness` here: kept for its repository, so their cloud Threads there read its files too. */
  keep(folder: string, harness: string): void
}

/** Where a launch keeps the native approvals it observed. */
export function approvalRoot(context: Pick<HarnessContext, "dataRoot">): string {
  return join(context.dataRoot, "approval-evidence")
}

export type ProviderModule = (host: ProviderHost, context: HarnessContext) => void

/**
 * A host with no harness installed yet, keeping its accounts and model
 * connections in its user root's (`AccountRoot`); without `secrets`, a
 * connection's key lasts only as long as the process.
 */
export function createProviderHost({ userRoot, secrets = detachedSecrets(), work = unwatchedWork }: Pick<HarnessContext, "userRoot"> & { secrets?: DomainSecrets; work?: HostWork }): ProviderHost {
  const accountCapabilities = new ProviderRegistry<ProviderAccountCapability>()
  const accounts = new HarnessAccounts(accountCapabilities, new AccountRoot(userRoot))
  const harnesses = new ProviderRegistry<HarnessRecord>()
  const profiles = new ProviderRegistry<ProviderProfileLoader>()
  const updateSources = new ProviderRegistry<ProviderUpdateSource>()
  const launchReadings = new LaunchReadings()
  const floor = runtimeFloor(
    (provider) => updateSources.get(provider),
    (provider) => profiles.get(provider)?.label ?? provider,
    launchReadings
  )
  const liveDrivers = new LiveDrivers(accountAdmission(accounts), work, floor)
  const modelConnections = new ModelConnections(modelConnectionsPath(userRoot), secrets.secrets, {
    harnesses: () => liveDrivers.list().map((driver) => ({ harness: driver.provider, routes: declaredModelRoutes(driver.modelRoutes) })),
  })
  // Every harness's launches and discoveries get the routes its own adapter takes; no harness is named here. A launch
  // for a Thread takes each key under a lease to that Thread, released with its work (`AccountLaunch.lent`); one for
  // the host itself (a discovery, a sign-in) reads them, as no Thread borrows them.
  accounts.routeLaunches(async (provider, env, launching) => {
    const adapter = liveDrivers.get(provider)?.modelRoutes
    if (adapter?.kind !== "accepts") return { env }
    const correlation = `model-connections:${randomUUID()}`
    const launch = await modelConnections.routes(adapter, launching && { ...launching, correlationId: correlation })
    const release = launching && (() => modelConnections.release(launching.thread, `${correlation}:`))
    try {
      return { env: launch.routes.length ? adapter.apply(env, launch) : env, ...(release && { release }) }
    } catch (error) {
      await release?.()
      throw error
    }
  })
  return {
    harnesses,
    hooks: new ProviderRegistry(),
    commands: new ProviderRegistry(),
    toolEditing: new ProviderRegistry(),
    skillEditing: new ProviderRegistry(),
    mcpEditing: new ProviderRegistry(),
    artifactPreviews: new ProviderRegistry(),
    liveDrivers,
    decoders: new ProviderRegistry(),
    nativeRunners: new ProviderRegistry(),
    oneShots: new ProviderRegistry(),
    acpSources: new ProviderRegistry(),
    profiles,
    processProbes: new ProviderRegistry(),
    mcpSources: new ProviderRegistry(),
    skillSources: new ProviderRegistry(),
    connections: new ProviderRegistry(),
    updateSources,
    usageHistories: new ProviderRegistry(),
    storage: new ProviderRegistry(),
    accountCapabilities,
    accounts,
    discovery: new DiscoveryProcesses(),
    launchReadings,
    modelConnections,
  }
}
