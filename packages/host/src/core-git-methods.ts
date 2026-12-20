import { ThreadIdSchema } from "./contracts/thread-identity.js"
import { OneShotRoutes, type HelperOrigin } from "./harnesses/index.js"
import { CloudCarriedFiles, type AgentHost, declareSetupMethods, SetupViews, PullChecks } from "./workspaces/index.js"
import { HelperRuns, helperRunsRoot, describeThisDevice } from "./usage/index.js"
import { declareHarnessMethods, PreferenceStore, harnessLabel } from "./harnesses/index.js"
import type { HostEvent } from "./contracts/host-events-boot.js"
import { ThreadTitler, type ThreadStore } from "./threads/index.js"
import { declareCloudControlPreviewMethods, CloudConversations, type Conversations } from "./conversations/index.js"
import { declareGitMethods, UtilityRunWhen } from "./git/index.js"
import { declareMediaMethods, TurnMedia } from "./media/index.js"
import { localWords } from "@mako/protocol/computer-words"
import type { CoreShell, LateParts } from "./core-parts.js"
import type { Git } from "@mako/git"
import type { Harnesses, ProviderHost } from "./harnesses/index.js"
import type { HostEnvironment } from "./base/host-environment.js"
import type { HostMethods } from "./transport/index.js"
import type { HostSecretStore } from "./base/host-secrets.js"
import type { ThreadCatalog, Threads } from "./threads/index.js"
import type { Workspaces } from "./workspaces/index.js"

/** What the media, Git, title, harness and setup methods read of the core. */
interface GitMethodsParts {
  methods: HostMethods
  turnMedia: TurnMedia
  environment: HostEnvironment
  workspaces: Workspaces
  threads: Threads
  pullChecks: PullChecks | undefined
  withHost: <T>(run: (host: AgentHost) => T | Promise<T>) => Promise<T>
  git: Git
  secrets: HostSecretStore
  shell: CoreShell
  late: LateParts
  preferences: PreferenceStore
  store: ThreadStore | null
  fixtureDesk: boolean
  live: Conversations["live"]
  catalog: ThreadCatalog
  oneShotRoutes: OneShotRoutes
  helperOrigin: (conversation: string) => HelperOrigin | undefined
  emit: (event: HostEvent, client?: string) => void
  harnesses: Harnesses
  workspace: () => Promise<string>
  cloudMachine: boolean
  carriedFiles: CloudCarriedFiles | undefined
  providerHost: ProviderHost
  cloudConversations: CloudConversations | undefined
}

/**
 * Methods that open once the conversations' tools are ready: turn media, Git and the utility models it opens, Thread
 * titles from their first exchange, harnesses, a project's setup, and a cloud Thread's control previews.
 */
export function declareGitAndSetupMethods({ methods, turnMedia, environment, workspaces, threads, pullChecks, withHost, git, secrets, shell, late, preferences, store, fixtureDesk, live, catalog, oneShotRoutes, helperOrigin, emit, harnesses, workspace, cloudMachine, carriedFiles, providerHost, cloudConversations }: GitMethodsParts) {
  declareMediaMethods(methods, turnMedia)
  const helperRuns = new HelperRuns(helperRunsRoot(environment.dataRoot))
  const utilityWork = declareGitMethods(methods, {
    worktrees: workspaces.worktrees,
    ...(threads.store && { issueThreads: (repository: string, number: number) => threads.store?.issueThreads(repository, number) ?? [] }),
    ...(pullChecks && { fixingPulls: () => pullChecks.fixing() }),
    withHost,
    git,
    environment,
    secrets,
    recordHelperRun: helperRuns.record,
    person: shell.machineGitHubPerson,
    accountGitHub: async () => (await late.cloud?.githubTokenForDevice?.()) ?? null,
    connectAccountGitHub: async (token) => {
      const connect = late.cloud?.connectGitHub
      if (!connect) throw new Error(localWords("This Mac isn't signed in to Mako Cloud"))
      return connect(token)
    },
    harnessOrder: {
      read: () => preferences.value("harnessOrder"),
      owner: () => preferences.owner,
      save: async (order) => void (await preferences.set("harnessOrder", order === null ? null : [...order])),
      offer: (order, at) => preferences.offer("harnessOrder", order === undefined ? undefined : [...order], at),
    },
  })
  late.runWhen = new UtilityRunWhen(utilityWork)
  late.utility = utilityWork
  late.recordHelperRun = helperRuns.record
  // A fixture desk's store is read-only and its Threads aren't the person's, so it titles none.
  if (store && !fixtureDesk) {
    // The title its harness's own record gives the conversation's session: by the path its listing names, else (one
    // just read in, whose session hasn't said its path yet) by the session it's bound to.
    const conversationTitle = (id: string) => {
      const bound = live.nativeIds(id)[0]
      const path = live.listedOne(id)?.session.nativePath ?? (bound && catalog.nativePath({ harness: bound.provider, nativeId: bound.nativeId }))
      return path ? catalog.ref(path)?.title : undefined
    }
    late.titles = new ThreadTitler({
      store,
      enabled: () => utilityWork.namesThreads(),
      model: (onUsage, conversation) => oneShotRoutes.model(onUsage, helperOrigin(conversation)),
      named: (conversation, title) => void live.nameSession(conversation, title),
      held: (id) => live.held(id),
      nativeTitle: conversationTitle,
      sourceTitle: (thread) => {
        const origin = store.threadOrigin(ThreadIdSchema.parse(thread))
        if (!origin || origin.gone) return undefined
        // The name its row shows: its own, else its first conversation's, as the rail reads it.
        const first = store.thread(origin.from)?.sessions[0]
        const conversation = first ? store.conversationsOf(first)[0] : undefined
        return store.titleEntry(origin.from)?.title ?? (conversation ? conversationTitle(conversation) : undefined) ?? origin.fromTitle
      },
      firstRequest: (id) => {
        const request = live.firstRequest(id)
        const cwd = live.listedOne(id)?.session.cwd
        return request && { request, ...(cwd && { cwd }) }
      },
      emit: (titles) => emit({ type: "thread-titles", titles }),
      record: helperRuns.record,
    })
    // Threads the split made before they were named apart: once the catalog has every row's title, each that still
    // reads like the Thread it came from is named from its own first message. Done once a start, after which the job
    // ends rather than wake the host every minute for nothing; new ones are named as their turns end.
    const retitled = shell.jobs.every("name Threads that read like the one they came from", 60_000, async () => {
      if (!catalog.ready()) return
      await catalog.railPlaced()
      retitled()
      await late.titles?.retitleDerived(store.derivedUntitled())
    }, { firstAfterMs: 30_000 })
  }
  declareHarnessMethods(methods, { harnesses, workspace, emit, cloudMachine })
  declareSetupMethods(
    methods,
    new SetupViews({
      recipe: async (folder) => late.movers?.appTools?.desk.setup(folder),
      ...(carriedFiles && {
        carried: {
          view: (folder) => carriedFiles.view(folder),
          decide: (folder, allowed) => carriedFiles.decide(folder, allowed ? "allowed" : "declined"),
          keep: (folder, path, keep) => carriedFiles.keep(folder, path, keep),
        },
      }),
      cloudSignIns: {
        state: async () => late.cloud?.signIns?.(),
        share: async (sharing) => {
          await methods.invoke("mako:cloud-sign-ins-share", [sharing])
        },
      },
      accounts: () => harnesses.accounts.catalog(),
      keys: () => providerHost.modelConnections.snapshot(),
      device: async () => ({ id: await late.cloud?.deviceId().catch(() => undefined), name: (await describeThisDevice(environment.version)).name }),
      label: (harness) => harnessLabel(providerHost, harness),
      borrowing: {
        local: async () => {
          const checkouts = workspaces.worktrees?.borrowing.borrowing
          const saved = fixtureDesk ? undefined : await secrets.borrowing()
          return [checkouts, saved].filter((broker) => broker !== undefined)
        },
        account: {
          snapshot: async (since) => (await late.cloud?.borrow?.snapshot(since)) ?? null,
          answer: async (ask, answer) => {
            if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
            const decided = await late.cloud.borrow.answer(ask, answer)
            // The person's yes to a session this Mac serves: it's served from now, before the link says so.
            if (decided && "lease" in decided) await late.lending?.lent(decided.lease)
          },
          revoke: async (grant) => {
            if (!late.cloud?.borrow) throw new Error(localWords("This Mac isn't signed in to Mako."))
            await late.cloud.borrow.revoke(grant)
          },
        },
        secretVersion: (kind, name) => (fixtureDesk ? Promise.resolve(undefined) : secrets.secretVersion(kind, name)),
        asker: (thread) => {
          const parsed = ThreadIdSchema.safeParse(thread)
          const title = parsed.success ? threads.store?.thread(parsed.data)?.title : undefined
          return title ? { thread, title, fin: false } : undefined
        },
      },
    })
  )
  declareCloudControlPreviewMethods(methods, () => cloudConversations?.controlPreviews)
}
