import type { BuildGate } from "./contracts/build-gate.js"
import { z } from "zod"
import type { RunLogs, ListedJournal, ProjectNotice } from "./conversations/index.js"
import type { HostStopping } from "./base/host-stopping.js"
import type { ProposalCards } from "./base/config-proposals.js"
import type { RuntimeEvent } from "./contracts/runtime-value.js"
import type { HostConfig } from "./host-config.js"
import type { HostMethods, startWebHost } from "./transport/index.js"
import type { HostJobs, JobDemand } from "./base/host-jobs.js"
import type { Foreground } from "./base/foreground.js"
import type { HostWork } from "./base/event-loop.js"
import type { Domain } from "./base/host-domains.js"
import type { PinnedBuilds } from "./harnesses/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { SessionProofs } from "./base/session-proof.js"
import type { Attribution } from "./attribution/index.js"
import type { Automations, WorkspaceMovers } from "./workspaces/index.js"
import type { Advertiser } from "./base/advertiser.js"
import type { CloudAccount, UsageDigestUpload, Lending, MachineSetups, DeviceSlots, DeviceWake } from "./usage/index.js"
import type { MachineDesktopAnswer } from "./contracts/machine-agent.js"
import type { GitHubPerson } from "./contracts/github-person.js"
import type { IssueLinks, ThreadTitler, ThreadIndex } from "./threads/index.js"
import type { Control, ControlService } from "./control/index.js"
import type { RemoteControl } from "./control/load.js"
import type { RuleProposals, MemoryMerges, AgentAskGate, AutomationTool, HarnessTool, MachineTool, SettingsTool, AppearanceTool, ThreadActTool, MachineTracker, ProjectSync, CloudConversations, CloudFollow, CloudMoves, CloudReadiness, CloudCheckpoints, AwayNotes, CloudReturns, KeepAwake, WorkingSet, SessionPublisher, CloudTurnOnFollower, ThreadHistoryTools, ThreadMoveTool, Conversations } from "./conversations/index.js"
import type { McpProxy, SkillTool, McpProposals, McpTool, McpOAuth, ThreadServers, HookTool, ConversationMcp } from "./tools/index.js"
import type { declareGitMethods, UtilityRunWhen } from "./git/index.js"
import type { RunArtifacts } from "./media/index.js"
import type { DeviceFollow, Updates, Application } from "./application/index.js"
import type { HostOwner } from "./create-host.js"
import type { AccountApex, placeLink } from "./conversations/index.js"
import type { LiveSummary } from "./contracts/live-conversations.js"
import type { MachineGatewayLink } from "./usage/index.js"
import type { RecordsLink } from "@mako/sessions/record-sync"
import type { ListedSession } from "@mako/protocol/thread-listing"
import type { DesktopHistory } from "./usage/index.js"
import type { declareConversationMethods } from "./conversations/index.js"
import type { CloudSignInInstall } from "./contracts/cloud-sign-ins.js"
import type { CarriedFile } from "./contracts/machine-agent.js"
import type { ArchivedThread } from "@mako/protocol/thread-listing"
import type { ProjectTrust } from "./harnesses/index.js"

export type WebHost = Awaited<ReturnType<typeof startWebHost>>

/** What the host gives its core: the socket, the method table, and the domains that load on their own. */
export interface CoreShell {
  config: HostConfig
  /** Every saved journal's listing, begun on worker threads as the core's modules loaded (`listJournalsAhead`). */
  journals?: Promise<ReadonlyMap<string, ListedJournal> | undefined>
  /** On a cloud machine: asks its agent to make the Thread's folder again, false where it can't be asked. */
  retryMachineWorkspace?(): boolean
  /** On a cloud machine: asks its agent to place the project's carried files from the account's store again, and waits. */
  refreshMachineCarried?(): Promise<void>
  /** On a cloud machine: reports its Sessions on its runtime's link now (`MachineRuntime.reportSessions`). */
  reportMachineSessions?(): void
  /** On a cloud machine: passing state for the Threads its runtime runs (`MachineRuntime.passing`). */
  machinePassing?(event: RuntimeEvent): void
  /** On a cloud machine: whether its pull requests go as its person, asked now (`MachineRuntime.githubPerson`); undefined elsewhere. */
  machineGitHubPerson?(): Promise<GitHubPerson | undefined>
  /** On a cloud machine: its desktop for its agents' computer use, started if it isn't (`MachineRuntime.desktop`). */
  machineDesktop?(): Promise<MachineDesktopAnswer>
  owner: HostOwner
  methods: HostMethods
  stopping: HostStopping
  jobs: HostJobs
  /** Held while a harness starts: routine work waits for it. */
  foreground: Foreground
  /** On while any client is subscribed to events; work that only tells subscribers pauses without one. */
  subscribed: JobDemand
  secrets: HostSecretStore
  /** What each Thread's agent proves its Session with (`MAKO_SESSION_PROOF`). */
  sessionProofs?: SessionProofs
  /**
   * Browser and computer use, the host's control domain: built by `Core.openControl` at its first use, which is an
   * agent's launch, a call to one of its methods, or the desktop app attaching. A host none of those reach never
   * imports it.
   */
  control: Domain<Control>
  web(): WebHost | undefined
  /** Set once stopping begins; events stop going out from then on. */
  closing(): boolean
  /** Stops answering on the socket and removes this host's runtime directory. */
  closeSocket(): void
  /** The host's named work, for its event loop watch. */
  work: HostWork
}

/** Parts of the core built further down `openCore`; reached before then only through `?.`, by a caller that came early. */
export interface LateParts {
  done?: import("./workspaces/index.js").Workspaces["done"]
  /** The build lane (`BuildLane`), which opens with capacity after the harnesses: until then a build goes as it always did. */
  builds?: BuildGate
  /** The person's trust in a project for a harness as the account's rules keep it, once those are read here. */
  projectTrust?: Omit<ProjectTrust, "cloud">
  /** The shared sign-ins' refresh a launch waits for after a wake, once there are shared sign-ins. */
  renewAccounts?: () => void
  signInsInStep?: () => Promise<void>
  /** The account's archived cloud Threads, as its list last said them; undefined until a list is read this run. */
  accountArchived?: { account: string; archived: ReadonlyMap<string, ArchivedThread> }
  /** On a cloud machine: the account's sign-ins as last installed here; undefined until the agent gave a set. */
  machineSignIns?: readonly CloudSignInInstall[]
  /** On a cloud machine: what the account's store gave its checkout, which meets a recipe's named secrets there. */
  machineCarried?: readonly CarriedFile[]
  /** Another device's read of this one's Thread histories, once this host publishes its Sessions. */
  peerHistory?: NonNullable<Parameters<typeof declareConversationMethods>[1]["peerHistory"]>
  /** Thread histories kept on the person's desktops, read from here (`DesktopHistory`). */
  desktopHistory?: DesktopHistory
  /** This Mac's pages of the account's Thread list look again (`scheduleReading`), on a host that reads them. */
  lookForPages?: () => void
  /** The person's other devices over the account, once control opened it (`placeLink`): "Run cloud Threads here" goes there. */
  machineThreadsLink?: ReturnType<typeof placeLink>
  conversations?: Conversations
  /** Every Thread at any age, which every search surface asks (`ThreadIndex`). */
  threadIndex?: ThreadIndex
  /** Mako's own harness builds (`PinnedBuilds`), on a host that runs them. */
  pinnedBuilds?: PinnedBuilds
  /** What tells the account this place's usage (`UsageDigestUpload`). */
  usageDigest?: UsageDigestUpload
  /** `thread_history`'s tools, which `agents_read`'s search uses. */
  history?: ThreadHistoryTools
  /** This Mac's Sessions' uploads look again now: changed rows went to the account (`SessionPublisher.rowsSent`). */
  uploadsLook?: () => void
  /** What this Mac can serve another place and its room, said to borrowing's brokers (`Advertiser`). */
  advertiser?: Advertiser
  /** The session leases this Mac serves another place's Threads (`Lending`). */
  lending?: Lending
  movers?: WorkspaceMovers
  projectNotice?(conversation: string): Promise<ProjectNotice | undefined>
  agentServers?: ConversationMcp
  controlService?: ControlService
  /** Calls to the person's other devices from this host's Threads, once control opened. */
  remoteControl?: RemoteControl
  cloud?: CloudAccount
  /** What a turn made, copied to the account as it ends, for a Thread that keeps its artifacts. */
  runArtifacts?: RunArtifacts
  cloudConversations?: CloudConversations
  cloudReturns?: CloudReturns
  cloudMoves?: CloudMoves
  /** Agents' and shells' moves of a Thread between this Mac and the cloud (`thread_move`). */
  threadMoves?: ThreadMoveTool
  threadActs?: ThreadActTool
  settingsTool?: SettingsTool
  appearanceTool?: AppearanceTool
  harnessTool?: HarnessTool
  machineSetups?: MachineSetups
  /** The account's other devices brought along to this host's build (`DeviceFollow`); none on a cloud machine. */
  deviceFollow?: DeviceFollow
  deviceSlots?: DeviceSlots
  machineTool?: MachineTool
  automationTool?: AutomationTool
  skillTool?: SkillTool
  mcpProposals?: McpProposals
  ruleProposals?: RuleProposals
  memoryMerges?: MemoryMerges
  hookTool?: HookTool
  mcpTool?: McpTool
  mcpOAuth?: McpOAuth
  mcpProxy?: McpProxy
  threadServers?: ThreadServers
  proposalCards?: ProposalCards
  agentAsks?: AgentAskGate
  /** The worktrees here of Threads that run in the cloud, following them at each turn's end. */
  cloudFollow?: CloudFollow
  /** Keeps Threads at work ready to move, and takes their checkpoints as they write (`CloudReadiness`). */
  readiness?: CloudReadiness
  checkpoints?: CloudCheckpoints
  /** Counts again, once a burst, whether agents work here (`atWork`). */
  recountWork?: (all?: boolean) => void
  /** The Threads at work, kept as conversations change (`WorkingSet`). */
  working?: WorkingSet
  /** The Sessions a going-away's note the account took, waiting for its word once this Mac is back (`AwayNotes`). */
  awayNotes?: AwayNotes
  /** This host's Sessions on the account's list: told again when one is archived here. */
  sessions?: SessionPublisher
  /** The event logs of the public API runs on this device, which their trees' batches go into (`RunLogs`). */
  runLogs?: RunLogs
  /** The keys of the account's archived cloud Threads' Sessions, told to every window (`ThreadArchives.account`). */
  archivedKeys?: () => void
  /** Whether a conversation of this host's is archived here, by its owner's own word. */
  archivedHere?: (conversationId: string) => boolean
  automations?: Automations
  /** A fast model's yes or no on an automation trigger's `runWhen`, once the utility models are open. */
  runWhen?: UtilityRunWhen
  /** The person's utility models, which routing and next-prompt suggestions ask; open once Git's methods are declared. */
  utility?: Pick<ReturnType<typeof declareGitMethods>, "resolve" | "suggestsPrompts">
  recordHelperRun?: (run: import("./contracts/usage-ledger.js").HelperRun) => void
  /** Titles a Thread from its first exchange, once the utility models are open (`ThreadTitler`). */
  titles?: ThreadTitler
  /** Threads linked to GitHub issues: links from the person's messages and agents' `issue_link`, and the closings that mark them Done. */
  issueLinks?: IssueLinks
  updates?: Updates
  /** The host's own lifecycle, once its methods are declared: a Linux machine's update installs through it. */
  lifecycle?: Application["lifecycle"]
  attribution?: Attribution
  /** On a cloud machine: its tracker (`openMachineTracker`), made once the conversations are. */
  machineTracker?: MachineTracker
  keepAwake?: KeepAwake
  /** Waking the account's devices from this one (`usage/device-wake.ts`): a person's own Mac's or machine's host. */
  deviceWake?: DeviceWake
  /** Turning the cloud on, as one line: told when what it reads changes. */
  projectSync?: ProjectSync
  turnOn?: CloudTurnOnFollower
}

/** Where a cloud machine's Thread's session records are kept at the gateway, as the machine reaches them. */
export function machineRecords(link: MachineGatewayLink | null): RecordsLink | undefined {
  if (!link) return undefined
  const records = new URL(`/v1/machines/${encodeURIComponent(link.machine)}/records`, link.gatewayUrl).toString()
  return { id: records, base: records, authorization: `Bearer ${link.credential}` }
}

export function accountApexesOf(cloud: { listedRows(): Iterable<ListedSession>; summaries(): LiveSummary[] } | undefined): AccountApex[] {
  if (!cloud) return []
  const summaries = new Map(cloud.summaries().map((summary) => [summary.session.id, summary]))
  return [...cloud.listedRows()].flatMap((row): AccountApex[] => {
    if (!row.apex) return []
    const summary = summaries.get(row.session)
    const description = row.apex.description ?? row.apex.purpose
    return [{
      session: row.session,
      thread: row.thread,
      name: row.apex.name,
      ...(description && { description }),
      place: row.runsOn.kind === "cloud" ? { kind: "cloud" } : { kind: "device", device: row.runsOn.deviceId, ...(summary?.elsewhere && { name: summary.elsewhere }) },
      ...(summary?.quietSince !== undefined && { quietSince: summary.quietSince }),
      working: row.state === "working",
      ...(row.project?.folder && { folder: row.project.folder }),
    }]
  })
}

/** The person's order of harnesses, as preferences keep it; an unreadable one is no order. */
export const SavedOrderSchema = z.lazy(() => z.array(z.string()).catch([]))
