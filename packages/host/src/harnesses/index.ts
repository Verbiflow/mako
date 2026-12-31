import { join } from "node:path"
import { makoRuntimeReadings } from "@mako/sessions/record-observed"
import { makoRecords } from "@mako/sessions/record-streams"
import type { MethodTable } from "../base/methods.js"
import { hostClient } from "../base/host-client.js"
import type { HostJobs, JobDemand } from "../base/host-jobs.js"
import type { Foreground } from "../base/foreground.js"
import type { ProviderHost } from "./host.js"
import { describeHarnesses, harnessLabel } from "./harness-descriptors.js"
import { describeConnection } from "./connection-capability.js"
import { toolHarnesses } from "./tool-harnesses.js"
import type { ToolHarnesses } from "../tools/index.js"
import { assessProviderResume } from "./provider-recovery.js"
import { RuntimeUpdates } from "./runtime-updates.js"
import { ReleaseTimelines } from "./release-timelines.js"
import { nativeHarnesses } from "./native-runner.js"
import { HarnessProfiles } from "./harness-profiles.js"
import { ProviderProfileCache, providerProfilesPath } from "./provider-profile-cache.js"
import { SIGN_IN_CHECK_MS, SignInWatch } from "./sign-in-watch.js"
import type { HarnessAccounts } from "./accounts.js"
import type { AccountHarness, AccountLoginKind, AccountProvider } from "../contracts/accounts.js"
import { accountRemovalSessions, type AccountSessions } from "./account-removal-sessions.js"
import { AccountLogins } from "./account-login.js"
import { UsageViewers } from "./usage-viewers.js"
import type { ProviderConnectionAction } from "../contracts/provider-connection.js"
import type { ModelConnectionCheckInput, ModelConnectionInput } from "../contracts/model-connections.js"
import type { ProviderBinding, ResumeVerdict } from "../contracts/conversation-control.js"
import type { MakoProcesses, ThreadCatalog } from "../threads/index.js"
import type { HostEvent } from "../contracts/host-events-boot.js"
import type { HarnessDescriptor } from "../contracts/providers-acp.js"
import type { PlaceHarnesses } from "../contracts/place-harnesses.js"
import { placeHarnesses } from "./place-harnesses.js"
import { resumesElsewhere } from "./live-capabilities.js"
import { PlaceSignIns } from "./place-sign-in.js"
import { PlaceSignInInputSchema, PlaceSignInWaitSchema, type PlaceSignInInput, type PlaceSignInStarted, type PlaceSignInWait, type PlaceSignInWaited } from "../contracts/place-sign-in.js"

export type { PrefetchOutcome } from "./start-prefetch.js"
export { createHarnessHost, detachedHarnessContext } from "./harness-host.js"
export { ToolDelivery } from "./tool-delivery.js"
export { conversationGateAnswer, PendingNotes } from "./call-gate.js"
export { heldSubmission, WriteHolds } from "./write-holds.js"
export { CallNotes } from "./call-notes.js"
export { CliReadings } from "./cli-readings.js"
export type { HarnessContext, ProjectTrust, ProviderHost } from "./host.js"
export type { AccountLaunch, HarnessAccounts } from "./accounts.js"
export { ExecutionAccountChanged, ExecutionIdentityMismatch } from "./accounts.js"
export { CREDENTIAL_REFRESH_MS } from "./credential-revisions.js"
export { HostWarmer, warmPieces } from "./host-warmup.js"
export { fetchOwnCopies, HARNESS_BUILDS_VARIABLE, PinnedBuilds, pinnedBuildsRoot } from "./pinned-builds.js"
export type { VerifiedSignIn } from "./account-sign-ins.js"
export { noteTurnEnd } from "./account-cooldowns.js"
export { followAutoResets } from "./auto-reset.js"
export { MissingWorkingDirectoryError } from "./provider-process.js"
export { HandoffRefused, TurnInProgressError, preparePromptAsync } from "./prompt-dispatch.js"
export type { AccountHold } from "./account-holds.js"
export type { AccountSessions } from "./account-removal-sessions.js"
export { HarnessProfiles } from "./harness-profiles.js"
export { harnessCloud, harnessLabel } from "./harness-descriptors.js"
export { AccessChoiceStore, declareAccessChoiceMethods, type AccessChoicesAccount } from "./access-choices.js"
export { PreferenceStore, declarePreferenceMethods } from "./preferences.js"
export { followMachineLink, machinePreferences, machinePreferencesPath } from "./machine-preferences.js"
export { MachineRules, machineRulesPath } from "./machine-rules.js"
export { FinDefaultsStore, declareFinDefaultMethods } from "./fin-defaults.js"
export { CloudSignInSync, installCloudSignIns, type CloudSignInStore } from "./cloud-sign-ins.js"
export { MachineAccounts } from "./machine-accounts.js"
export type { CloudSignInPlace } from "./cloud-sign-in.js"
export { resolveHarnessTuning } from "./harness-models.js"
export type { AdmittedLiveDriver, AskedSuggestion, ConversationTools, DriverGoalCommand, DriverSideQuestion, GoalDelivery, GoalsCapability, ModelTraceCapability, PromptSuggestionsCapability, ProviderLiveDriver, ReviewCapability, ReviewStart, SideQuestionsCapability } from "./live-driver.js"
export type { RecordedTurns } from "./model-trace.js"
/** Picking a turn and finishing its trace, loaded when a trace is asked for rather than at every start. */
export function loadModelTrace(): Promise<typeof import("./model-trace.js")> {
  return import("./model-trace.js")
}
export { resumes, resumesElsewhere, resumesFromWindows } from "./live-capabilities.js"
export { nativeRoutingReadings } from "./native-routing.js"
export { approvalAnswerDigest, approvalIntentDigest } from "./approval-evidence.js"
export { dropUncarried, nativeHarnesses, type NativeCommand, type NativePrompt, type NativeRunOptions, type NativeRunner } from "./native-runner.js"
export { runOneShot, OneShotError, type OneShotAnswer, type OneShotCapability, type OneShotCommand, type OneShotRequest } from "./one-shot.js"
export { OneShotRoutes, utilityLaunch, type HelperModel, type HelperOrigin, type OneShotRoutesDeps } from "./one-shot-routes.js"
export { nativeRecord } from "./native-source.js"
export { sameNativeSource } from "./native-source.js"
export { verifyRecoveredSession } from "./provider-recovery.js"
export { carriedUsage, departedBinding, restorableTotals, spendBetween } from "./session-usage.js"
export { threadHarnesses } from "./thread-harnesses.js"
export { usageHarnesses } from "./usage-harnesses.js"
export { liveToolEffects, mcpSetupFailures, type LiveToolEffects } from "./live-engine.js"
export { liveCallBounds, type LiveCallBounds } from "./call-bounds.js"
export type { PromptDispatch } from "./prompt-dispatch.js"

/** The six adapters as this host has them: their versions, accounts, and whether a session can resume. */
export interface Harnesses {
  /** What each installed harness can do, registered by its module. */
  host: ProviderHost
  /**
   * Runtime versions are a per-user fact, like the provider profiles beside
   * them: every host on this machine launches the same binaries.
   */
  updates: RuntimeUpdates
  /** Each harness's models, discovered per account, and its settings in each workspace. */
  profiles: HarnessProfiles
  /** The accounts each harness runs on, their usage and what holds them. */
  accounts: HarnessAccounts
  logins: AccountLogins
  /** Who looks at a usage surface now, whose accounts in use are read again each minute while anyone does. */
  usageViewers: UsageViewers
  accountRemoval: ReturnType<typeof accountRemovalSessions>
  /** Whether a native session can be resumed live, or why not. */
  assessResume(binding: ProviderBinding): Promise<ResumeVerdict>
  /** The harnesses this machine can run, live or headless. */
  installed(): string[]
  /** What each harness can do here now, as every window is told it (`harness-descriptors`). */
  descriptors(): HarnessDescriptor[]
  /** Where each harness keeps its MCP servers, skills and native configuration. */
  tools: ToolHarnesses
}

interface HarnessesDeps {
  host: ProviderHost
  appRoot: string
  /** What the host keeps per user (`HostEnvironment.userRoot`): the models each harness offered, its installed readings, release dates. */
  userRoot: string
  catalog: ThreadCatalog
  /** The live conversations, made after the harnesses; an account's removal asks them only once one runs. */
  live(): AccountSessions | undefined
  emit(event: HostEvent): void
  jobs: HostJobs
  /** On while a window listens; limits spent elsewhere are read only then. */
  subscribed: JobDemand
  /** The newest event stream of a window's client, so its word that it shows a usage surface ends with it. */
  windowStream?: (client: string) => string | undefined
  /** The harness processes Mako's hosts on this Mac recorded, with the session each holds, for a resume's check. */
  makoProcesses?: MakoProcesses
  /** Held while a person waits on a start: a discovery nobody waits for starts once it is free. */
  foreground?: Pick<Foreground, "idle" | "busy">
}

export function openHarnesses({ host, appRoot, userRoot, catalog, live, emit, jobs, subscribed, windowStream, makoProcesses, foreground }: HarnessesDeps): Harnesses {
  const profiles = new HarnessProfiles(host, new ProviderProfileCache(providerProfilesPath(userRoot)), foreground)
  const descriptors = () => describeHarnesses(host, {
    live: (provider) => host.liveDrivers.startable(provider, appRoot),
    resumable: new Set(nativeHarnesses(host.nativeRunners)),
  })
  const updates = new RuntimeUpdates({
    sources: () => host.updateSources.list(),
    processes: host.discovery,
    path: makoRuntimeReadings(userRoot),
    emit: (state) => emit({ type: "runtime-updates", updates: state }),
    // A new binary lists new models: the account's list is read again, so
    // the picker shows what the updated CLI offers without a restart. What
    // the harness can do here moved with it, and every window hears that at
    // once: a window that read it before Mako's copy landed routed a new
    // Thread by what was no longer true.
    onRuntimeChanged: ({ provider }) => {
      void profiles.refresh(provider).catch(() => undefined)
      emit({ type: "harness-descriptors", descriptors: descriptors() })
    },
    label: (provider) => harnessLabel(host, provider),
  })
  host.launchReadings.bind((provider) => updates.launchVersion(provider))
  // When each harness published its releases, for the record store's evidence pass: read hourly at most once a day, never
  // waited on, and only for a harness this machine holds a session of.
  const releases = new ReleaseTimelines({ evidence: join(makoRecords(userRoot), "evidence"), sources: () => host.updateSources.list(), wanted: (source) => catalog.list({ harness: source.provider }).length > 0 })
  jobs.every("release-timelines", 60 * 60_000, () => releases.refresh(), { firstAfterMs: 60_000 })
  const { accounts } = host
  accounts.usage.onChange((harness, name, usage) => emit({ type: "account-usage", harness, name, usage }))
  accounts.onCatalogChange((harness, name) => emit({ type: "account-catalog", harness, name }))
  const cooldownChanged = (harness: string, name: string) => emit({ type: "account-cooldown", harness, name })
  accounts.cooldowns.onRefused(cooldownChanged)
  accounts.cooldowns.onRoom(cooldownChanged)
  accounts.watchElsewhere(jobs, [subscribed])
  const usageShown = jobs.demand("a usage surface is shown")
  const usageViewers = new UsageViewers(usageShown, windowStream)
  accounts.watchShown(jobs, usageViewers, usageShown)
  profiles.onProfile(({ profile, cwd }) => emit({ type: "harness-profile", profile, cwd }))
  const installed = () => new Set([
    ...nativeHarnesses(host.nativeRunners),
    ...host.liveDrivers.list().filter((driver) => driver.available(appRoot)).map((driver) => driver.provider),
  ])
  // A sign-in or sign-out made in a terminal reaches the picker while a window is open (`SignInWatch`).
  const signIns = new SignInWatch({
    loaders: () => host.profiles.list(),
    env: (harness) => accounts.env(harness, process.env),
    installed,
    profiles: {
      signInChanged: (harness) => {
        accounts.catalogChanged(harness)
        return profiles.signInChanged(harness)
      },
      recheck: (harness, every) => profiles.recheck(harness, every),
    },
  })
  jobs.every("harness-sign-ins", SIGN_IN_CHECK_MS, () => signIns.check(), { needs: [subscribed] })
  return {
    host,
    updates,
    profiles,
    accounts,
    logins: new AccountLogins(accounts, jobs),
    usageViewers,
    accountRemoval: accountRemovalSessions(accounts, live, (harness, name, event) => emit({ type: "account-removal", harness, name, event })),
    async assessResume(binding) {
      // Closed native records may be relocated; neither path grants a reopen.
      const current = binding.nativeId
        ? catalog.nativePath({ harness: binding.provider, nativeId: binding.nativeId, nativePath: binding.path })
        : undefined
      const closed = [binding.path, current]
        .map((path) => path ? catalog.ref(path) : undefined)
        .find((ref) => ref?.harness === binding.provider && ref.resumeUnavailable)
      if (closed?.resumeUnavailable) return { kind: "closed", reason: closed.resumeUnavailable }
      return assessProviderResume(binding, host.liveDrivers.get(binding.provider), makoProcesses)
    },
    descriptors,
    installed: () => [...installed()],
    tools: toolHarnesses(host),
  }
}

interface HarnessMethodsDeps {
  harnesses: Harnesses
  /** The folder of the tab in front, where a tuning asked without one is read. */
  workspace(): Promise<string>
  emit(event: HostEvent): void
  /** This host is a cloud machine: its harnesses run on the account's sign-ins, and another device signs none in here. */
  cloudMachine: boolean
}

/** Sign-ins, accounts, profiles and versions of every harness. */
export function declareHarnessMethods(methods: MethodTable, { harnesses, workspace, emit, cloudMachine }: HarnessMethodsDeps): void {
  const { host } = harnesses
  /* Provider transports with their own sign-in (Cursor's SDK). */
  const listConnections = (refresh = false) =>
    Promise.all(host.connections.list().map((capability) => describeConnection(capability, refresh)))
  methods.handle("mako:provider-connections", (refresh?: boolean) => listConnections(refresh === true))
  methods.handle("mako:provider-connection-action", async (provider: string, action: ProviderConnectionAction) => {
    const capability = host.connections.get(provider)
    if (!capability) throw new Error(`${provider} has no connection to manage`)
    if (action.kind !== "refresh") await capability.act(action)
    return describeConnection(capability, action.kind === "refresh")
  })
  for (const capability of host.connections.list()) {
    capability.onChange?.(() => {
      // The transport a new thread opens through changed, and with it the
      // models on offer: discovery runs again and every window hears both.
      void harnesses.profiles.refresh(capability.provider).catch(() => undefined)
      void listConnections().then((connections) => emit({ type: "provider-connections", connections }))
    })
  }
  /* Harness accounts: several logins per CLI, Orca-style isolated homes. */
  const { accounts, logins } = harnesses
  methods.handle("mako:accounts", (harness?: string) => accounts.catalog(harness))
  methods.handle("mako:account-login-start", (harness: AccountHarness, renew?: string) => logins.start(harness, renew))
  methods.handle("mako:account-kind-login-start", (harness: AccountHarness, kind: AccountLoginKind) => logins.start(harness, undefined, kind))
  methods.handle("mako:account-login-wait", (id: string) => logins.wait(id))
  methods.handle("mako:account-login-code", (id: string, code: string) => logins.submitCode(id, code))
  methods.handle("mako:account-login-cancel", (id: string) => logins.cancel(id))
  methods.handle("mako:account-add-key", (harness: AccountHarness, key: string) => accounts.addApiKey(harness, key))
  methods.handle("mako:account-check-key", (harness: AccountHarness, key: string) => accounts.checkApiKey(harness, key))
  methods.handle("mako:account-capture", (harness: AccountHarness, name: string) => accounts.capture(harness, name))
  methods.handle("mako:account-select", (harness: AccountHarness, name: string | null) => accounts.select(harness, name))
  methods.handle("mako:account-remove", (harness: AccountHarness, name: string) => accounts.remove(harness, name))
  methods.handle("mako:account-removal-plan", (harness: AccountHarness, name: string) => harnesses.accountRemoval.plan(harness, name))
  methods.handle("mako:account-keep", (harness: AccountHarness, name: string) => accounts.keep(harness, name))
  methods.handle("mako:account-usage", (harness: AccountProvider, name: string) => accounts.usage.read(harness, name))
  // A window showing a usage surface, said as one opens and each minute while it shows, or no longer showing one:
  // while any does, the accounts in use are read again each minute and every window hears them (`UsageViewers`).
  methods.handle("mako:usage-shown", (shown: boolean) => harnesses.usageViewers.set(hostClient(), shown))
  methods.handle("mako:account-cooldowns", (harness: AccountProvider, name: string) => accounts.cooldowns.readings(harness, name))
  methods.handle("mako:account-reset", (harness: AccountProvider, name: string, attempt: string, credit?: string) => accounts.useResetCredit(harness, name, attempt, credit))

  /* Model connections: gateways, local servers and endpoints, served through OpenCode. */
  const connections = host.modelConnections
  // What a connection serves is in OpenCode's catalog: read it again, and every window hears the new one.
  const changed = <T>(result: T): T => {
    void harnesses.profiles.refresh("opencode").catch(() => undefined)
    return result
  }
  methods.handle("mako:model-connections", () => connections.snapshot())
  methods.handle("mako:model-connection-check", (input: ModelConnectionCheckInput) => connections.check(input))
  methods.handle("mako:model-connection-add", async (input: ModelConnectionInput) => changed(await connections.add(input)))
  methods.handle("mako:model-connection-enable", async (id: string, enabled: boolean) => changed(await connections.setEnabled(id, enabled)))
  methods.handle("mako:model-connection-remove", async (id: string) => changed(await connections.remove(id)))
  methods.handle("mako:model-connection-test", (id: string) => connections.test(id))
  methods.handle("mako:model-connection-local", () => connections.detectLocal())

  // A window paints what is held and this starts no discovery: all six ran at
  // every window's start, with the picker closed. A harness is asked when the
  // picker opens (`mako:harness-tuning` with `force`); its answer arrives as
  // its own event, so the slowest CLI never hides the rest.
  methods.handle("mako:harness-profiles", (force?: boolean) => force === true ? harnesses.profiles.all(true) : harnesses.profiles.snapshots())
  methods.handle("mako:harness-availability", () => {
    const available = new Set(harnesses.installed())
    return Object.fromEntries(
      host.profiles.list().map((profile) => [profile.provider, available.has(profile.provider)])
    )
  })
  // What is known answers at once; a reading that is due runs behind it and
  // arrives as `runtime-updates`. `refresh` re-reads everything, registry
  // included, and answers with that reading.
  methods.handle("mako:harness-updates", (refresh?: boolean) => harnesses.updates.read(refresh === true))
  methods.handle("mako:harness-update", (provider: string) => harnesses.updates.update(provider))
  methods.handle("mako:harness-remove-download", (provider: string, version: string) => harnesses.updates.removeDownload(provider, version))
  methods.handle("mako:harness-reinstall-download", (provider: string) => harnesses.updates.install(provider, true))
  methods.handle("mako:harness-install", (provider: string) => harnesses.updates.install(provider))
  methods.handle("mako:harness-descriptors", () => harnesses.descriptors())
  methods.handle("mako:harness-tuning", async (harness: string, cwd?: string, force?: boolean, account?: string) =>
    harnesses.profiles.get(harness, force, cwd ?? (await workspace()), account)
  )
  // Asked by another of the person's devices before it starts a Thread here: what its harness and model chip offers.
  methods.handle("mako:place-harnesses", (): Promise<PlaceHarnesses> => readPlaceHarnesses(harnesses, !cloudMachine))
  // Asked by another of the person's devices whose start or move here waits on a harness that isn't signed in here: its
  // own sign-in, run here, its page and code handed to that device's person (`contracts/place-sign-in.ts`).
  const placeSignIns = new PlaceSignIns({
    logins: { start: (harness, renew) => logins.start(harness, renew), wait: (id) => logins.wait(id), submitCode: (id, code) => logins.submitCode(id, code), cancel: (id) => logins.cancel(id) },
    accounts: { catalog: () => accounts.catalog(), select: (harness, name) => accounts.select(harness, name) },
    refresh: async (harness) => {
      await harnesses.profiles.refresh(harness)
    },
    cloudMachine,
  })
  methods.handle("mako:place-sign-in", (input: PlaceSignInInput): Promise<PlaceSignInStarted | null> => placeSignIns.act(PlaceSignInInputSchema.parse(input)))
  methods.handle("mako:place-sign-in-wait", (input: PlaceSignInWait): Promise<PlaceSignInWaited> => placeSignIns.wait(PlaceSignInWaitSchema.parse(input)))
}

/**
 * This device's harnesses as another of the person's devices weighs them (`placeHarnesses`): what `mako:place-harnesses`
 * answers, and what a Thread arriving here is held to before anything is released (`DeviceArrivals.ready`), so both say
 * a harness is ready by one rule.
 */
export async function readPlaceHarnesses(harnesses: Harnesses, signsIn: boolean): Promise<PlaceHarnesses> {
  const { host } = harnesses
  const [updates, profiles, accounts] = await Promise.all([harnesses.updates.read(false), harnesses.profiles.snapshots(), harnesses.accounts.catalog()])
  return placeHarnesses({ harnesses: host.profiles.list().map((loader) => loader.provider), updates, profiles, accounts, signsIn,
    resumesElsewhere: (harness) => resumesElsewhere(host.liveDrivers.get(harness)) })
}

export { outlivedProcess, ProviderProcessOutlivedError } from "./provider-process.js"
export { declareDeviceHarnessMethods, type DeviceCall } from "./place-harnesses.js"
