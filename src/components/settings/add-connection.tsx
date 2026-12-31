import { openAccountRow } from "@/state/account-row"
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, CopyIcon, ExternalLinkIcon, KeyRoundIcon, LaptopMinimalIcon, SearchIcon, ServerIcon, XIcon } from "lucide-react"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { pressedAnchor } from "@/lib/pressed-anchor"
import { FIELD, Action, Check, Eyebrow, IconAction } from "@/components/ui/kit"
import { HarnessIcon, ProviderIcon } from "@/components/ui/provider-icon"
import { Spinner } from "@/components/ui/spinner"
import { useCopy } from "@/components/ui/use-copy"
import { formatTokens } from "@/lib/format"
import { harnessLabel, useHarnessIdentity } from "@/lib/harness-label"
import { cn } from "@/lib/utils"
import { accounts, useAccounts } from "@/state/accounts"
import { providers } from "@/state/providers"
import { desktop } from "@/state/desktop"
import { modelConnections, useModelConnections } from "@/state/model-connections"
import {
  MODEL_CONNECTION_PROVIDERS,
  type ConnectionModel,
  type ModelConnectionCheck,
  type ModelConnectionProvider,
} from "@mako/host/contracts/model-connections"
import { routeAccepted, type HarnessModelRoutes } from "@mako/host/contracts/model-routes"
import { localWords } from "@mako/protocol/computer-words"
import { connectionGroups, connectionSubmit, keepAllStep, keptWords, providerRowStatus } from "@/lib/model-connection-rows"

const inputClass = cn(FIELD, "h-9 w-full")

/** A provider's mark: its brand where Mako has one, the harness's for a subscription, else what it is. */
export function ConnectionMark({ provider, className = "size-3.5" }: { provider: ModelConnectionProvider | undefined; className?: string }) {
  if (provider?.openCodeProvider) return <ProviderIcon provider={provider.openCodeProvider === "github-copilot" ? "github" : provider.openCodeProvider} tinted={false} className={className} />
  if (provider?.harness) return <HarnessIcon harness={provider.harness} tinted={false} className={className} />
  if (provider?.kind === "local" && provider.id === "local") return <LaptopMinimalIcon className={cn(className, "text-faint")} />
  if (provider?.kind === "custom") return <ServerIcon className={cn(className, "text-faint")} />
  return <ProviderIcon provider={provider?.id ?? "?"} tinted={false} className={className} />
}

export function MarkTile({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center bg-fill-hover">
      {children}
    </span>
  )
}

/** What a subscription row says of the person's sign-ins, and whether the harness signs in another here. */
function useSubscription(provider: ModelConnectionProvider) {
  const info = useAccounts((state) => state.providers.find((entry) => entry.provider === provider.harness))
  const signedIn = useAccounts((state) => state.accounts.filter((account) =>
    account.harness === provider.harness && account.authType !== "api" && !account.missing && !account.signedOut &&
    (provider.openCodeProvider ? account.providerId === provider.openCodeProvider && account.authType === "oauth" : true)
  ).length)
  const addable = info?.mode === "selectable" && (provider.openCodeProvider
    ? info.kinds?.some((kind) => kind.id === provider.openCodeProvider && kind.browser && !kind.fields.length) === true
    : info.nativeLogin === true)
  return { info, signedIn, addable }
}

/**
 * Add a connection: every way to pay for models in one searchable list.
 * Subscriptions open their harness's own sign-in; a gateway, a local server
 * or an endpoint is checked for its models, then kept once and routed to
 * every harness whose adapter takes it.
 */
export function AddConnection({ target, onClose }: { target?: HarnessModelRoutes; onClose: () => void }) {
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<ModelConnectionProvider | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  // Mounted by the press on Add a connection: it opens there.
  const [anchor] = useState(pressedAnchor)
  useEffect(() => {
    accounts.load()
    void modelConnections.detectLocal()
  }, [])

  const choices = target ? MODEL_CONNECTION_PROVIDERS.filter((provider) => provider.kind === "subscription"
    ? provider.harness === target.harness && provider.openCodeProvider
    : routeAccepted(target.routes, provider.kind, provider.wire ?? "openai-chat")
  ) : MODEL_CONNECTION_PROVIDERS
  const groups = connectionGroups(query, choices)
  const pick = (provider: ModelConnectionProvider, addable: boolean) => {
    if (provider.kind === "subscription" && addable && provider.harness) {
      onClose()
      if (!target) openAccountRow(provider.harness)
      void accounts.signIn(provider.harness, undefined, provider.openCodeProvider ? { id: provider.openCodeProvider, fields: {} } : undefined)
      return
    }
    setPicked(provider)
  }

  return (
    <AnchoredPopover
      open
      onOpenChange={(open) => { if (!open && !busy) onClose() }}
      anchor={anchor}
      align="end"
      className="max-h-[min(40rem,88vh)] w-[min(32rem,calc(100vw-24px))]"
      onOpenAutoFocus={(event) => {
        event.preventDefault()
        search.current?.focus()
      }}
      >
      {picked ? (
        picked.kind === "subscription" ? (
          <SubscriptionDetail provider={picked} onBack={() => setPicked(null)} onClose={onClose} />
        ) : (
          <ConnectionForm provider={picked} onBusy={setBusy} onBack={() => setPicked(null)} onClose={onClose} />
        )
      ) : (
        <>
          <header className="flex items-center gap-3 px-5 pt-5 pb-3">
            <AnchoredTitle className="flex-1">{target ? `Add provider to ${harnessLabel(target.harness)}` : "Add a connection"}</AnchoredTitle>
            <IconAction label="Close" onClick={onClose}>
              <XIcon />
            </IconAction>
          </header>
          <div className="px-5 pb-3">
            <label className="flex h-8 items-center gap-2 bg-surface px-2.5 focus-within:ring-border">
              <SearchIcon className="size-3.5 shrink-0 text-faint" />
              <input
                ref={search}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search providers, gateways and servers"
                aria-label="Search connections"
                className="min-w-0 flex-1 bg-transparent text-ui text-foreground placeholder:text-faint focus:outline-none"
              />
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
            {groups.map(({ rows, ...group }) => {
              return (
                <section key={group.kind} aria-label={group.title} className="pt-2 pb-1">
                  <Eyebrow className="px-2 pb-0.5">{group.title}</Eyebrow>
                  <p className="px-2 pb-1.5 text-label text-muted-foreground">{group.note}</p>
                  {rows.map((provider) => (
                    <ProviderRow key={provider.id} provider={provider} onPick={pick} />
                  ))}
                </section>
              )
            })}
            {!groups.length ? (
              <p className="px-2 py-8 text-center text-ui text-faint">
                Nothing matches. A custom endpoint takes any OpenAI-compatible URL.
              </p>
            ) : null}
          </div>
        </>
      )}
    </AnchoredPopover>
  )
}

export function ProviderRow({ provider, onPick }: { provider: ModelConnectionProvider; onPick: (provider: ModelConnectionProvider, addable: boolean) => void }) {
  useHarnessIdentity()
  const subscription = useSubscription(provider)
  const multiple = provider.kind === "custom" || (provider.kind === "local" && provider.urlHint)
  const saved = useModelConnections((state) => multiple ? undefined : state.snapshot?.connections.find((connection) => connection.provider === provider.id))
  const connected = Boolean(saved)
  const local = useModelConnections((state) => state.local?.find((server) => server.provider === provider.id))
  const detecting = useModelConnections((state) => provider.kind === "local" && provider.key === "none" && state.local === undefined)

  const { status, action } = providerRowStatus(provider, { signedIn: subscription.signedIn, addable: subscription.addable, connected, local })

  const issue = useModelConnections((state) => saved && state.snapshot?.issues.some((entry) => entry.id === saved.id))
  const stateLabel = saved && !saved.enabled ? "Off" : issue ? "Check connection" : status ?? (provider.openCodeProvider && !subscription.addable ? "Terminal" : undefined)
  return (
    <button
      type="button"
      disabled={connected}
      onClick={() => onPick(provider, subscription.addable)}
      className="pressable group/row flex w-full items-center gap-3 px-2 py-2 text-left outline-none hover:bg-fill-hover focus-visible:bg-fill-hover disabled:pointer-events-none disabled:opacity-60"
    >
      <MarkTile><ConnectionMark provider={provider} /></MarkTile>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium">{provider.name}</span>
        <span className="block truncate text-label text-faint">{provider.description}</span>
      </span>
      {detecting && !saved ? <Spinner className="size-3.5 text-faint" aria-label="Looking for the server" /> : null}
      {stateLabel ? (
        <span className={cn("flex shrink-0 items-center gap-1 text-label", local?.running || subscription.signedIn || connected ? "text-muted-foreground" : "text-faint")}>
          {subscription.signedIn || (saved && saved.enabled && !issue) ? <CheckIcon className="size-3.5" /> : null}
          {stateLabel}
        </span>
      ) : null}
      {connected ? null : action ? <span className="shrink-0 text-label text-muted-foreground group-hover/row:text-foreground">{action}</span> : <ChevronRightIcon className="size-3.5 shrink-0 text-faint" />}
    </button>
  )
}

function PaneHeader({ provider, title, onBack, onClose, disabled }: { provider: ModelConnectionProvider; title: string; onBack: () => void; onClose: () => void; disabled?: boolean }) {
  return (
    <header className="flex items-center gap-2 px-4 pt-4 pb-3">
      <IconAction label="Back to all connections" disabled={disabled} onClick={onBack}>
        <ArrowLeftIcon />
      </IconAction>
      <MarkTile><ConnectionMark provider={provider} /></MarkTile>
      <AnchoredTitle className="flex-1 truncate">{title}</AnchoredTitle>
      <IconAction label="Close" disabled={disabled} onClick={onClose}>
        <XIcon />
      </IconAction>
    </header>
  )
}

/** A subscription its harness signs in to outside Mako: the command, and that Mako picks it up. */
export function SubscriptionDetail({ provider, onBack, onClose }: { provider: ModelConnectionProvider; onBack: () => void; onClose: () => void }) {
  useHarnessIdentity()
  const { info, signedIn } = useSubscription(provider)
  const command = info?.loginCommand && provider.openCodeProvider ? `${info.loginCommand} ${provider.openCodeProvider}` : info?.loginCommand
  const [checked, setChecked] = useState<"loading" | "done" | "failed">()
  const refresh = async () => {
    if (!provider.harness) return
    setChecked("loading")
    try {
      await Promise.all([accounts.reload(provider.harness), providers.load(provider.harness, true)])
      setChecked("done")
    } catch {
      setChecked("failed")
    }
  }
  const { copied, copy } = useCopy(command ?? "")
  const harness = harnessLabel(provider.harness ?? "")
  return (
    <>
      <PaneHeader provider={provider} title={provider.name} onBack={onBack} onClose={onClose} />
      <div className="flex flex-col gap-4 px-5 pb-5">
        <p className="text-ui leading-relaxed text-muted-foreground">
          {provider.openCodeProvider
            ? `${provider.name} signs in through ${harness}'s own login. Mako can’t start this plan’s sign-in here. Run this command in a terminal, then refresh models.`
            : `${harness} keeps this login itself. Run this in a terminal to sign in; Mako picks the account up.`}
        </p>
        {command ? (
          <div className="flex items-center gap-2 bg-raised px-3 py-2">
            <code className="min-w-0 flex-1 wrap-anywhere font-mono text-code text-foreground">{command}</code>
            <Action size="xs" onClick={() => void copy()}>
              {copied ? <CheckIcon /> : <CopyIcon className="text-faint" />}
              {copied ? "Copied" : "Copy"}
            </Action>
          </div>
        ) : null}
        {signedIn ? (
          <p className="flex items-center gap-1.5 text-label text-muted-foreground">
            <CheckIcon className="size-3.5" />
            {`${harness} is signed in to ${provider.name}.`}
          </p>
        ) : null}
        {checked === "failed" ? <p role="alert" className="text-label text-negative">Couldn’t load models. Check the connection and refresh again.</p> : null}
        {checked === "done" && !signedIn ? <p role="status" className="text-label text-muted-foreground">Couldn’t confirm this plan. Check the login in your terminal and refresh again.</p> : null}
        <div className="flex justify-end gap-2">
          <Action disabled={checked === "loading"} onClick={() => void refresh()}>{checked === "loading" ? "Refreshing…" : "Refresh models"}</Action>
          <Action tone="solid" onClick={onClose}>Done</Action>
        </div>
      </div>
    </>
  )
}

/** A key's host, as "Create a key at …" names it. */
function keyHost(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return null
  }
}

/**
 * A gateway, local server or endpoint: its URL and key, Check access listing
 * what it serves, and which of those models to keep.
 */
function ConnectionForm({ provider, onBusy, onBack, onClose }: { provider: ModelConnectionProvider; onBusy: (busy: boolean) => void; onBack: () => void; onClose: () => void }) {
  const key = useRef<HTMLInputElement>(null)
  const [hasKey, setHasKey] = useState(false)
  const editableUrl = Boolean(provider.urlHint) || provider.kind === "custom"
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "")
  const [name, setName] = useState("")
  const [checking, setChecking] = useState(false)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [check, setCheck] = useState<ModelConnectionCheck | null>(null)
  const [kept, setKept] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState("")
  const version = useRef(0)
  const working = checking || adding
  useEffect(() => {
    onBusy(adding)
  }, [onBusy, adding])
  const needsKey = provider.key === "required"
  const host = provider.keyUrl ? keyHost(provider.keyUrl) : null
  useHarnessIdentity()
  const declared = useModelConnections((state) => state.snapshot?.harnesses)
  const takenBy = (declared ?? []).filter(({ routes }) => routeAccepted(routes, provider.kind, provider.wire ?? "openai-chat")).map(({ harness }) => harnessLabel(harness))

  const invalidate = () => {
    version.current += 1
    setChecking(false)
    setFilter("")
    setCheck(null)
    setError(null)
  }

  const runCheck = async () => {
    const current = ++version.current
    setChecking(true)
    setError(null)
    try {
      const result = await modelConnections.check({ provider: provider.id, baseUrl: baseUrl || undefined, apiKey: key.current?.value || undefined })
      if (current !== version.current) return
      setCheck(result)
      // Rechecking a provider must not silently restore models the person unchecked.
      const previous = new Set(check?.models.map((model) => model.id))
      setKept(new Set(result.models.filter((model) => !previous.has(model.id) || kept.has(model.id)).map((model) => model.id)))
      if (result.models.length <= 8) setFilter("")
    } catch (caught) {
      if (current === version.current) {
        setCheck(null)
        setFilter("")
        setError(caught instanceof Error ? caught.message : "Couldn't check access. Try again.")
      }
    } finally {
      if (current === version.current) setChecking(false)
    }
  }

  // A server Mako found on its usual port is checked as the form opens: there's nothing to enter first.
  const local = useModelConnections((state) => state.local?.find((server) => server.provider === provider.id))
  const autoChecked = useRef(false)
  useEffect(() => {
    if (autoChecked.current || !local?.running) return
    autoChecked.current = true
    queueMicrotask(() => void runCheck())
  })

  const add = async () => {
    if (!check) return
    setAdding(true)
    setError(null)
    try {
      await modelConnections.add({
        provider: provider.id,
        baseUrl: baseUrl || undefined,
        apiKey: key.current?.value || undefined,
        name: name.trim() || undefined,
        models: check.models.filter((model) => kept.has(model.id)),
      })
      if (key.current) key.current.value = ""
      onClose()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The connection wasn't added. Try again.")
    } finally {
      setAdding(false)
    }
  }

  const submit = connectionSubmit({ checking, adding, check, kept: kept.size, needsKey, hasKey, editableUrl, baseUrl })
  const locked = useModelConnections((state) => state.snapshot?.secureStorage === false) && (needsKey || hasKey)
  const disabled = locked || submit.disabled

  return (
    <>
      <PaneHeader provider={provider} title={`Connect ${provider.name}`} onBack={onBack} onClose={onClose} disabled={adding} />
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault()
          if (!disabled) void (check ? add() : runCheck())
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-4">
          {check ? (
            <div className="flex items-center justify-between gap-2 text-label">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground"><CheckIcon className="size-3.5" />Access checked</span>
              <Action size="xs" disabled={working} onClick={invalidate}>Edit connection</Action>
            </div>
          ) : <p className="text-label leading-relaxed text-muted-foreground">{provider.description}.</p>}
          <fieldset disabled={adding} className={cn("min-w-0 flex-col gap-4 disabled:opacity-60", check ? "hidden" : "flex")}>
            {provider.kind === "custom" ? (
              <label className="flex flex-col gap-2 text-ui font-medium">
                Name
                <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} placeholder="My endpoint" autoComplete="off" spellCheck={false} className={inputClass} />
              </label>
            ) : null}
            {editableUrl ? (
              <label className="flex flex-col gap-2 text-ui font-medium">
                Base URL
                <input
                  type="url"
                  required
                  value={baseUrl}
                  autoFocus={!needsKey}
                  onChange={(event) => {
                    invalidate()
                    setBaseUrl(event.target.value)
                  }}
                  placeholder={provider.urlHint ?? provider.baseUrl}
                  spellCheck={false}
                  autoComplete="off"
                  className={inputClass}
                />
              </label>
            ) : (
              <p className="text-label text-faint">
                <span className="text-muted-foreground">Endpoint</span> <span className="font-mono text-code">{provider.baseUrl}</span>
              </p>
            )}
            {provider.key !== "none" ? (
              <label className="flex flex-col gap-2 text-ui font-medium">
                <span className="flex items-center gap-2">
                  <KeyRoundIcon className="size-3.5 text-faint" />
                  API key{needsKey ? "" : " (if the server asks for one)"}
                </span>
                <input
                  ref={key}
                  type="password"
                  autoFocus={needsKey}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={16_384}
                  placeholder={`Paste your ${provider.name} key`}
                  aria-describedby="connection-key-note"
                  onChange={(event) => {
                    invalidate()
                    setHasKey(Boolean(event.target.value.trim()))
                  }}
                  className={inputClass}
                />
                <span id="connection-key-note" className="flex flex-col items-start gap-0.5 text-label leading-relaxed font-normal text-faint">
                  {provider.keyUrl && host ? (
                    <button type="button" onClick={() => void desktop.openUrl(provider.keyUrl ?? "")} className="pressable inline-flex items-center gap-1 text-muted-foreground hover:text-foreground">
                      Create a key at {host}
                      <ExternalLinkIcon className="size-3" />
                    </button>
                  ) : null}
                  <span>{localWords("Encrypted on this Mac with the system key store, and sent only to this endpoint.")}</span>
                </span>
              </label>
            ) : null}
          </fieldset>
          {check ? <ModelChecklist check={check} kept={kept} filter={filter} onFilter={setFilter} onKept={setKept} disabled={working} /> : null}
          {locked ? <p role="alert" className="text-label text-caution">Unlock your keychain and reopen Accounts to save a key.</p> : null}
          {error ? <p role="alert" className="text-ui leading-relaxed text-negative">{error}</p> : null}
        </div>
        <footer className="flex flex-col gap-3 px-5 py-4">
          <p className="text-label leading-relaxed text-faint">
            {check
              ? takenBy.length
                ? `Available to ${takenBy.join(" and ")} on this device. Your default stays the same.`
                : "No agent supports this connection yet."
              : "Check access to preview models before saving. Mako sends no prompt."}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            {check ? (
              <Action disabled={working} onClick={() => void runCheck()}>Check again</Action>
            ) : (
              <Action onClick={onBack} disabled={adding}>Cancel</Action>
            )}
            <Action
              type="submit"
              tone="solid"
              disabled={disabled}
            >
              {working ? <Spinner /> : null}
              {submit.label}
            </Action>
          </div>
        </footer>
      </form>
    </>
  )
}

function ModelChecklist({ check, kept, filter, onFilter, onKept, disabled }: {
  check: ModelConnectionCheck
  kept: Set<string>
  filter: string
  onFilter: (value: string) => void
  onKept: (next: Set<string>) => void
  disabled: boolean
}) {
  const term = filter.trim().toLowerCase()
  const shown = useMemo(
    () => check.models.filter((model) => !term || `${model.id} ${model.name ?? ""}`.toLowerCase().includes(term)),
    [check.models, term]
  )
  const toggle = (model: ConnectionModel) => {
    const next = new Set(kept)
    if (next.has(model.id)) next.delete(model.id)
    else next.add(model.id)
    onKept(next)
  }
  const words = keptWords(check, kept, shown.map((model) => model.id), Boolean(term))
  return (
    <section aria-label="Models" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span role="status" className="text-ui font-medium">
          {words.count}
        </span>
        {words.toggle ? (
          <Action
            size="xs"
            disabled={disabled}
            onClick={() => onKept(keepAllStep(kept, shown.map((model) => model.id)))}
          >
            {words.toggle}
          </Action>
        ) : null}
      </div>
      {check.notice ? <p className="text-label text-caution">{check.notice}</p> : null}
      {check.models.length > 8 ? (
        <label className="flex h-7 items-center gap-2 bg-surface px-2 focus-within:ring-border">
          <SearchIcon className="size-3.5 shrink-0 text-faint" />
          <input
            value={filter}
            onChange={(event) => onFilter(event.target.value)}
            placeholder="Filter models"
            aria-label="Filter models"
            className="min-w-0 flex-1 bg-transparent text-ui text-foreground placeholder:text-faint focus:outline-none"
          />
        </label>
      ) : null}
      {check.models.length ? (
        <ul className="max-h-56 overflow-y-auto bg-raised py-1">
          {shown.map((model) => (
            <li key={model.id}>
              <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 hover:bg-fill-hover">
                <Check label={model.name ?? model.id} checked={kept.has(model.id)} disabled={disabled} onChange={() => toggle(model)} />
                <span className="min-w-0 flex-1 wrap-anywhere text-ui">
                  {model.name ?? model.id}
                  {model.name && model.name !== model.id ? <span className="block text-label text-muted-foreground">{model.id}</span> : null}
                </span>
                {model.contextTokens ? <span className="shrink-0 text-label text-faint">{formatTokens(model.contextTokens)}</span> : null}
              </label>
            </li>
          ))}
          {!shown.length ? <li className="px-3 py-3 text-center text-label text-faint">No model matches.</li> : null}
        </ul>
      ) : null}
    </section>
  )
}
