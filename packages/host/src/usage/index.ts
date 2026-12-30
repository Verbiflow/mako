import { homedir } from "node:os"
import { join } from "node:path"
import type { MethodTable } from "../base/methods.js"
import { UsageReader } from "./reader.js"
import { helperRunsRoot } from "./helper-runs.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { HostUsageSummary as UsageSummary } from "./worker-contract.js"
import { classifyProviderFailure, type ProviderFailureKind } from "../contracts/provider-failure.js"
import { limitKind, type TurnEnd } from "../contracts/limit-cooldown.js"
import type { OwnPrices } from "../contracts/own-prices.js"

export { declareTelemetryMethods } from "./telemetry-methods.js"
export { declareStorageMethods } from "./storage-methods.js"
export { declareFootprintMethods, readProcessTable, type ProcessRow } from "./mako-footprint.js"
export { MakoStorage, type CollectContext, type EndedSession, type HarnessStorage, type StorageReclaimer } from "./storage.js"
export { ColdRecords, type ColdRecordsDeps, type ColdSession } from "./cold-records.js"
export { LeftoverFiles, RecordRepacks, UpdateBuildCopies } from "./storage-collectors.js"
export { declareCloudAccountMethods, type CloudAccount } from "./cloud-account-methods.js"
export { macIdleSeconds } from "./cloud-attention.js"
export { readMacBanners } from "./mac-banners.js"
export { LEND_BEAT_MS, Lending } from "./lending.js"
export { describeThisDevice } from "./device-description.js"
export type { CloudThreadMaking } from "./cloud-account.js"
export { answeredFailure, CloudAccountError, cloudFailure, failureRetryAfterMs, malformedForCloud, type CloudFailure } from "./cloud-failure.js"
export type { MachineRuntime, MachineGatewayLink } from "./machine-runtime.js"
export { MachineWorkspace, WORKSPACE_RETRY_MS, type MachineWorkspaceOutcome } from "./machine-workspace.js"
/** `mako-host join`, `status` and `leave`, loaded only for those commands. */
export const loadDeviceCommands = () => import("./device-cli.js")
export { MachineSetups, hostBuildCheckout, machineSetupCache, setUpBuild } from "./machine-setup.js"
export { declareMachineSetupMethods } from "./machine-setup-methods.js"
export { DeviceSlots } from "./device-slots.js"
export { DeviceWake, declareDeviceWakeMethods, systemStirUp, systemTurnOn, WAKE_FACTS_EVERY_MS, wakePortsOf } from "./device-wake.js"
export { declareDeviceSlotMethods } from "./device-slot-methods.js"
export { declareMachineThreadsChoice } from "./device-permissions.js"
/** `mako-host machine`, loaded only for it. */
export const loadMachineSetupCommand = () => import("./machine-setup-cli.js")
/** A cloud machine's runtime, loaded only by a host its machine's agent started. */
export const loadMachineRuntime = () => import("./machine-runtime.js")
export type { HostTelemetry } from "./host-telemetry.js"
export { usageSummary, type UsageHarness } from "./summary.js"
export { UsageLedger } from "./ledger.js"
export { UsageDigestUpload, digestFollowsReadings } from "./account-digest.js"
export { HelperRuns, helperRunsRoot, helperSource } from "./helper-runs.js"
export { UsageReadSchema, UsageWorkerDataSchema, type UsageWorkerReply } from "./worker-contract.js"
export { priceEstimate, type UsageTokenCounts } from "./pricing.js"
export {
  fingerprint,
  parseObject,
  tokenTotal,
  usageCounts,
  validTimestamp,
  yieldToMain,
  type JsonlReader,
  type ProviderUsageHistory,
  type UsageEvent,
  type UsageScan,
} from "./scan.js"

/** A session write older than this is the catalog catching up, not use. */
const RECENT_WRITE_MS = 2 * 60_000
/** A harness busy outside Mako writes constantly; its limits are read again at most this often. */
const STORE_SPEND_THROTTLE_MS = 60_000

/** The usage ledger, opened by the first `mako:usage` call. */
export interface Usage {
  /** This place's summary, from the same reader `mako:usage` answers from. */
  read(digestSince: number): Promise<UsageSummary>
  close(): Promise<void>
}

interface UsageDeps {
  dataRoot: string
  /** `HostEnvironment.userRoot`: the built-in runtime's old sessions, and Cursor's SDK agents, are read from it. */
  userRoot: string
  /** The script the ledger is read in, off the host; see `UsageReader`. */
  worker: URL
  /** Whether the worker opens the harnesses' stores strictly (`NativeStores`). */
  strictStores: boolean
  /** The person's own prices for models no list names (the `usage.prices` preference), as each read finds them. */
  prices?: () => OwnPrices | undefined
}

export function declareUsageMethods(methods: MethodTable, { dataRoot, userRoot, worker, strictStores, prices }: UsageDeps): Usage {
  let reader: UsageReader | undefined
  const read = (digestSince?: number) => {
    reader ??= new UsageReader(worker, {
      ledgerPath: join(dataRoot, "usage-ledger.sqlite"),
      strictStores,
      userRoot,
      homeRoot: homedir(),
      conversationsRoot: join(dataRoot, "conversations"),
      helperRuns: helperRunsRoot(dataRoot),
    })
    return reader.read(prices?.(), digestSince)
  }
  methods.handle("mako:usage", () => read())
  return { read, close: async () => reader?.close() }
}

/**
 * Every harness's turn ends here, live or headless; its limits moved. So
 * does any write to its session store, from Mako or a terminal elsewhere.
 * Returns the event to send when a harness's limits are worth reading again:
 * `spent` drops its readings and says whether, at most once per `throttle` ms;
 * one inside the throttle calls its `later` as the throttle ends, and the
 * event goes to `emitLater` then.
 * `turnEnded` hears every live turn's end, with whether the harness refused
 * it on a limit or the plan, so another account can be offered.
 */
export function spendWatch(
  harnessOf: (conversationId: string) => string | undefined,
  spent: (harness: string, throttle?: number, later?: () => void, name?: string) => boolean,
  turnEnded?: (harness: string, refused: boolean, end: TurnEnd, name?: string) => void,
  emitLater?: (event: HostEvent) => void,
  accountOf?: (conversation: string) => string | undefined,
): (event: HostEvent) => HostEvent | undefined {
  /** Live sessions mid-turn, by id, with the harness that is spending. */
  const spending = new Map<string, { harness: string; name?: string }>()
  return (event) => {
    let ended: string | undefined
    let name: string | undefined
    let throttle: number | undefined
    const session = event.type === "live-batch" ? event.batch.session ?? event.batch.sessionChanges : undefined
    const status = session?.status
    if (event.type === "live-batch" && status) {
      const harness = event.batch.session?.harness ?? harnessOf(event.batch.id)
      const launch = session.executionContext?.account
      const started = spending.get(event.batch.id)
      if (status === "running" && harness) {
        name = started?.name ?? (launch?.kind === "configured" ? launch.name : accountOf?.(event.batch.id))
        spending.set(event.batch.id, { harness, name })
      } else if (status !== "running" && started) {
        ended = started.harness
        spending.delete(event.batch.id)
        name = started.name ?? (launch?.kind === "configured" ? launch.name : accountOf?.(event.batch.id))
        turnEnded?.(ended, status === "failed" && planRefused(session.error, session.failureEvidence), {
          conversation: event.batch.id,
          status,
          ...(status === "failed" && { limited: classifyProviderFailure(session.error, undefined, session.failureEvidence).kind === "rate-limited" }),
          ...(session.error !== undefined && { error: session.error }),
          ...(session.failureEvidence && { evidence: session.failureEvidence }),
        }, name)
      }
    } else if (event.type === "thread-run" && event.run.status !== "running") {
      ended = event.run.harness
      const account = event.run.executionContext?.account
      if (account?.kind === "configured") name = account.name
    } else if (event.type === "thread-ref" && Date.now() - Date.parse(event.ref.updatedAt ?? "") < RECENT_WRITE_MS) {
      ended = event.ref.harness
      throttle = STORE_SPEND_THROTTLE_MS
    }
    if (ended === undefined) return undefined
    const harness = ended
    const notice: HostEvent = { type: "account-usage-spent", harness, ...(name && { name }) }
    const later = emitLater && (() => emitLater(notice))
    return spent(harness, throttle, later, name) ? notice : undefined
  }
}

/** Failures that say the account ran out: its rate or usage limit, or what its plan allows. */
const LIMIT_FAILURES: ReadonlySet<ProviderFailureKind> = new Set(["rate-limited", "plan"])

/**
 * Whether a failed turn says the account's plan refused it, which is worth offering another account for: what its
 * plan allows, or a rate limit that is the plan's (`limitKind`). A throttle, a service's per-minute rate, clears in a
 * moment by itself and offers nothing.
 */
function planRefused(error: string | undefined, evidence: Parameters<typeof classifyProviderFailure>[2]): boolean {
  const kind = classifyProviderFailure(error, undefined, evidence).kind
  return LIMIT_FAILURES.has(kind) && (kind !== "rate-limited" || limitKind(error, Date.now(), undefined, evidence) === "plan")
}
export { DesktopHistory } from "./desktop-history.js"
export { HistoryIndex } from "./history-index.js"

export { projectTransport } from "./project-cloud.js"
