import type { CloudHistoryAnswer, CloudHistoryRequest } from "@mako/host/contracts/cloud-history"
import type { DeviceMcpAct, DeviceMcpRow } from "@mako/host/contracts/device-mcp"
import type { MachineSetup, MachineSetupCall, MachineSetupInput } from "@mako/host/contracts/machine-setups"
import type { ManagedShare, OutputShareStart, ShareAudience, ShareListing } from "@mako/protocol/shares"
import type { DeviceFollowState, PlaceUpdate } from "@mako/host/contracts/place-update"
import type { DeviceAccessView } from "@mako/host/contracts/device-access"
import type { DeviceTrustAct, DeviceTrustView } from "@mako/host/contracts/device-trust"
import type { ReadingStatus, SyncFailureView, SyncStatus, SyncTier } from "@mako/host/contracts/sync-status"
import { mockCloudTurnOn } from "./mock-cloud-turn-on"
import type { CloudAccount, CloudBrowserSession, CloudDevice, CloudKeptSignIn, CloudPerson, CloudSignInRow, CloudSignInsState, HostEvent } from "@/lib/types"
import { wakeTrouble, type WakeWaited } from "@mako/protocol/wake"

type CloudSignInHarness = CloudSignInRow["harness"]

/** The fixture account's machines, by what each shows: one online, one quiet for three hours, one whose Mako is behind. */
export const MOCK_MACHINES = {
  online: "b0a1d2c3-4e5f-4a6b-8c7d-0e1f2a3b4c5d",
  quiet: "c1b2e3d4-5f6a-4b7c-9d8e-1f2a3b4c5d6e",
  behind: "d2c3f4e5-6a7b-4c8d-8e9f-2a3b4c5d6e7f",
} as const

/** The mock gh CLI's user, so a mock account signed in with GitHub is the same person. */
export const MOCK_GITHUB_USER_ID = "583231"

/**
 * The Mako account without a cloud: signing in "finishes in the browser"
 * after a moment, and the other devices can be removed, so every state of
 * Settings › Devices & sync can be looked at in `?mock`. `?mock&cloud=signed-in`
 * starts signed in, `cloud=removed` as just removed, `cloud=reused` as signed out for a sign-in used elsewhere, `cloud=offline` with
 * the connection down and `cloud=connecting` still connecting. The account signed in with GitHub, as the mock's gh
 * user; `signin=google` with Google and no GitHub user, and `signin=legacy`
 * before the cloud said either. `invited` gives the account the cloud, and
 * `sharing` has this Mac already sharing its harnesses' sign-ins with it, and `joined` has a machine join the account a moment after the desk opens, and `kept` has the cloud keeping
 * Codex fresh, retrying Grok and needing Claude signed in again. `review=sessions` has three Sessions on this computer
 * for the review (Settings › Devices & sync › Sessions on this computer). Three browsers are signed in to the account's pages,
 * one of them last used from another country; `browsers=none` has none.
 *
 * The account's devices are every state Settings › Devices & sync › Devices draws: this Mac; `build-box`, a Linux machine that's
 * online; `gpu-rig`, one quiet for three hours without a word (off); `nas`, one whose Mako is too old for this build,
 * which this Mac set up over SSH (so its picker row offers Update nas, a setup again); Studio, a Mac seen five hours
 * ago (with `mac-asleep`, its link saying it went to sleep), or with `stale-mac` one that's on and behind on Mako,
 * which updates itself when asked (`deviceUpdate`); and a terminal that joined and never connected.
 */
/** `titleOf`: a conversation's title as the mock desk lists it, which a share is named by. */
export function mockCloudAccount(emit: (event: HostEvent) => void, titleOf: (conversation: string) => string | undefined = () => undefined) {
  const shares = new Map<string, ManagedShare>()
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
  const params = new URLSearchParams(globalThis.location?.search)
  const signIn = params.get("signin")
  const person: CloudPerson = { id: "u1", name: "Ada Lovelace", email: "ada@example.com", image: null, entitlements: params.has("invited") ? ["cloud"] : [] }
  if (signIn !== "legacy") {
    person.signedInWith = signIn === "google" ? "google" : "github"
    person.githubId = signIn === "google" ? null : MOCK_GITHUB_USER_ID
  }
  const thisMac: CloudDevice = {
    id: "d1",
    kind: "desktop",
    name: "Ada's MacBook Pro",
    platform: "macOS 26.0",
    appVersion: "0.4.0",
    enrolledBy: "browser",
    enrolledFrom: { city: "San Francisco", region: "California", country: "US" },
    createdAt: minutesAgo(60 * 24 * 9),
    lastSeenAt: minutesAgo(1),
    // "Accept API runs": off by default on each device that runs Mako's host.
    apiRuns: false,
  }
  const machine = (device: Pick<CloudDevice, "id" | "name" | "platform" | "lastSeenAt"> & Partial<CloudDevice>): CloudDevice => ({
    kind: "runtime",
    appVersion: "0.4.0",
    enrolledBy: "device-code",
    enrolledFrom: { city: "Frankfurt", region: "Hesse", country: "DE" },
    createdAt: minutesAgo(60 * 24 * 6),
    apiRuns: false,
    ...device,
  })
  // What Threads elsewhere did on this Mac, as Settings › Devices lists it: a cloud Thread's command, pull and forward.
  let tools: DeviceMcpRow[] = [{
    id: "review", label: "Checkout flow", thread: "t-1", source: "Studio", server: "issues", tool: "lookup",
    host: "issues.example.com", fields: [{ name: "project", type: "string", value: "shop" }, { name: "id", type: "integer", value: 42 }], variable: [], shared: false,
  }]
  let access: DeviceAccessView = {
    setting: { elsewhere: true },
    recent: [
      { at: minutesAgo(1), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "net-open", what: "127.0.0.1:5173", outcome: "done", ms: 41 },
      { at: minutesAgo(3), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "xfer-manifest", what: "read ~/work/shop/fixtures", outcome: "done", ms: 220, bytes: 1_073_741_824 },
      { at: minutesAgo(4), from: "cloud", via: "c-1", thread: "t-1", label: "Checkout flow", tier: "full", action: "exec", what: "npm run seed -- --token=***", outcome: "done", ms: 1_830 },
      { at: minutesAgo(40), from: "cloud", via: "c-2", thread: "t-2", label: "Docs", tier: "auto", action: "exec", what: "ls ~/Downloads", outcome: "done", approval: "once", ms: 2 },
    ],
  }
  // Device grants on this Mac (`DeviceGrantsPanel`): enforcing, a cloud Thread asking, a machine pairing, grants per device.
  const DAY = 86_400_000
  let trust: DeviceTrustView = {
    available: true,
    actAlways: false,
    allowed: [],
    mode: "enforce",
    // A Mac before macOS 26: its P-256 half in the enclave, its ML-DSA-65 half in the keychain.
    key: { id: "k-this-mac", posture: "secure-enclave", quantum: "keychain", listed: true },
    devices: [
      { id: thisMac.id, name: thisMac.name, listed: true, posture: "secure-enclave", quantum: "keychain", you: true, grants: [
        { id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c01", device: thisMac.id, scope: "thread", label: "Checkout flow", caps: ["run", "files", "ports", "computer"], at: Date.now() - DAY, expires: Date.now() + 6 * DAY, revoked: false, mine: true },
        { id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c02", device: thisMac.id, scope: "apex", label: "Release captain", caps: ["run", "files", "ports", "computer"], at: Date.now() - 2 * DAY, expires: Date.now() + 28 * DAY, revoked: false, mine: true },
      ] },
      { id: MOCK_MACHINES.online, name: "build-box", listed: true, posture: "file", you: false, standing: { since: Date.now() - 3 * DAY, how: "paired" }, grants: [
        { id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c03", device: MOCK_MACHINES.online, scope: "thread", label: "Nightly benchmarks", caps: ["run", "files"], at: Date.now() - 3 * DAY, expires: Date.now() + 4 * DAY, revoked: false, mine: false },
      ] },
      // Paired before this build gave paired devices standing: allowed when it first read the list.
      { id: "d2", name: "Studio", listed: true, posture: "secure-enclave", you: false, standing: { since: Date.now() - DAY, how: "migrated" }, grants: [] },
    ],
    refused: [{ key: "thread:t-old", label: "Scrape the dashboard", why: "revoked", until: Date.now() + 3 * DAY }],
    asks: [
      { id: "ask-1", label: "Docs refresh", from: "cloud", place: "the cloud", needs: "run commands", apex: "Release captain", verified: false, at: Date.now() },
    ],
    pairings: [{ id: "8f0e7c43-58a4-4c43-9a43-1f2b9b0e7c09", role: "trusted", name: "gpu-rig", answered: true, ready: true, tries: 0, expires: Date.now() + 240_000 }],
  }
  const threadsSaid = params.get("threads")
  const threadsLink: Partial<CloudDevice> = threadsSaid === "on" || threadsSaid === "off" ? { link: { up: true, at: minutesAgo(2), quiet: false, threads: threadsSaid } } : {}
  // `?wake`: the account's Macs say how they're woken, this Mac and Studio on one wired network, so Studio, asleep, offers
  // Wake, sent from this Mac; gpu-rig sleeps on a network none of the others is on. `wake=fail`: Studio never answers.
  const wakeSaid = params.get("wake")
  const home = "a1b2c3d4e5f60718"
  const wakeOf = (mac: string, lan: string): Partial<CloudDevice> => (wakeSaid === null ? {} : { wake: { links: [{ mac, medium: "ethernet", lan }], wakes: "on", setup: true, at: Date.now() } })
  Object.assign(thisMac, wakeOf("02:00:00:00:00:01", home))
  const followFrom = Date.now()
  let others: CloudDevice[] = [
    // `?threads=on|off`: set up by Mako, it runs cloud Threads (or its person turned that off), on a link that's up.
    machine({ id: MOCK_MACHINES.online, name: "build-box", platform: "Linux x64 · Ubuntu 24.04", lastSeenAt: minutesAgo(2), ...threadsLink }),
    machine({ id: MOCK_MACHINES.quiet, name: "gpu-rig", platform: "Linux x64 · Debian 13", createdAt: minutesAgo(60 * 24 * 21), lastSeenAt: minutesAgo(60 * 3), ...wakeOf("02:00:00:00:00:03", "0f0e0d0c0b0a0908") }),
    machine({ id: MOCK_MACHINES.behind, name: "nas", platform: "Linux arm64 · Alpine 3.22", appVersion: "0.1.37", enrolledFrom: { city: "San Francisco", region: "California", country: "US" }, createdAt: minutesAgo(60 * 24 * 70), lastSeenAt: minutesAgo(4) }),
    params.has("stale-mac")
      ? { ...thisMac, id: "d2", name: "Studio", platform: "macOS 15.5", appVersion: "0.1.37", lastSeenAt: minutesAgo(2), link: { up: true, at: minutesAgo(30), quiet: false }, ...wakeOf("02:00:00:00:00:02", home) }
      : { ...thisMac, id: "d2", name: "Studio", platform: "macOS 15.5", appVersion: "0.3.9", lastSeenAt: minutesAgo(60 * 5), ...wakeOf("02:00:00:00:00:02", home), ...params.has("mac-asleep") && { link: { up: false, at: minutesAgo(60 * 5), quiet: true, why: "sleep" as const } } },
    { ...thisMac, wake: undefined, apiRuns: undefined, id: "d3", kind: "cli", name: "ada-terminal", platform: "Linux", appVersion: null, enrolledBy: "device-code", enrolledFrom: { city: "Frankfurt", region: "Hesse", country: "DE" }, createdAt: minutesAgo(60 * 24 * 40), lastSeenAt: minutesAgo(60 * 24 * 40) },
  ]
  const browser = (session: Partial<CloudBrowserSession> & Pick<CloudBrowserSession, "id">): CloudBrowserSession => ({
    method: "github",
    browser: "Chrome",
    os: "macOS",
    signedInAt: minutesAgo(60 * 24 * 9),
    signedInFrom: thisMac.enrolledFrom ?? null,
    lastSeenAt: minutesAgo(2),
    lastSeenFrom: thisMac.enrolledFrom ?? null,
    expiresAt: new Date(Date.now() + 5 * 24 * 3_600_000).toISOString(),
    ...session,
  })
  let browsers: CloudBrowserSession[] =
    params.get("browsers") === "none"
      ? []
      : [
          browser({ id: "b1" }),
          browser({ id: "b2", browser: "Safari", os: "iOS", method: "google", signedInAt: minutesAgo(60 * 24 * 4), lastSeenAt: minutesAgo(60 * 26) }),
          browser({ id: "b3", browser: "Firefox", os: "Windows", signedInAt: minutesAgo(60 * 50), signedInFrom: { city: "Tokyo", region: "Tokyo", country: "JP" }, lastSeenAt: minutesAgo(60 * 3), lastSeenFrom: { city: "Osaka", region: "Osaka", country: "JP" } }),
        ]
  const start = params.get("cloud")
  let account: CloudAccount = {
    cloud: "127.0.0.1:8787",
    state:
      start === "signed-in" || start === "offline" || start === "connecting"
        ? { status: "signed-in", account: person, device: thisMac, connection: start === "signed-in" ? "connected" : start, kept: "keychain" }
        : start === "removed"
          ? { status: "signed-out", notice: { kind: "removed", message: "This Mac was removed from your Mako account. Sign in to connect it again." } }
          : start === "reused"
            ? { status: "signed-out", notice: { kind: "reused", message: "This Mac's sign-in was used from somewhere else, so Mako signed it out to keep your account safe. Sign in again, then check Devices for any you don't know." } }
          : { status: "signed-out" },
  }
  let finishing: ReturnType<typeof setTimeout> | undefined
  const set = (next: CloudAccount["state"]) => {
    account = { ...account, state: next }
    emit({ type: "cloud-account", account })
    return account
  }
  const signedOut = () => {
    clearTimeout(finishing)
    return set({ status: "signed-out" })
  }

  const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
  // `refused`: Claude Code's sign-in signed out by its provider, Grok's provider not answering.
  const refused = params.has("refused")
  const shared = (harness: CloudSignInHarness, state: CloudKeptSignIn["state"], refreshedMinutesAgo: number): CloudKeptSignIn => {
    const signIn: CloudKeptSignIn = { harness, label: "ada@example.com", state, expiresAt: hoursFromNow(6), connectedAt: minutesAgo(60 * 24 * 3), refreshedAt: minutesAgo(refreshedMinutesAgo), problem: null, token: `${harness}-fp`, source: "shared", mine: true }
    if (state === "needs-reconnect") signIn.problem = { reason: "revoked", detail: "the provider refused the refresh token (400: invalid_grant)", at: minutesAgo(30) }
    if (state === "retrying") signIn.problem = { reason: "unavailable", detail: "the provider answered 503", at: minutesAgo(1) }
    return signIn
  }
  const rows = (sending: boolean): CloudSignInsState["harnesses"] => {
    const key = (harness: CloudSignInHarness, label: string | null, expiresAt: string | null): CloudSignInRow => {
      const row: CloudSignInRow = { harness, status: sending ? "sent" : "waiting", label, expiresAt }
      if (sending) row.sentAt = minutesAgo(40)
      return row
    }
    const rotating = (harness: CloudSignInHarness, kept: CloudKeptSignIn): CloudSignInRow => {
      const row: CloudSignInRow = { harness, status: sending ? "sent" : "waiting", label: kept.label, expiresAt: kept.expiresAt, rotates: true }
      if (sending) {
        row.kept = kept
        row.inStepAt = kept.refreshedAt ?? kept.connectedAt
      }
      return row
    }
    return [
      rotating("claude", shared("claude", refused ? "needs-reconnect" : "connected", 2)),
      rotating("codex", { ...shared("codex", "connected", 40), refreshedBecause: "returned", waitedFrom: minutesAgo(60 * 7) }),
      key("cursor", "ada@example.com", null),
      { harness: "opencode", status: "signed-out", label: null, expiresAt: null },
      rotating("grok", { ...shared("grok", refused ? "retrying" : "connected", 60 * 5), refreshedBecause: "machines" }),
      key("devin", null, null),
    ]
  }
  const pending = params.has("renewal-pending")
  const renewals = (): NonNullable<CloudSignInsState["offlineRenewals"]> => [
    { harness: "claude", account: "account-team", approval: "fixture-team", enabled: false, reconnect: false, ...(pending && { pending: "enable" }) },
    { harness: "codex", account: "personal", approval: "fixture-personal", enabled: pending || refused, reconnect: refused, ...(pending && { pending: "disable" }) },
  ]
  const deviceSharing = params.has("sharing") && !params.has("unshared")
  let signIns: CloudSignInsState = {
    enrollment: thisMac.id,
    sharing: !params.has("unshared"),
    deviceSharing,
    ...(deviceSharing && { offlineRenewals: renewals() }),
    checkedAt: minutesAgo(0),
    harnesses: rows(!params.has("unshared")),
  }
  const changed = () => {
    signIns = { ...signIns, checkedAt: new Date().toISOString(), harnesses: rows(signIns.sharing) }
    emit({ type: "cloud-sign-ins", signIns })
    return signIns
  }

  // A machine joins the account, as its stream says it to every device: listed from then on, and said to the window.
  let seq = 0
  const join = (name = "render-box") => {
    const device = machine({ id: crypto.randomUUID(), name, platform: "Linux x64 · Ubuntu 24.04", createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() })
    others = [device, ...others]
    emit({ type: "cloud-account-event", seq: ++seq, at: new Date().toISOString(), mine: false, event: { type: "device-joined", device: { id: device.id, kind: "runtime", name, platform: device.platform, enrolledBy: "device-code", from: { city: "Frankfurt", region: "Hesse", country: "DE" } } } })
  }
  const updateAsks = new Map<string, number>()
  const setups = new Map<string, MachineSetup>()
  let reading: Pick<ReadingStatus, "on" | "version"> = { on: false, version: null }
  const sync = mockSyncStatus(params.get("sync"))
  // `review=sessions`: Sessions on this computer the review offers (Settings › Devices & sync).
  let reviewed = params.get("review") === "sessions" ? [
    { title: "Fix the flaky upload retry", folder: "/Users/ada/code/api", harness: "claude", daysAgo: 64 },
    { title: "Draft the onboarding checklist", folder: "/Users/ada/code/web", harness: "codex", daysAgo: 71 },
    { title: "Profile the search index build", folder: "/Users/ada/code/api", harness: "cursor", daysAgo: 85 },
  ].map(({ daysAgo, ...row }, index) => {
    const session = `0000000${index + 1}-0000-4000-8000-000000000000`
    return { ...row, session, choice: `${session}.mock`, createdAt: Date.now() - daysAgo * 86_400_000 }
  }) : []
  const turnOn = mockCloudTurnOn(() => account.state.status === "signed-in" && person.entitlements.includes("cloud"))
  return {
    ...turnOn,
    cloudAccount: async () => account,
    syncStatus: async () => (account.state.status === "signed-in" ? (person.entitlements.includes("cloud") ? sync.status() : { state: "off", reason: "no-cloud" }) : { state: "off", reason: "signed-out" }) satisfies SyncStatus,
    readingSettings: async (owner: string, device: string, change?: { on: boolean; previous: string | null }) => {
      if (owner !== person.id || device !== thisMac.id || account.state.status !== "signed-in") return null
      if (change && change.previous === reading.version) reading = { on: change.on, version: crypto.randomUUID() }
      return { ...reading, count: 0, full: false }
    },
    reviewSessions: async () => account.cloud && account.state.status === "signed-in"
      ? { account: person.id, device: thisMac.id, email: person.email, cloud: account.cloud, sessions: reviewed }
      : null,
    confirmSessions: async (choices: string[]) => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      const before = reviewed.length
      reviewed = reviewed.filter((row) => !choices.includes(row.choice))
      return reviewed.length < before
    },
    syncReadAgain: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      return sync.readAgain()
    },
    cloudSignIns: async () => signIns,
    cloudSignInsShare: async (sharing: boolean, enrollment?: string) => {
      if (enrollment !== signIns.enrollment) return signIns
      await new Promise((resolve) => setTimeout(resolve, 500))
      signIns = { ...signIns, sharing, deviceSharing: sharing }
      if (sharing) signIns.offlineRenewals ??= renewals()
      else delete signIns.offlineRenewals
      return changed()
    },
    cloudSignInsOfflineRenewal: async (approval: string, enabled: boolean) => {
      if (!signIns.deviceSharing || !signIns.offlineRenewals) return signIns
      const offlineRenewals = signIns.offlineRenewals.map((row) => {
        if (row.approval !== approval || row.pending === "disable" || (enabled && row.reconnect)) return row
        const updated = { ...row, enabled, reconnect: !enabled && row.enabled }
        delete updated.pending
        return updated
      })
      signIns = { ...signIns, offlineRenewals }
      return changed()
    },
    cloudSignInsTake: async (harness: string) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      signIns = { ...signIns, harnesses: signIns.harnesses.map((row) => (row.harness === harness && row.kept ? { ...row, status: "sent" as const, kept: { ...row.kept, mine: true } } : row)) }
      return changed()
    },
    cloudSignIn: async () => {
      if (account.state.status !== "signed-out") return account
      finishing = setTimeout(() => {
        set({ status: "signed-in", account: person, device: thisMac, connection: "connecting", kept: "keychain" })
        setTimeout(() => {
          if (account.state.status === "signed-in") set({ ...account.state, connection: "connected" })
        }, 600)
      }, 2_500)
      return set({ status: "signing-in", url: "http://127.0.0.1:8787/sign-in?request=mock", startedAt: new Date().toISOString() })
    },
    cloudSignInCancel: async () => (account.state.status === "signing-in" ? signedOut() : account),
    // `?history` finds an older Thread of Studio's by its words, as the account's Thread index matches them.
    cloudHistory: async (request: CloudHistoryRequest): Promise<CloudHistoryAnswer> => {
      if (!new URLSearchParams(globalThis.location?.search).has("history") || request.kind !== "find" || request.term.trim().length < 2) return { kind: "unavailable" }
      const activity = Date.now() - 34 * 86_400_000
      return { kind: "list", partial: false, rows: [{ id: "mock-found", session: "5f0c2a9e-6d1b-4c55-9a77-3b2e8f1d4c60", activity, harness: "codex",
        owner: others[0]?.name ?? "Studio", title: "Windows job object startup check", project: "github.com/example/mako",
        snippet: `…kept the ${request.term.trim()} so the pid survives a restart…` }] }
    },
    cloudDevices: async () => ({ devices: [thisMac, ...others], current: thisMac.id }),
    // Sent from this Mac, Studio answers three seconds later (its link up), or never under `wake=fail`.
    wakeDevice: async (device: string): Promise<WakeWaited> => {
      await new Promise((resolve) => setTimeout(resolve, 3_000))
      const target = others.find((each) => each.id === device || each.name === device)
      if (wakeSaid === "fail" || !target) {
        const trouble = wakeTrouble(target?.name ?? device, target?.wake, target?.wake?.links ?? [])
        return { answered: false, by: thisMac.name, why: trouble.why, fix: trouble.fix }
      }
      target.lastSeenAt = minutesAgo(0)
      target.link = { up: true, at: minutesAgo(0), quiet: false }
      return { answered: true, by: thisMac.name }
    },
    wakeFacts: async () => thisMac.wake ?? null,
    wakeTurnOn: async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_200))
      if (thisMac.wake) thisMac.wake = { ...thisMac.wake, wakes: "on" }
      return thisMac.wake ?? { links: [], wakes: "unknown" as const, at: Date.now() }
    },
    cloudSignInHolders: async () => ({
      holders: [
        { harness: "claude", kind: "sign-in" as const, devices: [thisMac.id, ...others.filter((device) => device.name === "Studio").map((device) => device.id)], state: "connected" },
        { harness: "codex", kind: "sign-in" as const, devices: [thisMac.id], state: "connected" },
      ],
      events: [],
    }),
    cloudSignInTakeBack: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400))
    },
    deviceApiRunsSet: async (id: string, accept: boolean) => {
      const device = id === thisMac.id ? thisMac : others.find((each) => each.id === id)
      if (device) device.apiRuns = accept
      return { accept }
    },
    deviceThreadsSet: async (id: string, on: boolean) => {
      const machine = others.find((device) => device.id === id)
      if (!machine?.link?.threads) return null
      machine.link = { ...machine.link, threads: on ? "on" : "off" }
      return { on, byDefault: true }
    },
    deviceMcp: async (act: DeviceMcpAct) => {
      if (act.kind === "share") tools = tools.map((row) => row.id === act.id ? { ...row, shared: true, variable: act.variable } : row)
      if (act.kind === "remove") tools = tools.filter((row) => row.id !== act.id)
      return tools
    },
    deviceAccess: async () => access,
    deviceTrust: async () => trust,
    deviceTrustAct: async (act: DeviceTrustAct) => {
      if (act.kind === "mode") trust = { ...trust, mode: act.mode }
      if (act.kind === "answer") trust = { ...trust, asks: trust.asks.filter((ask) => ask.id !== act.ask), ...(act.answer === "always" && { actAlways: true }) }
      if (act.kind === "act-always") trust = { ...trust, actAlways: act.on }
      if (act.kind === "allow-again") trust = { ...trust, refused: trust.refused.filter((each) => each.key !== act.key) }
      if (act.kind === "pair-confirm" || act.kind === "pair-cancel") trust = { ...trust, pairings: trust.pairings.filter((pairing) => pairing.id !== act.pairing) }
      if (act.kind === "paired") trust = { ...trust, devices: trust.devices.map((device) => (device.id === act.device ? { ...device, standing: act.on ? { since: Date.now(), how: "paired" } : null } : device)) }
      if (act.kind === "revoke") trust = { ...trust, devices: trust.devices.map((device) => ({ ...device, grants: device.grants.map((grant) => (grant.id === act.grant ? { ...grant, revoked: true } : grant)) })) }
      return { view: trust }
    },
    deviceAccessSet: async (elsewhere: boolean) => {
      access = { ...access, setting: { elsewhere } }
      return access
    },
    cloudDeviceRemove: async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      if (id === thisMac.id) return signedOut()
      others = others.filter((device) => device.id !== id)
      return account
    },
    cloudBrowserSessions: async () => browsers,
    cloudBrowserSessionEnd: async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 400))
      browsers = browsers.filter((session) => session.id !== id)
    },
    cloudBrowserSessionsEnd: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      const ended = browsers.length
      browsers = []
      return ended
    },
    cloudSignOut: async () => signedOut(),
    // Shared Threads: one link a conversation, kept here as the account would; stopped ones stay listed, stopped.
    shares: async () => [...shares.values()].sort((a, b) => Number(Boolean(a.stoppedAt)) - Number(Boolean(b.stoppedAt))),
    shareOutput: async (start: OutputShareStart) => {
      const token = `s1-${"a".repeat(26)}-${Array.from(crypto.getRandomValues(new Uint8Array(26)), n => String.fromCharCode(97 + n % 26)).join("")}`
      const link = { ...start, token, url: `https://app.example.com/s/${token}`, createdAt: new Date().toISOString() }
      shares.set(token, link)
      return link
    },
    shareThread: async (conversation: string, audience: ShareAudience = { kind: "link" }): Promise<ShareListing> => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const live = [...shares.values()].find((share): share is ShareListing => "conversation" in share && share.conversation === conversation && !share.stoppedAt)
      if (live) return live
      const token = `s1-${"mock".repeat(7).slice(0, 26)}-${conversation.replace(/[^a-z2-7]/g, "").padEnd(26, "a").slice(0, 26)}`
      const share: ShareListing = { token, url: `https://app.example.com/s/${token}`, conversation, thread: `t-${conversation}`, title: titleOf(conversation) ?? "A Thread", harness: "codex", audience, createdAt: new Date().toISOString() }
      shares.set(token, share)
      return share
    },
    stopShare: async (token: string): Promise<ManagedShare> => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const share = shares.get(token)
      if (!share) throw new Error("No such share")
      const stopped = share.stoppedAt ? share : { ...share, stoppedAt: new Date().toISOString() }
      shares.set(token, stopped)
      return stopped
    },
    changeShare: async (token: string, audience: ShareAudience): Promise<ShareListing> => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      const share = shares.get(token)
      if (!share || "output" in share) throw new Error("No such share")
      const changed = { ...share, audience }
      shares.set(token, changed)
      return changed
    },
    keepMade: async () => undefined,
    // Add a machine over SSH: a target with "denied" in it stops at the key; any other installs, shows a code, and
    // joins after a few seconds, as the person approving it would.
    // SAFETY: each call carries the argument its channel takes (`MachineSetupCall`), as the bridge's own member does.
    machineSetup: ((call: string, arg?: MachineSetupInput | string, name?: string) =>
      call === "setups" ? Promise.resolve([...setups.values()])
      : call === "setup-start" ? startSetup(arg as MachineSetupInput)
      : call === "setup-known" ? Promise.resolve([MOCK_MACHINES.behind])
      : call === "setup-again" ? setUpAgain(arg as string, name)
      : stopSetup(arg as string)) as MachineSetupCall,
    // `?follow`: this Mac's host bringing the others along by itself. nas, set up from here, and Studio say Updating…
    // for twelve seconds (Studio waiting for its turns to end), then Up to date on this build; build-box already is.
    deviceFollow: async (): Promise<DeviceFollowState> => {
      if (!params.has("follow")) return { devices: {} }
      const at = Date.now()
      const done = at - followFrom > 12_000
      if (done) others = others.map((device) => (device.id === MOCK_MACHINES.behind || device.id === "d2" ? { ...device, appVersion: "0.4.0" } : device))
      return {
        devices: {
          [MOCK_MACHINES.online]: { how: "asked", state: "current", version: "0.4.0", target: "0.4.0", at },
          [MOCK_MACHINES.behind]: done ? { how: "ssh", state: "current", version: "0.4.0", target: "0.4.0", at } : { how: "ssh", state: "updating", version: "0.1.37", target: "0.4.0", at },
          d2: done ? { how: "asked", state: "current", version: "0.4.0", target: "0.4.0", at } : { how: "asked", state: "updating", version: "0.1.37", target: "0.4.0", update: { kind: "installing", version: "0.4.0" }, at },
        },
      }
    },
    // A Mac asked to update itself: it looks, downloads, then installs once its turns end, and a moment after that it's
    // listed on this build's Mako.
    deviceUpdate: async (id: string): Promise<PlaceUpdate> => {
      const asked = (updateAsks.get(id) ?? 0) + 1
      updateAsks.set(id, asked)
      if (asked === 1) {
        setTimeout(() => {
          others = others.map((device) => (device.id === id ? { ...device, appVersion: "0.4.0" } : device))
        }, 1_500)
        return { kind: "installing", version: "0.4.0" }
      }
      return { kind: "current", version: "0.4.0" }
    },
  }

  /**
   * A machine this Mac set up, set up again from this build, as it's already a device of the account: no code to
   * approve; once it's ready, it's listed on this build's Mako.
   */
  async function setUpAgain(id: string, name?: string): Promise<MachineSetup | null> {
    if (id !== MOCK_MACHINES.behind) return null
    const setup: MachineSetup = { id: crypto.randomUUID(), ssh: "ada@nas.local", ...name && { name }, startedAt: Date.now(), state: { step: "reach" } }
    setups.set(setup.id, setup)
    const step = (state: MachineSetup["state"], after: number) =>
      setTimeout(() => {
        setup.state = state
        if (state.step === "ready") others = others.map((device) => (device.id === id ? { ...device, appVersion: "0.4.0" } : device))
        emit({ type: "machine-setup", setup: { ...setup } })
      }, after)
    step({ step: "send" }, 500)
    step({ step: "install" }, 1_000)
    step({ step: "start" }, 1_500)
    step({ step: "ready", device: { id, name: name ?? "nas" }, already: true, service: "systemd", linger: true, agents: [] }, 2_000)
    return setup
  }

  async function startSetup(input: MachineSetupInput) {
    const setup: MachineSetup = { id: crypto.randomUUID(), ssh: input.ssh, startedAt: Date.now(), state: { step: "reach" } }
    setups.set(setup.id, setup)
    const step = (state: MachineSetup["state"], after: number) =>
      setTimeout(() => {
        if (setups.get(setup.id)?.state.step === "failed") return
        setup.state = state
        emit({ type: "machine-setup", setup: { ...setup } })
      }, after)
    if (/denied/.test(input.ssh)) {
      step({ step: "failed", at: "reach", problem: "ssh-key", message: `${input.ssh} didn't accept this Mac's SSH key.`, fix: { kind: "run", line: `ssh-copy-id ${input.ssh}`, why: "Adds this Mac's key there. It asks for the machine's password once." } }, 700)
      return setup
    }
    step({ step: "send" }, 600)
    step({ step: "install" }, 1_400)
    step({ step: "approve", code: "BCDF-GHJK", page: "http://127.0.0.1:8787/device?code=BCDF-GHJK", expiresAt: new Date(Date.now() + 600_000).toISOString() }, 2_400)
    setTimeout(() => {
      const name = input.ssh.replace(/^.*@/, "").replace(/:\d+$/, "")
      step({ step: "start" }, 0)
      setTimeout(() => join(name), 700)
      step({ step: "ready", device: { id: crypto.randomUUID(), name }, already: false, service: "systemd", linger: true, agents: [{ harness: "claude", outcome: "installed" }] }, 900)
    }, 8_400)
    return setup
  }

  async function stopSetup(id: string) {
    const setup = setups.get(id)
    if (!setup) return null
    setup.state = { step: "failed", at: setup.state.step === "failed" ? setup.state.at : setup.state.step === "ready" ? "start" : setup.state.step, problem: "stopped", message: "Stopped.", fix: { kind: "retry" } }
    emit({ type: "machine-setup", setup: { ...setup } })
    return setup
  }
}

/**
 * This Mac's sync for `?mock` (`sync=`): catching up (the default), a little more each read, as a first upload goes,
 * the Thread at work and today's first; `failing`, two Sessions not synced with the cloud's words and correlation IDs.
 * The section's other states are rendered from statuses of their own in `scripts/test-sync-status-lines.tsx`.
 */
function mockSyncStatus(state: string | null) {
  return { status: mockSyncStates(state), readAgain: (): boolean => false }
}

function mockSyncStates(state: string | null): () => SyncStatus {
  const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000
  const tier = (name: SyncTier["tier"], threads: number, sessions: number, readable: number, whole: number, held = sessions): SyncTier => {
    const inCloud = Math.min(readable, whole)
    return { tier: name, threads, sessions, readable, held, whole, inCloud, threadsInCloud: inCloud === sessions ? threads : Math.floor((threads * inCloud) / sessions) }
  }
  const whole = [tier("now", 2, 3, 3, 3), tier("day", 9, 14, 14, 14), tier("week", 31, 58, 58, 58)]
  if (state === "failing")
    return () => ({
      state: "failing", sessions: 75, tiers: [whole[0]!, whole[1]!, tier("week", 31, 58, 57, 50)], sending: 1, stale: 0, lastSuccessAt: minutesAgo(6),
      // The longest failing first, as the sync daemon orders them; one more retrying, said only in Diagnostics. The
      // first is named as the host lists it, a Session the rail doesn't show; the second has no title anywhere.
      failures: [
        { at: minutesAgo(5), since: minutesAgo(40), harness: "claude", nativeId: "8d0c3a1e-2f4b-4c6d-9e8f-7a6b5c4d3e2f", title: "Fix the login race in the session store", kind: "refused", message: "The account refused one chunk of this Session (8fd50237a1c4, 40,960 bytes) and took the rest: The pack was refused: The chunk 8fd50237a1c4 isn't the chunk its hash names (PUT /chunks answered 400, correlation 0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d)", correlationId: "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d" },
        { at: minutesAgo(2), since: minutesAgo(12), harness: "codex", nativeId: "019a2b7c-5d1e-7f20-9a3b-4c5d6e7f8091", kind: "unreachable", message: "The archive's storage couldn't be read; try again (POST /sessions/with-chunks answered 503, 4 tries, correlation 6f1c2d3e-8b9a-4c7d-a1e2-f3b4c5d6e7f8)", correlationId: "6f1c2d3e-8b9a-4c7d-a1e2-f3b4c5d6e7f8" },
      ] satisfies SyncFailureView[],
      retrying: 1,
    })
  let reads = 0
  return () => {
    reads += 1
    const step = Math.min(reads, 20)
    return {
      state: "syncing",
      sessions: 75,
      tiers: [whole[0]!, whole[1]!, tier("week", 31, 58, Math.min(58, 39 + step), Math.min(58, 8 + step), Math.min(58, 44 + step))],
      sending: 2,
      stale: 1,
      lastSuccessAt: minutesAgo(0.1),
      failures: [],
      backfill: { sessions: 5_012, done: Math.min(5_012, 1_840 + step * 40), startedAt: minutesAgo(8) },
    }
  }
}
