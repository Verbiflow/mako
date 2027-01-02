import { physicalFootprints } from "./base/process-footprint.js"
import { RunLogs, RunLogStore, cloudFinLimits } from "./conversations/index.js"
import { stat } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import type { GlobalInstructionFile } from "./contracts/cloud-global-instructions.js"
import { join, resolve } from "node:path"
import { hostLog, hostWarn } from "./base/host-log.js"
import { detachedSecrets } from "./base/host-secrets.js"
import { MediaRenditions, OwnedFiles, readSignedFile, BuildSlots, freeMemory, placeGlobalInstructions } from "./workspaces/index.js"
import { withHostClient } from "./base/host-client.js"
import { ProviderChildren } from "./base/provider-children.js"
import { watchNetwork } from "./base/network-watch.js"
import { linkAdvertisement } from "./base/advertiser.js"
import { LentHere } from "./base/lent.js"
import { operationWords } from "@mako/protocol/borrow-words"
import { declareCloudAccountMethods, type MachineGatewayLink, readProcessTable, Lending, LEND_BEAT_MS, readMacBanners } from "./usage/index.js"
import { liveToolEffects, MachineRules, CloudSignInSync, AccessChoiceStore, PreferenceStore, FinDefaultsStore, declareFinDefaultMethods } from "./harnesses/index.js"
import { memoryPressure } from "./base/machine-load.js"
import { onMac } from "./base/platform.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import type { Control } from "./control/index.js"
import { controlVideoMedia, servedScreens } from "./control/load.js"
import { FinCapacity, FinCostModel, FinCostSampler, BuildLane, MemoryHold, buildBytes, treeBytes, memoryKept, MacCapacity, finSlots, sleepWatchHelper, SessionPublisher } from "./conversations/index.js"
import { retireLegacyMcpServers, type LegacyMcpOutcome, SkillAccount, RulesAccount, accountRulesRoot, McpListAccount, followedServers } from "./tools/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { DeviceTrustParts } from "./control/load.js"
import type { Domain } from "./base/host-domains.js"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostConfig } from "./host-config.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { HostTelemetry } from "./usage/index.js"
import type { MachineCapability } from "./base/machine.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Tools } from "./tools/index.js"

/**
 * This device's direct routes as its environment sets them: off, or on the addresses a proof names, or its own; and
 * the port a proof says its local route is on, where the proof carries the route through a link it can cut.
 */
function directRoutesOf(env: NodeJS.ProcessEnv) {
  const named = env.MAKO_DIRECT_ADDRESSES?.split(",").map((address) => address.trim()).filter(Boolean)
  const saidPort = Number(env.MAKO_DIRECT_SAID_PORT)
  return { off: env.MAKO_DIRECT_ROUTES === "0", ...(named?.length && { addresses: () => named }), ...(Number.isInteger(saidPort) && saidPort > 0 && { saidPort }) }
}
/** Whether this process's home is the one its user's account has, not one a test or a proof made for it. */
function inPersonsHome(): boolean {
  try {
    return resolve(homedir()) === resolve(userInfo().homedir)
  } catch {
    return true
  }
}

/** What the person's account, their rules and Fin settings read of the core. */
interface AccountParts {
  config: HostConfig
  machineLink: () => MachineGatewayLink | null
  accountProject: (folder: string) => Promise<string | undefined>
  late: LateParts
  preferences: PreferenceStore
  environment: HostEnvironment
  tools: Tools
  shell: CoreShell
  preferenceListeners: Set<() => void>
  accountProjects: (folder: string) => Promise<string[]>
  providerHost: ProviderHost
  children: ProviderChildren
  fixtureDesk: boolean
  control: Domain<Control>
  methods: HostMethods
  threads: Threads
  emit: (event: HostEvent, client?: string) => void
  deviceTrust: DeviceTrustParts | undefined
  ownCapabilities: () => { capability: string; version?: string; attributes?: Record<string, string> }[]
  accessChoices: AccessChoiceStore
  sessions: SessionPublisher
  renditions: MediaRenditions
  owned: OwnedFiles
  secrets: HostSecretStore
  machine: MachineCapability
  telemetry: HostTelemetry
  harnesses: Harnesses
  catalog: ThreadCatalog
  trace: (stage: string) => void
}

/**
 * The person's account as this host follows it: their rules, skills and MCP list (a cloud machine's read-only), project
 * trust, Fin defaults and capacity, what this Mac lends, build slots, the public API's run logs, the cloud account's
 * methods (`declareCloudAccountMethods`), and the catalog's start once the account is known.
 */
export async function openAccount({ config, machineLink, accountProject, late, preferences, environment, tools, shell, preferenceListeners, accountProjects, providerHost, children, fixtureDesk, control, methods, threads, emit, deviceTrust, ownCapabilities, accessChoices, sessions, renditions, owned, secrets, machine, telemetry, harnesses, catalog, trace }: AccountParts) {
  // A cloud machine writes the person's instruction files under its home: those a move or a Fin carried, and the
  // account's copy its rules read names, whichever it heard of later (`homePlacedAt`, this machine's clock).
  let homePlacedAt = 0
  const placeHome = async (files: readonly GlobalInstructionFile[], at: number) => {
    if (at <= homePlacedAt) return
    homePlacedAt = at
    await placeGlobalInstructions(homedir(), files)
  }
  // A cloud machine reads the person's rules and lessons for each project from their account, never writing them, and
  // with them the person's own instruction files when they keep them there.
  const machineRules = config.machineAgentFd === undefined ? undefined : new MachineRules({
    link: machineLink,
    home: (home) => placeHome(home.files, home.at),
    projectOf: accountProject,
  })
  // A cloud machine takes the trust the person gave on any device, and keeps the one given on its card.
  if (machineRules) late.projectTrust = {
    trusted: (folder, harness) => machineRules.trusted(folder, harness),
    keep: (folder, harness) => void machineRules.keepTrust(folder, harness).catch((error: Error) => hostWarn("apexes", "the person's trust wasn't kept in the account; this machine keeps it", { harness, error: error.message })),
  }
  /** One look of the skills' account follow: what a new skill of the person's needs to reach every harness (`SkillTool`). */
  let followSkills: (() => Promise<void>) | undefined
  let bindMcp: ((current?: () => PreferenceStore) => void) | undefined
  /** The account's rules look (`RulesAccount`), and how an edit here asks for it soon. */
  let rulesAccount: RulesAccount | undefined
  let rulesEdited: (() => void) | undefined
  /** Hears the account say its rules or skills changed (`rules-changed`, `skills-changed`), or that it may have unsaid. */
  const followedChanged = new Set<(what: "rules" | "skills", revision?: number) => void>()
  let refreshMcp = () => preferences.syncForMove()
  const rulesScope = () => config.machineAgentFd === undefined ? late.cloud?.rules?.scope() : undefined
  const rulesRoot = () => accountRulesRoot(environment.userRoot, rulesScope())
  // A cloud machine serves the servers on its person's account list as a Mac does, read-only: definitions only, their
  // values and sign-ins staying on the person's devices.
  if (config.machineAgentFd !== undefined && tools.mcpList) tools.mcpList.followed = () => followedServers(preferences.value("mcp.list"), homedir())
  if (config.machineAgentFd === undefined) {
    const listed = tools.mcpList
    if (listed) {
      let listAccount: McpListAccount | undefined
      let retireLegacy: (() => Promise<LegacyMcpOutcome>) | undefined
      bindMcp = (current) => {
        listAccount = McpListAccount.bind(listed, current && {
          owner: current().owner,
          read: () => current().value("mcp.list") ?? {},
          write: (list) => current().setAndConfirm("mcp.list", list),
          home: homedir(),
        })
        // The account's older list, served to every device until 2026-12-18, is cleared once and its copies here that
        // can't run here are removed (`retireLegacyMcpServers`).
        retireLegacy = current && (() => retireLegacyMcpServers({
          read: () => current().value("mcp.servers"),
          clear: async () => {
            await current().set("mcp.servers", null)
            return current().value("mcp.servers") === undefined
          },
          authoring: tools.authoring,
          home: homedir(),
          file: join(environment.userRoot, "preferences", current().owner, "mcp-servers-retired.json"),
          oldFile: join(environment.userRoot, "mcp-account.json"),
        }))
      }
      const listChanged = shell.jobs.demand("Mako's MCP list changed here")
      const followList = async () => {
        listChanged.set(false)
        await listAccount?.follow()
      }
      shell.jobs.every("retire the account's older MCP list", 60 * 60_000, async () => void (await retireLegacy?.()), { firstAfterMs: 30_000 })
      refreshMcp = async () => {
        if (!listAccount) throw new Error("Couldn’t refresh MCP definitions.")
        await listAccount.followForMove(() => preferences.syncForMove())
      }
      listed.changed = () => listChanged.set(true)
      // Another device's edit arrives as the account's `preferences-changed`: this list takes it now, not at the next look.
      let listHeardAt = preferences.editedAt("mcp.list")
      preferenceListeners.add(() => {
        const at = preferences.editedAt("mcp.list")
        if (at === listHeardAt) return
        listHeardAt = at
        listChanged.set(true)
      })
      shell.jobs.every("follow the account's MCP list soon", 5_000, followList, { needs: [listChanged] })
      shell.jobs.every("follow the account's MCP list", 10 * 60_000, followList, { firstAfterMs: 100_000 })
    }
    // The skills that carry no secret follow the account the same way, their files kept once by their SHA-256.
    const skillAccount = new SkillAccount({
      store: {
        list: async () => late.cloud?.skills?.list(),
        write: async (skills, expected) => (await late.cloud?.skills?.write(skills, expected)) ?? false,
        put: async (sha256, bytes) => void (await late.cloud?.skills?.put(sha256, bytes)),
        get: async (sha256) => {
          const store = late.cloud?.skills
          if (!store) throw new Error("This device isn't signed in to Mako")
          return store.get(sha256)
        },
      },
      sync: tools.skillSync,
      discover: () => tools.skills.discover(homedir()),
      agentsRoot: join(homedir(), ".agents", "skills"),
      file: join(environment.userRoot, "skill-account.json"),
      owner: () => {
        const scope = late.cloud?.rules?.scope()
        return scope && `${scope.cloud} ${scope.account}`
      },
    })
    const lookSkills = async (why: string) => {
      await skillAccount.follow(await tools.skills.discover(homedir()), why)
      // What the follow installed is read at the next note, as a skill written by hand is by then.
      tools.skillSnapshots.changed()
    }
    followSkills = () => lookSkills("edit")
    // As rules: on the account's word, and every ten minutes in case a word was missed.
    let skillsWhy = "poll"
    const skillsSoon = shell.jobs.demand("the account's skills changed")
    followedChanged.add((what, revision) => {
      if (what !== "skills" || !skillAccount.stale(revision)) return
      skillsWhy = revision === undefined ? "linked" : "event"
      skillsSoon.set(true)
    })
    shell.jobs.every("follow the account's skills soon", 3_000, async () => {
      skillsSoon.set(false)
      const why = skillsWhy
      skillsWhy = "poll"
      await lookSkills(why)
    }, { needs: [skillsSoon] })
    shell.jobs.every("follow the account's skills", 10 * 60_000, () => lookSkills("poll"), { firstAfterMs: 120_000 })
    // The person's rules and the lessons agents saved follow it too, each project by its portable identity, the one the
    // rail groups by (`accountProject`), read from files and never a Git process a folder.
    const rules = new RulesAccount({
      scope: rulesScope,
      store: {
        read: async () => late.cloud?.rules?.read(),
        write: async (written) => {
          const store = late.cloud?.rules
          if (!store) throw new Error("This device isn't signed in to Mako")
          return store.write(written)
        },
      },
      rules: {
        read: () => late.conversations?.apexes?.personRulesFile(),
        change: (change) => late.conversations?.apexes?.changePersonRules(change),
        folders: () => late.conversations?.apexes?.ruleFolders() ?? [],
      },
      projectOf: accountProject,
      earlierOf: async (folder) => (await accountProjects(folder)).slice(1),
      trusted: (folder) => providerHost.liveDrivers.list().flatMap((driver) => (driver.projectTrusted?.(folder) ? [driver.provider] : [])),
      file: join(environment.userRoot, "rules-account.json"),
      legacy: join(environment.userRoot, "rule-layers.json"),
    })
    rulesAccount = rules
    late.projectTrust = {
      trusted: async () => undefined,
      keep: (folder, harness) => void rules.keepTrust(folder, harness).catch((error: Error) =>
        hostWarn("apexes", "the person's trust wasn't kept in the account yet", { harness, error: error.message })),
    }
    // A look runs when the account says its rules changed, a few seconds after an edit here, and every ten minutes in
    // case an event was missed (a cloud that doesn't say them, a link that was down).
    let rulesWhy = "poll"
    const rulesSoon = shell.jobs.demand("the person's rules changed")
    const followRules = (why: string) => {
      rulesWhy = why
      rulesSoon.set(true)
    }
    rulesEdited = () => followRules("edit")
    followedChanged.add((what, revision) => {
      if (what === "rules" && rules.stale(revision)) followRules(revision === undefined ? "linked" : "event")
    })
    shell.jobs.every("follow the account's rules soon", 3_000, async () => {
      rulesSoon.set(false)
      const why = rulesWhy
      rulesWhy = "poll"
      await rules.follow(why)
    }, { needs: [rulesSoon] })
    shell.jobs.every("follow the account's rules", 10 * 60_000, async () => void (await rules.follow()), { firstAfterMs: 150_000 })
  }
  // What the person's Fins run on, by harness, and what they use there themselves: read by every window and the web
  // app. What follows the account comes from it; this device's last-used models stay here.
  const finDefaults = new FinDefaultsStore(join(environment.userRoot, "fin-defaults.json"), preferences)
  // How many Fins this device runs at once: from its hardware, what a Fin costs here and what's left now.
  const finCapacity = new FinCapacity({
    read: (() => { const mac = new MacCapacity(); return () => mac.read() })(),
    costs: new FinCostModel(join(environment.userRoot, "fin-cost.json")),
    sampler: new FinCostSampler({ table: readProcessTable, owned: () => children.processes().map(({ pid, owner }) => ({ pid, owner })), footprints: physicalFootprints }),
    ...(finSlots() !== undefined && { fixed: finSlots()! }),
  })
  // What this Mac runs for another place's Threads under borrowing's leases: each holds one of its Fins' places.
  const lent = new LentHere()
  lent.subscribe(() => {
    late.conversations?.agents?.capacityChanged()
    late.advertiser?.roomChanged()
    // A lease served or ended starts or ends work this Mac stays awake for.
    void late.keepAwake?.refresh()
    late.recountWork?.()
  })
  // The sessions this Mac lends as their source: asks it can answer itself, each lease the broker issues it, beats
  // for them on its runtime link, and every way one ends. A cloud machine and a fixture desk lend nothing.
  const lending = config.machineAgentFd === undefined && !fixtureDesk
    ? new Lending({
        device: async () => late.cloud?.deviceId().catch(() => undefined),
        answer: async (ask, answer) => late.cloud?.borrow?.answer(ask, answer),
        leases: async () => (await late.cloud?.borrow?.leases()) ?? null,
        serve: async (ask) => {
          if (ask.resource.kind !== "operation" || ask.ref !== "ios-simulator") return { answer: "unavailable", reason: "not-found" }
          // Only a Mac runs iOS simulators: elsewhere the answer is no without control to read it from.
          if (!onMac()) return { answer: "unavailable", reason: "not-found" }
          const listed = await (await control.load("a simulator asked of this Mac")).simulators.list({ kind: "person" })
          const here = "refused" in listed ? undefined : listed.hosts.find((host) => host.kind === "local")
          return here?.platforms.ios.ready ? { answer: "yes", version: "ready" } : { answer: "unavailable", reason: "not-found" }
        },
        beat: (lease, progress, streams) => late.cloud?.beat?.(lease, progress, streams) ?? false,
        streams: (lease) => (lease.resource.ref === "ios-simulator" ? [{ name: "screen", kind: "video" }] : []),
        lent,
        upload: async (lease, file, name) => {
          if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
          return late.cloud.borrow.artifact(lease, name, file, (await stat(file)).size)
        },
        words: (lease) => ({ what: operationWords(lease.resource.ref), for: lease.borrower.place.kind === "machine" ? "a cloud Thread" : "a Thread on another device" }),
        // A claim is made under a lease by control, loaded: without it there is none to let go.
        ended: (lease) => control.current()?.simulators.releaseLease(lease.id),
        log: (message, fields) => hostLog("borrowing", message, fields),
      })
    : undefined
  late.lending = lending
  // Beats only while it serves a lease: with nothing lent there's nothing to keep alive.
  const lendsNow = shell.jobs.demand(localWords("this Mac lends something"))
  lent.subscribe(() => lendsNow.set(lent.count() > 0))
  if (lending) shell.jobs.every(localWords("beat for what this Mac lends"), LEND_BEAT_MS, () => lending.beat(), { needs: [lendsNow] })
  declareFinDefaultMethods(methods, finDefaults, () => {
    const reading = finCapacity.reading()
    return lent.count() ? { ...reading, lent: lent.words() } : reading
  }, () => cloudFinLimits(late.cloud?.heldCloudFinLimits?.()), config.machineAgentFd === undefined)
  // Every check run holds one of the builds capacity keeps room for, and the rest wait their turn.
  const buildSlots = new BuildSlots(() => finCapacity.builds())
  finCapacity.subscribe(() => buildSlots.changed())
  // A build an agent starts from its shell takes a slot at its call's gate (`BuildLane`): at once while memory has
  // room for it beside the running builds, the app checks' among them, else once a slot frees or its bound passes.
  const buildLane = new BuildLane({
    room: async (holders) => {
      const [memory, rows] = await Promise.all([freeMemory(), holders.length ? readProcessTable().catch(() => []) : []])
      const used = buildBytes(rows, children.processes(), holders.map((held) => held.conversation))
      const machine = finCapacity.buildReading()
      const checks = buildSlots.reading().holders.length
      return {
        ...memory && { freeBytes: memory.freeBytes },
        peakBytes: machine.peakBytes,
        leaveBytes: memoryKept(memory?.totalBytes ?? machine.totalBytes),
        pressed: machine.pressed,
        slots: machine.slots,
        running: [...holders.map((held) => ({ usedBytes: used.get(held.conversation) ?? 0 })), ...Array.from({ length: checks }, () => ({}))],
      }
    },
    others: () => buildSlots.reading().holders.length,
    waits: (conversationId, wait) => emit({ type: "build-wait", conversationId, wait: wait ?? null }),
  })
  // In front of it, whatever a command is called: while the machine is out of memory and an agent's processes hold a
  // good part of it, nothing heavy joins them. The process table is read only then.
  late.builds = new MemoryHold({
    lane: buildLane,
    look: async () => {
      const critical = await memoryPressure() === "critical"
      return { critical, held: critical ? treeBytes(await readProcessTable(), children.processes()) : new Map() }
    },
    waits: (conversationId, wait) => emit({ type: "build-wait", conversationId, wait: wait ?? null }),
    log: (message, fields) => hostLog("memory", message, fields),
  })
  // A build call's end as its stream shows it frees its slot, for a harness whose hooks don't say after a call (Codex).
  // One started in the background holds its memory on, which the next look at free memory reads.
  const unfollowBuilds = liveToolEffects.subscribe(({ conversation, call }) => {
    for (const effect of call.effects) if (effect.kind === "command" && !effect.background) buildLane.ended(conversation, effect.command)
  })
  // A device's own host writes its API runs' events into their logs in the account; a cloud machine's Thread hears all
  // of its events anyway, and a fixture desk runs none.
  const runLogStore = fixtureDesk || config.machineAgentFd !== undefined ? undefined : new RunLogStore(join(environment.dataRoot, "cloud", "run-logs"))
  if (runLogStore) {
    late.runLogs = new RunLogs(runLogStore, {
      threadOf: (conversation) => threads.store?.journalPlacement(conversation)?.thread,
      ancestors: (thread) => threads.store?.ancestors(thread) ?? [],
      emit: (log, event, correlationId, compact) => late.cloud?.runLogEmit?.(log, event, correlationId, compact) ?? false,
      release: (log) => late.cloud?.runLogRelease?.(log) ?? false,
    })
    shell.jobs.every("let go of idle API run logs", 60_000, () => late.runLogs?.sweep())
  }
  let preferencesReady = false
  const announceFinDefaults = () => {
    const reading = finCapacity.reading()
    emit({ type: "fin-defaults", reading: { ...finDefaults.reading(), capacity: lent.count() ? { ...reading, lent: lent.words() } : reading, cloud: cloudFinLimits(late.cloud?.heldCloudFinLimits?.()) } })
    late.conversations?.agents?.capacityChanged()
  }
  late.cloud = declareCloudAccountMethods(methods, {
    ...(runLogStore && { runLogs: { numbers: runLogStore, owed: runLogStore, held: () => runLogStore.held() } }),
    deviceTrust: () => deviceTrust?.trust,
    // A device's own host is reached directly on its network and tailnet; a fixture desk's and a cloud machine's never
    // are. `MAKO_DIRECT_ROUTES=0` turns them off; `MAKO_DIRECT_ADDRESSES` names the addresses a proof's hosts listen on
    // (loopback), so two hosts on one Mac reach each other without the firewall asking about a development build.
    ...(config.machineAgentFd === undefined && !fixtureDesk && {
      directRoutes: directRoutesOf(process.env),
      watchNetwork: (changed, signal) => watchNetwork(() => sleepWatchHelper(environment), changed, signal),
    }),
    // A machine this Mac set up over SSH leaves with its device: Mako comes off it too (`MachineSetups.uninstall`).
    peerRemoved: (deviceId) => late.cloudConversations?.revoked(deviceId),
    removed: (deviceId) => void late.machineSetups?.uninstall(deviceId).catch(() => undefined),
    liveVersions: () => late.deviceFollow?.versions(),
    deviceQuiet: (deviceId) => late.cloudConversations?.deviceQuietSince(deviceId) !== undefined,
    banners: () => readMacBanners(environment),
    watched: shell.subscribed,
    // A phone or another Mac watching a preview here gets live video of it, as a cloud machine's clients do.
    media: controlVideoMedia(() => control.current()?.previews),
    // Another of the person's desktops watching this one's screen, and sending it pointer and keys (`ScreenViews`).
    ...(config.machineAgentFd === undefined && !fixtureDesk && { screenViews: servedScreens({ trust: () => deviceTrust?.trust }) }),
    waitingForAccount: () => late.cloudConversations?.waitingForAccount() === true || late.awayNotes?.any() === true,
    finLimitsChanged: announceFinDefaults,
    projectReadChanged: () => late.projectSync?.recent.signerChanged(),
    ...(lending && {
      lending: {
        // Each link is told again as it enrols, and with what's lent that this host takes its Fins' notices from the account.
        advertisement: () => {
          const current = late.advertiser?.current()
          return current && linkAdvertisement(current, ownCapabilities())
        },
        frames: {
          asked: (ask) => void lending.asked(ask),
          lent: (lease) => void lending.lent(lease),
          ended: (lease, why) => lending.ended(lease, why),
        },
        enrolled: () => void lending.sync(),
      },
    }),
    accessChoices: {
      heard: (answer) => void late.cloud?.id().then((account) => account && accessChoices.heard({ account, ...answer }), () => undefined),
      again: () => void accessChoices.sync(),
    },
    preferences: config.machineAgentFd === undefined ? {
      bind: (account) => {
        preferences.bind(account)
        bindMcp?.(preferences.bound())
        if (account && preferencesReady) void preferences.sync()
      },
      linked: () => preferences.linked(),
      heard: (answer) => preferences.heard(answer, false),
      again: () => void preferences.sync(),
    } : undefined,
    sessions,
    signedFiles: (request) => withHostClient("gateway:files", () => readSignedFile(request, renditions, owned)),
    jobs: shell.jobs,
    environment,
    secrets: fixtureDesk ? detachedSecrets() : secrets,
    machine,
    emit,
    fixture: fixtureDesk,
    signedIn: () => void telemetry.signedIn(),
    signedOut: () => telemetry.signedOut(),
    request: (call) => telemetry.cloudRequest(call),
    answer: (body) => telemetry.cloudAnswer(body),
    // A host isolated from the person's Mako (a test's, a proof's) that still runs in their own home would read their
    // harnesses' sign-ins, the Keychain's among them, to send to an account that isn't theirs: it shares none. One in
    // a home of its own (`scratchHostHome`) reads only that home's.
    harnessSignIns:
      fixtureDesk || config.machineAgentFd !== undefined || (environment.isolated && inPersonsHome())
        ? undefined
        : (options) => {
            const sync = new CloudSignInSync({
              ...options,
              accounts: providerHost.accounts,
              capabilities: providerHost.accountCapabilities,
              // Read behind whatever is starting, once it's idle (`HarnessProfiles.refresh`).
              arrived: (harness) => void harnesses.profiles.refresh(harness).catch(() => undefined),
            })
            late.renewAccounts = providerHost.accounts.renewals.watch(shell.jobs)
            late.signInsInStep = () => sync.inStep()
            return sync
          },
  })
  // Reading this Mac's sessions needs neither the saved account nor the conversation journals.
  // Start once the catalog listeners are in place so both reads overlap the reader's startup.
  catalog.start()
  trace("catalog starting")
  // What this Mac chose while it wasn't heard goes to the account, and the account's choices come back.
  void accessChoices.sync()
  // The saved credential selects the local cache before any compatibility mirror runs. No network answer is needed.
  if (config.machineAgentFd === undefined) await late.cloud.account?.()
  await rulesAccount?.upgradeJournals()
  finDefaults.offerFromFile()
  // Mako never moves work on at a limit by itself: what an older build left saying it should reads ask, here and there.
  finDefaults.retireContinue()
  preferenceListeners.add(() => { finDefaults.retireContinue(); finDefaults.followAccount(announceFinDefaults) })
  finDefaults.followAccount(() => {})
  preferencesReady = true
  void preferences.sync()
  // A machine hears no account stream: it reads the account's preferences again now and then, and as its link comes up.
  if (config.machineAgentFd !== undefined) shell.jobs.every("read the account's preferences", 5 * 60_000, () => preferences.sync(), { firstAfterMs: 5 * 60_000 })
  return { placeHome, rulesRoot, rulesEdited, rulesAccount, finDefaults, machineRules, finCapacity, lent, buildSlots, buildLane, unfollowBuilds, followedChanged, refreshMcp, followSkills }
}
