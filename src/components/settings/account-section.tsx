import { personNow } from "@/state/screen-origin"
import { lazy, Suspense, useEffect, useState } from "react"
import {
  CopyIcon,
  ExternalLinkIcon,
  CheckIcon,
  GlobeIcon,
  LaptopIcon,
  LockIcon,
  XIcon,
} from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "sonner"
import { Avatar } from "@/components/ui/avatar"
import { Action, Chip, ConnectionChip, Eyebrow, ListCard, ListCardRow, Segmented, Toggle } from "@/components/ui/kit"
import { MakoTile } from "@/components/ui/mako-mark"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { missingHarness } from "@/lib/harness-install"
import { installHarness } from "@/state/harness-install"
import { useProviders } from "@/state/providers"
import { accountLabel } from "@/lib/account-health"
import { accounts, useAccounts } from "@/state/accounts"
import { cloudAccount, useCloudAccount, watchAccountDetail } from "@/state/cloud-account"
import { handOff, useHandOff } from "@/state/handoff"
import { setPref, usePrefs } from "@/state/prefs"
import { useThreads } from "@/state/thread-store"
import { useDeskIdentity } from "@/components/identity/desk-identity"
import { RecentReading } from "./recent-reading"
import { LocalSessions } from "./local-sessions"
import { SyncSection } from "@/components/settings/sync-section"
import { TurnOnCard } from "@/components/settings/cloud-turn-on"
import { formatDay, formatRelative, formatAgo } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { CloudAccountState, CloudBrowserSession, CloudKeptSignIn, CloudPerson, CloudSignInRow, CloudSignInsState } from "@/lib/types"
import { localWords } from "@mako/protocol/computer-words"
import { DevicesSection } from "./devices-section"
import { SharedLinks } from "@/components/share/shared-links"
import { acp } from "@/state/acp"
import { openSettings } from "@/lib/open-settings"

type SignedIn = Extract<CloudAccountState, { status: "signed-in" }>

const SIGNED_IN_WITH = {
  github: "with GitHub",
  google: "with Google",
  local: "with a test account",
} satisfies Record<NonNullable<CloudPerson["signedInWith"]>, string>

/** This Mac's Mako account: signing in through the browser, the browsers signed in to it, and its devices (they were a page of their own). */
export function AccountSection() {
  const account = useCloudAccount((state) => state.account)
  useEffect(() => cloudAccount.load(), [])
  if (!account) return <p className="text-ui text-faint">Reading your account…</p>
  const { state } = account
  return (
    <div key={state.status} className="flex animate-enter flex-col gap-6" data-testid="account-section">
      {state.status === "signed-in" ? (
        <SignedInView state={state} cloud={account.cloud} />
      ) : (
        <SignedOutView state={state} cloud={account.cloud} />
      )}
    </div>
  )
}

export function SignedOutView({ state, cloud }: { state: Exclude<CloudAccountState, SignedIn>; cloud: string | null }) {
  const busy = useCloudAccount((store) => store.busy)
  const failure = useCloudAccount((store) => store.failure)
  const waiting = state.status === "signing-in"
  const notice = state.status === "signed-out" ? state.notice : undefined
  const error = failure && failure.action !== "devices" ? failure.message : undefined
  return (
    <div className="flex flex-col items-center bg-raised/40 px-8 pt-10 pb-8 text-center">
      <ThisMacToMako state={waiting ? "waiting" : notice || error || state.status === "unavailable" ? "broken" : "idle"} />
      <h3 className="mt-7 text-title font-medium">
        {state.status === "unavailable"
          ? "Signing in isn't available"
          : waiting
            ? "Waiting for your browser"
            : notice?.kind === "removed" || notice?.kind === "reused"
              ? localWords("This Mac was signed out")
              : "Sign in to Mako"}
      </h3>
      <p className="mt-1.5 max-w-[25rem] text-ui leading-relaxed text-pretty text-muted-foreground">
        {state.status === "unavailable"
          ? state.message
          : waiting
            ? "Choose your account on the page that opened. Mako carries on by itself once you have."
            : notice?.kind === "removed" || notice?.kind === "reused"
              ? notice.message
              : localWords("Connect this Mac to your Mako account, or create one. Signing in happens in your browser with GitHub or Google, so Mako never sees your password.")}
      </p>

      {state.status === "signed-out" && state.finishing ? (
        <p data-sign-out-finishing className="mt-4 max-w-[25rem] text-label leading-relaxed text-faint">
          {localWords("Removing this Mac from your account in the cloud. It couldn't be reached just now, so Mako keeps trying until it has.")}
        </p>
      ) : null}
      {notice && notice.kind !== "removed" && notice.kind !== "reused" ? (
        <Note tone="negative" className="mt-5 max-w-[25rem]">
          {notice.message}
        </Note>
      ) : null}
      {error ? (
        <Note tone="negative" className="mt-5 max-w-[25rem]">
          {error}
        </Note>
      ) : null}

      {state.status === "signed-out" ? (
        <Action
          tone="solid"
          size="md"
          className="mt-6"
          disabled={busy === "sign-in"}
          onClick={() => void cloudAccount.signIn()}
        >
          {busy === "sign-in" ? <Spinner /> : null}
          {notice ? "Sign in again" : "Sign in with browser"}
        </Action>
      ) : null}

      {waiting ? (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-1.5">
          <Action tone="tonal" onClick={() => void cloudAccount.signIn()}>
            <ExternalLinkIcon />
            Open the page again
          </Action>
          <Action onClick={() => copy(state.url, "Sign-in link")}>
            <CopyIcon />
            Copy link
          </Action>
          <Action disabled={busy === "cancel"} onClick={() => void cloudAccount.cancelSignIn()}>
            Cancel
          </Action>
        </div>
      ) : null}

      {cloud && state.status !== "unavailable" ? (
        <p className="mt-5 flex items-center gap-1.5 text-label text-faint">
          <LockIcon className="size-3" />
          {waiting ? `${hostOf(cloud)} · the link lasts ten minutes` : `Opens ${hostOf(cloud)} in your browser`}
        </p>
      ) : null}
    </div>
  )
}

/** The picture the sign-in pages draw in the browser, so the two ends of signing in look like one thing. */
function ThisMacToMako({ state }: { state: "idle" | "waiting" | "connected" | "broken" }) {
  return (
    <div className="flex items-center gap-3" aria-hidden>
      <div className="flex size-13 items-center justify-center bg-background text-muted-foreground shadow-xs [&_svg]:size-6">
        <LaptopIcon strokeWidth={1.6} />
      </div>
      <div
        data-state={state}
        className={cn(
          "cloud-wire relative flex w-16 items-center justify-center",
          state === "connected" ? "text-positive" : state === "broken" ? "text-negative" : "text-faint"
        )}
      >
        {state === "connected" || state === "broken" ? (
          <span
            className={cn(
              "relative z-10 flex size-5 animate-enter items-center justify-center rounded-full text-background [&_svg]:size-3",
              state === "connected" ? "bg-positive" : "bg-negative"
            )}
          >
            {state === "connected" ? <CheckIcon strokeWidth={3} /> : <XIcon strokeWidth={3} />}
          </span>
        ) : null}
      </div>
      <MakoTile className="size-13" />
    </div>
  )
}

function SignedInView({ state, cloud }: { state: SignedIn; cloud: string | null }) {
  const busy = useCloudAccount((store) => store.busy)
  const failure = useCloudAccount((store) => store.failure)
  const identity = useDeskIdentity()
  const { account } = state
  const invited = account.entitlements.includes("cloud")
  const desktop = state.device.kind === "desktop" && state.kept !== "fixture"
  return (
    <>
      <div className="flex flex-col gap-3 bg-raised/40 p-5 max-md:p-3">
        <div className="flex items-center gap-4 max-md:gap-2">
          <Avatar
            src={identity.kind === "mako" ? identity.avatar : (account.image ?? undefined)}
            name={account.name || account.email}
            size={14}
          />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="truncate text-title font-medium">{account.name || account.email}</h3>
              <ConnectionChip state={state.connection}>{CONNECTION_LABELS[state.connection]}</ConnectionChip>
            </div>
            <p className="mt-1 truncate text-ui text-muted-foreground">{account.email}</p>
          </div>
          <Action tone="tonal" disabled={busy === "sign-out"} onClick={() => void cloudAccount.signOut()}>
            {busy === "sign-out" ? <Spinner /> : null}
            Sign out
          </Action>
        </div>
        <p className="flex items-start gap-1.5 text-label text-muted-foreground">
          <LockIcon className="size-3 shrink-0" />
          <span className="wrap-anywhere">
            {cloud ? `Signed in to ${hostOf(cloud)}` : "Signed in"}
            {account.signedInWith ? ` ${SIGNED_IN_WITH[account.signedInWith]}` : null}
            {state.kept === "keychain"
              ? localWords(", kept in this Mac's keychain")
              : state.kept === "fixture"
                ? ". A fixture desk keeps this only until it quits"
                : null}
          </span>
        </p>
      </div>

      {state.kept === "memory" ? (
        <Note tone="caution">{localWords("This Mac's keychain isn't available, so you'll sign in again after Mako quits.")}</Note>
      ) : null}
      {failure?.action === "sign-out" ? <Note tone="negative">{failure.message}</Note> : null}

      <section id="devices" className="flex scroll-mt-9 flex-col gap-3" aria-label="Devices">
        <h3 className="text-ui font-medium">Devices</h3>
        <DevicesSection />
      </section>

      <TurnOnCard />

      {invited ? <SyncSection /> : null}
      {cloud && desktop ? (
        <LocalSessions key={JSON.stringify([cloud, account.id, account.email, state.device.id, state.device.createdAt, state.connection, account.entitlements])}
          account={account.id} device={state.device.id} email={account.email} cloud={cloud} connected={state.connection === "connected"} />
      ) : null}
      {cloud && desktop && state.connection === "connected" ? (
        <RecentReading key={JSON.stringify([cloud, account.id, state.device.id, state.device.createdAt])} account={account.id} device={state.device.id} />
      ) : null}
      {desktop ? <AgentSignIns account={account.id} invited={invited} /> : null}
      {invited ? <HandOffSettings /> : null}

      <Browsers connection={state.connection} account={state.account.id} />
      <SharedLinks onOpen={(share) => {
        // Its Thread, on the desk: Settings steps aside.
        window.dispatchEvent(new Event("mako:close-settings"))
        acp.activate(personNow(), share.conversation)
      }} />
    </>
  )
}

function AgentSignIns({ account, invited }: { account: string; invited: boolean }) {
  const signIns = useCloudAccount((store) => store.signIns)
  const busy = useCloudAccount((store) => store.busy === "share-sign-ins")
  const failure = useCloudAccount((store) => (store.failure?.action === "share-sign-ins" ? store.failure.message : undefined))
  useEffect(() => watchAccountDetail("sign-ins", account), [account])
  const sharing = signIns?.deviceSharing ?? false
  const enrollment = signIns?.enrollment
  const cloudSharing = invited && signIns?.sharing
  const change = (enabled: boolean) => {
    if (enrollment) void cloudAccount.shareSignIns(enabled, enrollment)
  }
  const rows = cloudSharing ? (signIns?.harnesses ?? []) : []
  const lapsing = rows.some((row) => !row.rotates && row.status === "sent" && hoursLeft(row.expiresAt) < 24)
  return (
    <div className="flex flex-col gap-2">
      <Eyebrow>Agent sign-ins</Eyebrow>
      <ListCard>
        <ListCardRow className="flex items-center justify-between gap-6">
          <div className="min-w-0">
            <div className="text-ui font-medium">Share agent accounts</div>
            <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
              Share all agent accounts you add here, including OAuth sign-ins and saved API keys, with your other devices.
              Each device keeps its own account selection. To renew an expiring sign-in, the device that added it may need to be online.
              {invited && (!cloudSharing || sharing) ? " This also controls sharing with cloud Threads." : null}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {busy ? <Spinner className="size-3.5 text-faint" /> : null}
            <Toggle
              label="Share agent accounts"
              on={sharing}
              disabled={!enrollment || busy}
              onChange={() => change(!sharing)}
            />
          </div>
        </ListCardRow>
        {cloudSharing && !sharing ? (
          <ListCardRow className="flex items-center justify-between gap-6">
            <p className="text-label text-muted-foreground">You’re sharing sign-ins with cloud Threads only.</p>
            <Action tone="tonal" size="xs" disabled={!enrollment || busy} onClick={() => change(false)}>
              Stop sharing with cloud Threads
            </Action>
          </ListCardRow>
        ) : null}
        {sharing && enrollment && signIns?.offlineRenewals?.length ? (
          <OfflineRenewals enrollment={enrollment} rows={signIns.offlineRenewals} busy={busy} />
        ) : null}
        <InstallAccountAgents rows={rows} />
        {rows.map((row) => (
          <CloudSignInRowView key={row.harness} row={row} />
        ))}
      </ListCard>
      {failure ? (
        <Note tone="negative">{failure}</Note>
      ) : lapsing ? (
        <p className="px-1 text-label leading-relaxed text-pretty text-faint">
          {localWords("Some keys last only hours, and this Mac sends fresh ones while it's awake.")}
        </p>
      ) : null}
    </div>
  )
}

function OfflineRenewals({ enrollment, rows, busy }: {
  enrollment: string
  rows: NonNullable<CloudSignInsState["offlineRenewals"]>
  busy: boolean
}) {
  const listed = useAccounts((state) => state.accounts)
  const descriptors = useThreads((state) => state.descriptors)
  const signingIn = useAccounts((state) => state.signIn?.phase === "starting" || state.signIn?.phase === "waiting")
  useEffect(() => accounts.load(), [])
  return (
    <>
      <ListCardRow>
        <div className="text-ui font-medium">Offline renewal</div>
        <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
          For each account you turn on, Mako’s service stores its refresh token and takes over renewal
          so your other devices stay signed in while this device is offline. Turning it off may require you to sign in again.
        </p>
      </ListCardRow>
      {rows.map((row) => {
        const name = descriptors.find((entry) => entry.provider === row.harness)?.displayName ?? row.harness
        const peers = listed.filter((entry) => entry.harness === row.harness)
        const account = peers.find((entry) => entry.name === row.account)
        const label = account ? accountLabel(account, peers) : row.account
        return (
          <ListCardRow key={row.approval} className="flex items-center gap-3">
            <HarnessIcon harness={row.harness} className="size-5 shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="text-ui font-medium">{name}</div>
              <p className="text-label wrap-anywhere text-muted-foreground">{label}</p>
              {row.pending ? (
                <p role="status" className="mt-0.5 text-label text-muted-foreground">
                  {row.pending === "enable"
                    ? "Waiting for Mako to confirm offline renewal."
                    : "Waiting for Mako to confirm that renewal has stopped. It may still renew this account."}
                </p>
              ) : null}
            </div>
            {row.reconnect ? (
              <Action tone="tonal" size="xs" disabled={busy || signingIn}
                aria-label={`Sign in again to ${name} for ${label}`}
                onClick={() => {
                  openSettings("agents")
                  void accounts.signIn(row.harness, row.account)
                }}>
                Sign in again
              </Action>
            ) : null}
            {row.pending === "enable" ? (
              <Action tone="tonal" size="xs" disabled={busy}
                aria-label={`Cancel offline renewal request for ${name} · ${label}`}
                onClick={() => void cloudAccount.offlineRenewal(enrollment, row.approval, false)}>
                Cancel request
              </Action>
            ) : null}
            {row.pending ? null : (
              <Toggle label={`Offline renewal for ${name} · ${label}`} on={row.enabled}
                disabled={busy || (!row.enabled && (row.reconnect || !account))}
                onChange={() => void cloudAccount.offlineRenewal(enrollment, row.approval, !row.enabled)} />
            )}
          </ListCardRow>
        )
      })}
    </>
  )
}

/**
 * On a Mac that's new to the account: the agents the account is already signed in to and this Mac lacks, installed
 * with one click. Each is signed in by the account's sign-in as it lands, so nothing asks to sign in again.
 */
function InstallAccountAgents({ rows }: { rows: CloudSignInRow[] }) {
  const updates = useProviders((state) => state.runtimeUpdates)
  const descriptors = useThreads((state) => state.descriptors)
  const [installing, setInstalling] = useState<string[]>()
  const signedIn = rows.filter((row) => row.kept && row.kept.state !== "needs-reconnect" && (row.status === "sent" || row.status === "offered" || row.status === "waiting"))
  const missing = signedIn.filter((row) => updates?.[row.harness]?.download !== "removed" && missingHarness(updates, row.harness)?.install).map((row) => row.harness)
  if (!missing.length && !installing) return null
  const shown = installing ?? missing
  const names = shown.map((harness) => descriptors.find((entry) => entry.provider === harness)?.displayName ?? harness)
  const install = async () => {
    setInstalling(missing)
    try {
      // One at a time: installers share the network and the disk, and each row shows its own as it lands.
      for (const harness of missing) await installHarness(harness)
    } finally {
      setInstalling(undefined)
    }
  }
  return (
    <ListCardRow className="flex items-center justify-between gap-6" data-install-account-agents>
      <div className="min-w-0">
        <div className="text-ui font-medium">{localWords("Install your agents")}</div>
        <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
          {localWords(`Your account is signed in to ${names.join(", ")}. Install them here and they're ready to use, signed in.`)}
        </p>
      </div>
      <Action tone="solid" size="xs" disabled={installing !== undefined} onClick={() => void install()}>
        {installing ? <Spinner className="size-3" /> : null}
        {installing ? "Installing…" : shown.length === 1 ? "Install" : `Install ${shown.length}`}
      </Action>
    </ListCardRow>
  )
}

const CloudCheckpointsList = lazy(() => import("./cloud-checkpoints-list").then((module) => ({ default: module.CloudCheckpointsList })))

/** What this Mac keeps in the account as cloud checkpoints, read from the account only when the person opens it. */
function InTheCloud() {
  const [open, setOpen] = useState(false)
  return (
    <ListCardRow className="flex flex-col gap-3" data-handoff-in-the-cloud>
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="text-ui font-medium">In the cloud</div>
          <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
            {localWords("Each Thread's checkpoint this Mac keeps in your account, with what stayed here.")}
          </p>
        </div>
        <Action onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</Action>
      </div>
      {open ? (
        <Suspense fallback={<Spinner className="size-4 text-muted-foreground" />}>
          <CloudCheckpointsList />
        </Suspense>
      ) : null}
    </ListCardRow>
  )
}

/**
 * When this Mac's agents at work go to the cloud by themselves: as it sleeps (a closed lid), held a few seconds while
 * they're handed over, and when the person quits. A handoff pauses each turn, moves its Thread, and the turn goes on
 * in the cloud from where it paused.
 */
function HandOffSettings() {
  const settings = useHandOff((store) => store.settings)
  const quitWithAgents = usePrefs((prefs) => prefs.quitWithAgents)
  useEffect(() => {
    void handOff.loadSettings()
  }, [])
  const onSleep = settings?.onSleep ?? false
  return (
    <div className="flex flex-col gap-2" data-handoff-settings>
      <Eyebrow>Handing off</Eyebrow>
      <ListCard>
        {/* Handing off as the Mac sleeps and what quitting does were two rows: one choice says what happens to the work. */}
        <ListCardRow className="flex items-center justify-between gap-6" data-setting-row="when-this-mac-sleeps-or-quits">
          <div className="min-w-0">
            <div className="text-ui font-medium">{localWords("When this Mac sleeps or quits while agents work")}</div>
            <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
              {settings?.unavailable
                ? `${settings.unavailable} Quitting can still keep the work here or ask.`
                : localWords("Hand off: close the lid or quit and they go on in the cloud. Each turn pauses, moves with its Thread and continues there; while this is on, a Thread at work keeps a cloud machine ready and sends its changes ahead every half minute, and anything that can't go in time stays here until the Mac wakes. Keep here: they wait for this Mac. Ask: quitting asks each time. Stopping them is always asked.")}
            </p>
          </div>
          <Segmented
            label={localWords("When this Mac sleeps or quits while agents work")}
            value={quitWithAgents}
            options={[
              { value: "hand-off", label: "Hand off" },
              { value: "keep", label: "Keep here" },
              { value: "ask", label: "Ask" },
            ]}
            onChange={(value) => {
              setPref("quitWithAgents", value)
              // Sleep can't ask, so only Hand off hands off on sleep; a cloud that isn't there leaves sleep as it is.
              if (settings && settings.unavailable === undefined && (value === "hand-off") !== onSleep) void handOff.setOnSleep(value === "hand-off")
            }}
          />
        </ListCardRow>
        <ListCardRow className="flex items-center justify-between gap-6" data-handoff-offline>
          <div className="min-w-0">
            <div className="text-ui font-medium">{localWords("Move my Threads to the cloud when this Mac goes offline")}</div>
            <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
              {settings?.unavailable ??
                localWords("If this Mac loses power, crashes or drops off the network while agents work, they go on in the cloud from their last checkpoint after two minutes. A message you send one of its Threads meanwhile takes it there too.")}
            </p>
          </div>
          <Toggle
            label={localWords("Move Threads to the cloud when this Mac goes offline")}
            on={(settings?.offline ?? false) && !settings?.unavailable}
            disabled={!settings || settings.unavailable !== undefined || settings.offline === undefined}
            onChange={() => void handOff.change({ offline: !settings?.offline })}
          />
        </ListCardRow>
        <ListCardRow className="flex items-center justify-between gap-6" data-handoff-checkpoints>
          <div className="min-w-0">
            <div className="text-ui font-medium">Keep a cloud checkpoint of unpushed work</div>
            <p className="mt-0.5 max-w-[30rem] text-label leading-relaxed text-pretty text-muted-foreground">
              {settings?.unavailable ??
                localWords("Each Thread with uncommitted changes or commits not pushed keeps its newest checkout in your account, sealed, so Continue in the cloud goes on from it while this Mac is off. Files Git ignores, secrets, dependency and build folders, and files over 8 MB stay here. Turning it off deletes what this Mac kept.")}
            </p>
          </div>
          <Toggle
            label="Keep a cloud checkpoint of unpushed work"
            on={(settings?.checkpoints ?? false) && !settings?.unavailable}
            disabled={!settings || settings.unavailable !== undefined}
            onChange={() => void handOff.change({ checkpoints: !settings?.checkpoints })}
          />
        </ListCardRow>
        {settings?.checkpoints && !settings.unavailable ? <InTheCloud /> : null}
      </ListCard>
    </div>
  )
}

type RowView = {
  chip?: { tone: "positive" | "neutral" | "negative"; label: string }
  detail?: string
  negative?: boolean
  /** Signing in again on this Mac is what brings it back. */
  signIn?: boolean
  /** The account already has this agent signed in from another device: one click signs it in here too. */
  take?: boolean
}

/** Why the provider stopped taking a sign-in, and that signing in again here brings cloud Threads back too. */
const REFUSED = {
  revoked: (name: string) => localWords(`${name} signed this sign-in out. Sign in again on this Mac and cloud Threads follow.`),
  interrupted: (name: string) => localWords(`A refresh was cut off before it was saved. Sign in to ${name} again on this Mac.`),
  unavailable: (name: string) => localWords(`Mako Cloud can't read this sign-in any more. Sign in to ${name} again on this Mac.`),
} satisfies Record<NonNullable<CloudKeptSignIn["problem"]>["reason"], (name: string) => string>

/** Why Mako Cloud last refreshed a sign-in, where it tells something: held while this Mac slept, or for cloud Threads. */
const REFRESHED_BECAUSE = {
  schedule: "",
  returned: localWords(", as this Mac woke"),
  machines: ", for cloud Threads",
  operator: "",
  lapsing: "",
  "device-removed": localWords(", as a device was removed"),
} satisfies Record<NonNullable<CloudKeptSignIn["refreshedBecause"]>, string>

/** A sign-in that rotates: one for this Mac and the cloud, kept fresh there. */
function rotatingView(row: CloudSignInRow, name: string): RowView {
  const kept = row.kept
  if (row.status === "failed") return { detail: row.problem, negative: true }
  if (kept?.state === "needs-reconnect") return { detail: REFUSED[kept.problem?.reason ?? "revoked"](name), negative: true, signIn: true }
  if (row.status === "signed-out") return { detail: localWords("Not signed in on this Mac"), signIn: true }
  if (row.status === "offered") return { detail: kept?.label ? localWords(`Signed in as ${kept.label} on another device`) : localWords("Signed in on another device"), take: true }
  if (!kept) return { chip: { tone: "neutral", label: "Syncing" }, detail: row.label ?? undefined }
  const refreshed = `Refreshed ${formatAgo(kept.refreshedAt ?? kept.connectedAt)}${REFRESHED_BECAUSE[kept.refreshedBecause ?? "schedule"]}`
  // Held after a refresh whose answer was lost: its token may be spent, so the cloud never sends it again. This Mac's
  // own next refresh brings it back by itself; signing in again does now.
  if (kept.state === "retrying" && kept.problem?.reason === "interrupted")
    return { chip: { tone: "neutral", label: localWords("Held") }, detail: [kept.label, localWords(`A refresh's answer was lost, so Mako Cloud won't send that token again. ${name} on this Mac brings it back at its next refresh, or sign in again now.`)].filter(Boolean).join(" · "), signIn: true }
  if (kept.state === "retrying")
    return { chip: { tone: "neutral", label: "Retrying" }, detail: [kept.label, `${name} didn't answer; Mako Cloud tries again shortly`].filter(Boolean).join(" · ") }
  if (!kept.mine) return { chip: { tone: "neutral", label: localWords("From another Mac") }, detail: [kept.label, refreshed].filter(Boolean).join(" · ") }
  return { chip: { tone: "positive", label: "In sync" }, detail: [kept.label, refreshed].filter(Boolean).join(" · ") }
}

const SIGN_IN_CHIPS = {
  sent: { tone: "positive", label: "In the cloud" },
  waiting: { tone: "neutral", label: "Waiting" },
  offered: { tone: "neutral", label: "On another device" },
  "signed-out": { tone: "neutral", label: "Not signed in here" },
  failed: { tone: "negative", label: "Not sent" },
} satisfies Record<CloudSignInRow["status"], { tone: "positive" | "neutral" | "negative"; label: string }>

/** A key, sent as it is. */
function keyView(row: CloudSignInRow): RowView {
  if (row.status === "failed") return { detail: row.problem, negative: true }
  if (row.status === "signed-out") return { detail: row.note ?? localWords("Not signed in on this Mac"), signIn: true }
  if (row.status === "offered") return { detail: localWords("Your account has a key for it from another device"), take: true }
  if (row.elsewhere) return { chip: { tone: "neutral", label: localWords("From another device") }, detail: localWords("Machines use the sign-in another of your devices shared more recently. This one goes if it changes here.") }
  return { chip: SIGN_IN_CHIPS[row.status], detail: [row.label, lasts(row.expiresAt)].filter(Boolean).join(" · ") }
}

function CloudSignInRowView({ row }: { row: CloudSignInRow }) {
  const name = useThreads((state) => state.descriptors.find((entry) => entry.provider === row.harness)?.displayName) ?? row.harness
  const view = row.rotates ? rotatingView(row, name) : keyView(row)
  const busy = useCloudAccount((store) => store.busy === "share-sign-ins")
  return (
    <ListCardRow className="flex animate-enter items-center gap-3">
      <div className="flex size-8 shrink-0 items-center justify-center bg-fill-hover [&_svg]:size-4">
        <HarnessIcon harness={row.harness} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui font-medium">{name}</div>
        <p className={cn("mt-0.5 truncate text-label", view.negative ? "text-negative" : "text-faint")} title={view.detail}>
          {view.detail}
        </p>
      </div>
      {view.chip ? (
        <Chip tone={view.chip.tone} className="shrink-0 whitespace-nowrap">
          {view.chip.label}
        </Chip>
      ) : null}
      {view.take ? (
        <Action
          tone="solid"
          size="xs"
          disabled={busy}
          aria-label={localWords(`Use the account's ${name} sign-in on this Mac`)}
          onClick={() => void cloudAccount.takeSignIn(row.harness)}
        >
          Use here
        </Action>
      ) : null}
      {view.signIn ? (
        <Action
          tone={view.negative ? "solid" : "tonal"}
          size="xs"
          aria-label={localWords(`Sign in to ${name} on this Mac`)}
          onClick={() => openSettings("agents")}
        >
          Sign in
        </Action>
      ) : null}
    </ListCardRow>
  )
}

/** How long a sign-in in the cloud works before this Mac sends a fresh one. */
function lasts(expiresAt: string | null): string {
  if (!expiresAt) return "Doesn't lapse"
  const hours = hoursLeft(expiresAt)
  if (hours <= 0) return localWords("Lapsed; refreshing on this Mac")
  if (hours < 1) return `Good for ${Math.max(1, Math.round(hours * 60))} min`
  if (hours < 48) return `Good for ${Math.round(hours)} h`
  return `Good for ${Math.round(hours / 24)} days`
}

/** The rows are redrawn as the host checks, every minute, so this is never far behind. */
function hoursLeft(expiresAt: string | null): number {
  return expiresAt ? (Date.parse(expiresAt) - Date.now()) / 3_600_000 : Infinity
}

/**
 * The browsers signed in to the account on the cloud's pages. A browser signed in there can connect a new device to
 * the account with a click, so each is listed with what makes a stranger's stand out: which browser, where it signed
 * in and how, and where it was last used. Signing one out takes effect at once, and at the sign-in provider too.
 */
export function Browsers({ connection, account }: { connection: SignedIn["connection"]; account: string }) {
  const browsers = useCloudAccount((store) => store.browsers)
  const failure = useCloudAccount((store) => store.failure)
  const busy = useCloudAccount((store) => store.busy)
  const [confirming, setConfirming] = useState<string>()
  useEffect(() => {
    if (connection !== "connected") return
    return watchAccountDetail("browsers", account)
  }, [connection, account])
  if (!browsers) {
    return failure?.action === "browsers" ? (
      <div className="flex flex-col gap-2">
        <Eyebrow>Browsers</Eyebrow>
        <p className="px-1 text-label text-faint">The browsers signed in to your account couldn't be read: {failure.message}</p>
      </div>
    ) : null
  }
  const endingAll = busy === "end-browsers"
  return (
    <div className="flex flex-col gap-2" data-testid="account-browsers">
      <div className="flex items-center justify-between gap-3">
        <Eyebrow>Browsers</Eyebrow>
        {browsers.length > 1 ? (
          confirming === "all" ? (
            <div className="flex animate-enter items-center gap-1">
              <Action size="xs" disabled={endingAll} onClick={() => setConfirming(undefined)}>
                Cancel
              </Action>
              <Action size="xs" tone="danger" disabled={endingAll} onClick={() => void cloudAccount.endBrowsers().then((ok) => ok && setConfirming(undefined))}>
                {endingAll ? <Spinner /> : null}
                Sign out {browsers.length} browsers
              </Action>
            </div>
          ) : (
            <Action size="xs" disabled={Boolean(busy)} onClick={() => setConfirming("all")}>
              Sign out all
            </Action>
          )
        ) : null}
      </div>
      <ListCard>
        {browsers.length ? (
          browsers.map((session) => (
            <BrowserRow
              key={session.id}
              session={session}
              confirming={confirming === session.id ? "this" : confirming === "all" ? "all" : undefined}
              onConfirm={(next) => setConfirming(next ? session.id : undefined)}
            />
          ))
        ) : (
          <ListCardRow>
            <p className="text-ui text-muted-foreground">No browser is signed in to your account.</p>
          </ListCardRow>
        )}
      </ListCard>
      {failure?.action.startsWith("end-browser") ? (
        <Note tone="negative">{failure.message}</Note>
      ) : (
        <p className="px-1 text-label leading-relaxed text-faint">
          A browser signed in to your account can connect new devices to it. Signing one out takes effect at once; your devices stay signed in.
        </p>
      )}
    </div>
  )
}

/** `confirming`: this browser's sign-out is being confirmed in its row, or every browser's above the list. */
export function BrowserRow({ session, confirming, onConfirm }: { session: CloudBrowserSession; confirming: "this" | "all" | undefined; onConfirm: (confirming: boolean) => void }) {
  const busy = useCloudAccount((store) => store.busy)
  const ending = busy === `end-browser:${session.id}`
  const name = session.browser ? `${session.browser}${session.os ? ` on ${session.os}` : ""}` : session.os ? `A browser on ${session.os}` : "A browser"
  const signedIn = signedInLine(session)
  return (
    <ListCardRow className="flex items-center gap-3">
      <div className="flex size-8 shrink-0 items-center justify-center bg-fill-hover text-muted-foreground [&_svg]:size-4">
        <GlobeIcon />
      </div>
      <div className="min-w-0 flex-1">
        <span data-browser-name className="block truncate text-ui font-medium">{name}</span>
        {confirming ? (
          <p className="mt-0.5 truncate text-label text-caution">It will be signed out at once, and asked to sign in again.</p>
        ) : (
          <>
            <p className="mt-0.5 truncate text-label text-faint">{usedLine(session)}</p>
            <p className="truncate text-label text-faint" title={signedIn}>
              {signedIn}
            </p>
          </>
        )}
      </div>
      {confirming === "all" ? null : confirming ? (
        <div className="flex animate-enter items-center gap-1">
          <Action size="xs" disabled={ending} onClick={() => onConfirm(false)}>
            Cancel
          </Action>
          <Action size="xs" tone="danger" disabled={ending} onClick={() => void cloudAccount.endBrowser(session.id).then((ok) => ok && onConfirm(false))}>
            {ending ? <Spinner /> : null}
            Sign out
          </Action>
        </div>
      ) : (
        <Action size="xs" disabled={Boolean(busy)} onClick={() => onConfirm(true)}>
          Sign out
        </Action>
      )}
    </ListCardRow>
  )
}

/** A place as the cloud read it, in words: "Tokyo, Japan"; empty when it couldn't say. */
function placeWords(from: CloudBrowserSession["signedInFrom"]): string {
  if (!from) return ""
  let country = from.country
  try {
    if (country) country = new Intl.DisplayNames(undefined, { type: "region" }).of(country) ?? country
  } catch {
    // A code the runtime doesn't know is shown as it came.
  }
  return [from.city, country].filter(Boolean).join(", ")
}

/** "Used now from San Francisco, United States", or "Last used 3 hr ago from Osaka, Japan". */
function usedLine(session: CloudBrowserSession): string {
  const minutes = (Date.now() - new Date(session.lastSeenAt).getTime()) / 60_000
  const relative = formatRelative(session.lastSeenAt) || formatDay(session.lastSeenAt)
  const when = minutes < 10 ? "Used now" : /^\d/.test(relative) ? `Last used ${relative} ago` : `Last used ${relative}`
  const place = placeWords(session.lastSeenFrom)
  return place ? `${when} from ${place}` : when
}

/** "Signed in Oct 12 from San Francisco, United States, with GitHub". */
function signedInLine(session: CloudBrowserSession): string {
  const at = new Date(session.signedInAt)
  const when = at.toLocaleDateString(undefined, { month: "short", day: "numeric", year: at.getFullYear() === new Date().getFullYear() ? undefined : "numeric" })
  const place = placeWords(session.signedInFrom)
  return `Signed in ${when}${place ? ` from ${place}` : ""}${session.method ? `, ${SIGNED_IN_WITH[session.method]}` : ""}`
}

/** Offline shows only after the link has been down a while, and it reconnects by itself: the bead says it's trying. */
const CONNECTION_LABELS = { connected: "Connected", connecting: "Connecting", offline: "Offline" } satisfies Record<SignedIn["connection"], string>

function Note({ tone, className, children }: { tone: "caution" | "negative"; className?: string; children: string }) {
  return (
    <p
      role={tone === "negative" ? "alert" : "status"}
      className={cn(
        "px-3 py-2 text-ui leading-relaxed ring-1 ring-inset",
        tone === "caution" ? "bg-caution/8 text-caution ring-caution/20" : "bg-negative/8 text-negative ring-negative/20",
        className
      )}
    >
      {children}
    </p>
  )
}

function hostOf(cloud: string): string {
  return URL.canParse(cloud) ? new URL(cloud).host : cloud
}

function copy(text: string, what: string) {
  void navigator.clipboard.writeText(text).then(
    () => toast(`${what} copied`),
    () => toast.error(`The ${what.toLowerCase()} wasn't copied`)
  )
}
