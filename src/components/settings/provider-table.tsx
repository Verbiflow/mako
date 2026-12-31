import { localWords } from "@mako/protocol/computer-words"
import { useEffect, useState } from "react"
import { ChevronDownIcon, RefreshCwIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import { Action, Chip } from "@/components/ui/kit"
import { HarnessIcon } from "@/components/ui/provider-icon"
import { providers, useProviders } from "@/state/providers"
import { accounts, useAccounts } from "@/state/accounts"
import {
  connectionFor,
  providerConnections,
  useProviderConnections,
} from "@/state/provider-connections"
import {
  ConnectionControls,
  ConnectionKeyForm,
  ConnectionNotes,
  ConnectionStatus,
} from "./provider-connections"
import { ProviderAccounts } from "./provider-accounts"
import { HarnessCapabilities } from "./harness-capabilities"
import { RemoveDownload, InstallRow, RuntimeRow, RuntimeStatus, RuntimeVersion, InstallationDetails } from "./harness-updates"
import { Collapse } from "@/components/ui/collapse"
import { runtimeBusy, runtimeRows, runtimeSpeaks } from "@/lib/runtime-updates"
import { cn } from "@/lib/utils"
import { accountRowId, accountRowOpened, useAccountRowRequested } from "@/state/account-row"
import { SetUpAll } from "./set-up-all"
import { harnessSlot } from "@/lib/account-rows"

interface Agent {
  id: string
  name: string
  how: string
}

/**
 * Settings › Accounts' agents: one block a harness, in the person's order. Each block's header names it, its version
 * quietly, and one state or action on the right (`harnessSlot`); its accounts are always in view under it, then the
 * ways to add another, and the installation's details behind Details.
 */
export function ProviderTable({
  harnesses,
  availability,
}: {
  harnesses: Agent[]
  availability: Record<string, boolean> | null
}) {
  const updates = useProviders((state) => state.runtimeUpdates)
  const busy = runtimeBusy(updates)
  const [refreshing, setRefreshing] = useState(false)
  const refresh = async () => {
    setRefreshing(true)
    try {
      await Promise.all([
        accounts.reload(),
        providerConnections.reload(),
        providers.loadRuntimeUpdates(true),
        providers.loadAll(true).then(() => providers.loadStatus()),
      ])
    } finally {
      setRefreshing(false)
    }
  }
  return (
    <div className="@container flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-ui font-medium">Agents</span>
        <span className="flex items-center gap-1">
          <SetUpAll harnesses={harnesses} availability={availability} />
          <Action
            size="xs"
            disabled={refreshing || busy}
            onClick={() => void refresh()}
          >
            <Spinner icon={RefreshCwIcon} turning={refreshing || busy} />
            {refreshing || busy ? "Checking…" : "Refresh"}
          </Action>
        </span>
      </div>
      <div
        role="list"
        aria-label="Agent connections"
        className="flex flex-col gap-2"
      >
        {harnesses.map((agent) => (
          <ProviderRow
            key={agent.id}
            agent={agent}
            installed={
              availability === null ? null : Boolean(availability[agent.id])
            }
          />
        ))}
      </div>
    </div>
  )
}

function ProviderRow({
  agent,
  installed,
}: {
  agent: Agent
  installed: boolean | null
}) {
  const connection = useProviderConnections((state) =>
    connectionFor(state, agent.id)
  )
  const connectionBusy = useProviderConnections((state) => state.busy)
  const connectionLoaded = useProviderConnections((state) => state.loadedAt)
  const accountProvider = useAccounts((state) =>
    state.providers.find((provider) => provider.provider === agent.id)
  )
  const providerAccounts = useAccounts((state) =>
    state.accounts.filter((account) => account.harness === agent.id)
  )
  const accountsLoaded = useAccounts((state) => state.loadedAt)
  const updates = useProviders((state) => state.runtimeUpdates)
  const runtimes = runtimeRows(updates)
    .filter(([id, info]) => (info.provider ?? id) === agent.id)
    .sort(
      ([, a], [, b]) => Number(Boolean(b.primary)) - Number(Boolean(a.primary))
    )
  // Mako's copy, or the install it runs, comes first; the person's own installs beside it are never the row's.
  const primary = runtimes.find(([, info]) => !info.theirs)
  const others = runtimes.filter((runtime) => runtime !== primary)
  const missing = updates?.[agent.id]
  const installable =
    !primary && missing && !missing.binary && missing.checkedAt !== undefined
      ? missing
      : undefined
  const [details, setDetails] = useState(false)
  const signingIn = useAccounts((state) => state.signIn?.harness === agent.id && state.signIn.phase !== "failed")
  // Another page asked for this block (Usage's meters, Your models): its accounts are already in view, so being asked
  // for is only heard, once.
  const requested = useAccountRowRequested(agent.id)
  useEffect(() => {
    if (requested) accountRowOpened()
  }, [requested])
  const [keyOpen, setKeyOpen] = useState(false)
  const selected = providerAccounts.find((account) => account.active)
  // Not installed comes first: signing in to a harness that isn't here yet is the step after its Install.
  const notInstalled = Boolean(installable) || (installed === false && !primary)
  const needsSignIn = !notInstalled && (connection
    ? connection.state.status === "signed-out"
    : Boolean(accountProvider && providerAccounts.length === 0))
  const browserOnly =
    connection?.actions?.length &&
    !connection.actions.includes("sign-in-key") &&
    connection.actions.includes("sign-in-browser")
  const signsInHere = needsSignIn && (browserOnly || (!connection && accountProvider?.nativeLogin === true))
  const slot = harnessSlot({
    notInstalled,
    signingIn,
    selectedMissing: Boolean(selected?.missing),
    needsSignIn: signsInHere,
    signedIn: providerAccounts.length > 0 || connection?.state.status === "signed-in",
  })
  const working = connectionBusy?.provider === agent.id
  // Everything the block shows is read again: the sign-in and the installation beside it.
  const [rechecking, setRechecking] = useState(false)
  const recheck = async () => {
    setRechecking(true)
    try {
      await Promise.all([accounts.reload(), providerConnections.reload(), providers.loadRuntimeUpdates(true)])
    } finally {
      setRechecking(false)
    }
  }
  const signIn = () => {
    if (connection && browserOnly) void providerConnections.act(connection.provider, { kind: "sign-in-browser" })
    else void accounts.signIn(agent.id)
  }
  // What the header says after the name when there's no version to show: not installed, not signed in, or still asking.
  const subtitle = notInstalled
    ? "Not installed"
    : !accountProvider && !connection
      ? installed === null || !connectionLoaded ? "Checking…" : "Uses your existing CLI login"
      : needsSignIn && !connection
        ? accountsLoaded ? "Not signed in" : "Checking…"
        : undefined
  const detailsId = `provider-${agent.id}-details`
  const slotView =
    slot.kind === "ready" ? <Chip tone="positive" data-harness-slot="ready"><span className="size-1.5 rounded-full bg-current" />Ready</Chip>
      : slot.kind === "signing-in" ? <Chip tone="attention" data-harness-slot="signing-in"><span className="size-1.5 rounded-full bg-current" />Signing in</Chip>
        : slot.kind === "choose" ? <Chip tone="caution" data-harness-slot="choose"><span className="size-1.5 rounded-full bg-current" />Choose an account</Chip>
          : slot.kind === "sign-in" ? (
            <Action size="xs" tone="tonal" data-harness-slot="sign-in" disabled={Boolean(connectionBusy)} onClick={signIn}>
              Sign in
            </Action>
          ) : null
  return (
    <div role="listitem" aria-label={agent.name} id={accountRowId(agent.id)} className="scroll-mt-4 bg-raised">
      <div className="flex min-h-12 items-center gap-3 py-2 pr-3 pl-4">
        <span className="flex size-7 shrink-0 items-center justify-center bg-fill-hover text-muted-foreground">
          <HarnessIcon harness={agent.id} className="size-4" />
        </span>
        <span className="shrink-0 text-ui font-medium">{agent.name}</span>
        {primary ? (
          <RuntimeVersion runtimeId={primary[0]} provider={agent.id} info={primary[1]} note={subtitle}>{slotView}</RuntimeVersion>
        ) : (
          <>
            {subtitle ? <span className="truncate text-label text-faint">{subtitle}</span> : null}
            <span className="min-w-0 flex-1" />
            {slotView}
          </>
        )}
        <Action
          size="xs"
          tone="ghost"
          aria-label={`${details ? "Hide" : "Show"} ${agent.name} details`}
          aria-expanded={details}
          aria-controls={detailsId}
          onClick={() => setDetails(!details)}
          className="text-faint"
        >
          <ChevronDownIcon className={cn("transition-transform motion-reduce:transition-none", details && "rotate-180")} />
        </Action>
      </div>
      {connection || notInstalled || (primary && runtimeSpeaks(primary[1])) ? (
        <div className="flex flex-col gap-2 px-4 pb-2.5">
          {primary ? <RuntimeStatus info={primary[1]} /> : null}
          {installable ? (
            <InstallRow
              runtimeId={agent.id}
              name={agent.name}
              info={installable}
              onInstalled={() => undefined}
            />
          ) : notInstalled ? (
            <span className="text-label text-faint">Install the CLI to use this agent.</span>
          ) : null}
          {connection && !notInstalled ? (
            <>
              {working ? (
                <p role="status" className="text-label text-muted-foreground">
                  {connectionBusy.action === "sign-in-browser"
                    ? "Complete sign-in in your browser. This will refresh when you’re connected."
                    : "Updating connection…"}
                </p>
              ) : null}
              <div className="text-label text-muted-foreground"><ConnectionStatus connection={connection} /></div>
              <ConnectionControls
                connection={connection}
                keyOpen={keyOpen}
                onPasteKey={() => {
                  providerConnections.dismissFailure(connection.provider)
                  setKeyOpen(true)
                }}
              />
              {keyOpen ? (
                <ConnectionKeyForm connection={connection} onClose={() => setKeyOpen(false)} />
              ) : null}
              <ConnectionNotes connection={connection} keyOpen={keyOpen} />
            </>
          ) : null}
        </div>
      ) : null}
      {accountProvider && !notInstalled ? (
        <ProviderAccounts providerId={agent.id} hint={!connection} />
      ) : !connection && !notInstalled && installed !== null ? (
        <p className="px-4 pb-2.5 text-label text-muted-foreground">
          {agent.name} uses the sign-in of its own CLI.
        </p>
      ) : null}
      {/* Details: the other installations beside Mako's, what works in Mako, and where this one is. */}
      <Collapse open={details}>
        <div id={detailsId} className="flex flex-col gap-3 px-4 pt-1 pb-3">
          {details && primary?.[1].download === "removable" && primary[1].installed && !primary[1].phase ? (
            <RemoveDownload key={primary[1].installed} provider={agent.id} name={agent.name} version={primary[1].installed} />
          ) : null}
          {others.length ? (
            // Two copies is when a path helps: it says which one new conversations run.
            <div className="space-y-2">
              <p className="text-label text-muted-foreground">
                {others.every(([, info]) => info.theirs)
                  ? localWords("Also on this Mac, yours. Mako runs its own copy and leaves these as they are.")
                  : "Also installed. New conversations use the version in the header; older ones may use these."}
              </p>
              {others.map(([id, info]) => (
                <div key={id} className="space-y-1">
                  <RuntimeRow runtimeId={id} provider={agent.id} info={info} />
                  {info.binary ? (
                    <p className="font-mono text-code break-all text-faint">{info.binary}</p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
          <HarnessCapabilities harness={agent.id} />
          {primary ? <InstallationDetails info={primary[1]} /> : null}
          <Action
            size="xs"
            className="-ml-1.5 self-start font-normal"
            disabled={Boolean(connectionBusy) || rechecking}
            aria-busy={rechecking}
            onClick={() => void recheck()}
          >
            {rechecking ? "Checking…" : "Check sign-in and version again"}
          </Action>
        </div>
      </Collapse>
    </div>
  )
}
