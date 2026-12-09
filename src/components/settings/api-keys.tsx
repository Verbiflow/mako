import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowUpRightIcon, CheckIcon, ChevronRightIcon, CopyIcon, KeyRoundIcon } from "lucide-react"
import { API_SCOPES, ApiAccessSchema, type ApiAccess, type ApiKey, type ApiScope } from "@mako/protocol/public-api"
import { Action, Check, Chip, Field, ListCard, ListCardRow, MendLine, Segmented, Select } from "@/components/ui/kit"
import { AnchoredPopover, AnchoredTitle } from "@/components/ui/anchored"
import { Collapse } from "@/components/ui/collapse"
import { Spinner } from "@/components/ui/spinner"
import { openSettings } from "@/lib/open-settings"
import { cn } from "@/lib/utils"
import { said } from "@/state/cloud-access"
import {
  ACCESS_CHOICES,
  accessWords,
  curlSnippet,
  EXPIRIES,
  expired,
  expiresAt,
  expiryWords,
  KEY_DEFAULTS,
  lastUsedWords,
  madeKey,
  maskedKey,
  MCP_DOCS_URL,
  mcpSnippet,
  placesWords,
  SCOPE_WORDS,
  scopesWords,
  agoWords,
  useApiKeys,
  useMadeKey,
  type ApiKeyDevice,
  type ApiKeysClient,
  type Expiry,
} from "@/state/api-keys"

/** How the section is drawn: a Mac's or a laptop browser's rows, or a finger's (a phone, an iPad). */
export type ApiKeysLayout = "desk" | "touch"

/**
 * Settings › Integrations › API keys: make a key in one click and a name, see its secret once with a ready-to-run
 * example, list the account's keys with when each was last used, and revoke one at its row. The same on every client;
 * `client` is how this one reaches the account, `devices` the person's devices a key can send runs to, `blocked` what
 * stands in the way of reading the account at all, with the one action that clears it.
 */
export function ApiKeysSettings({ client, devices, blocked, layout = "desk", openUrl }: {
  client: ApiKeysClient
  /** Undefined until read. */
  devices: readonly ApiKeyDevice[] | undefined
  blocked?: ReactNode
  layout?: ApiKeysLayout
  openUrl: (url: string) => void
}) {
  return (
    <div className="flex flex-col gap-3" data-api-keys={blocked ? "blocked" : "account"}>
      {blocked ?? <KeysPage client={client} devices={devices} touch={layout === "touch"} />}
      <p className="text-label leading-relaxed text-faint">
        MCP clients such as Claude Code, Cursor and Codex sign in with OAuth and need no key.{" "}
        <button type="button" data-api-keys-docs onClick={() => openUrl(MCP_DOCS_URL)} className="pressable inline-flex items-center gap-0.5 text-muted-foreground underline decoration-hairline underline-offset-2 hover:text-foreground">
          Connect one
          <ArrowUpRightIcon aria-hidden className="size-3" />
        </button>
      </p>
    </div>
  )
}

function KeysPage({ client, devices, touch }: { client: ApiKeysClient; devices: readonly ApiKeyDevice[] | undefined; touch: boolean }) {
  const { phase, read, added, dropped } = useApiKeys(client)
  const made = useMadeKey((state) => state.made)
  const [making, setMaking] = useState(false)
  const keys = phase.kind === "loading" ? undefined : phase.keys
  const start = () => setMaking(true)
  const open = making || made !== null
  return (
    <>
      {keys?.length && !open ? (
        <div className="flex items-center gap-4">
          <p className="min-w-0 flex-1 text-ui leading-relaxed text-muted-foreground">Keys let scripts, CI and other programs start and follow runs with Mako's API.</p>
          <MakeButton touch={touch} onClick={start} />
        </div>
      ) : null}
      {made ? (
        <Reveal key={made.key.id} touch={touch} />
      ) : making ? (
        <MakeForm
          client={client}
          devices={devices}
          touch={touch}
          onCancel={() => setMaking(false)}
          onMade={(created) => {
            added(created.key)
            madeKey.show(created)
            setMaking(false)
          }}
        />
      ) : null}
      {phase.kind === "failed" ? <MendLine mend={{ line: keysUnread(phase.message), label: "Read again", run: read }} /> : null}
      {keys === undefined && phase.kind === "loading" ? (
        <ListCard className={cn(touch && "px-0")}>
          <ListCardRow className={cn("flex items-center gap-2 text-ui text-muted-foreground", touch && "px-4")}>
            <Spinner className="size-3.5" />
            Reading your keys…
          </ListCardRow>
        </ListCard>
      ) : keys?.length ? (
        <ListCard className={cn(touch && "px-0")} data-api-key-list>
          {keys.map((key) => (
            <KeyRow key={key.id} apiKey={key} devices={devices} touch={touch} fresh={made?.key.id === key.id} client={client} onRevoked={() => dropped(key.id)} />
          ))}
        </ListCard>
      ) : keys && !open ? (
        <ListCard className={cn(touch && "px-0")} data-api-keys-empty>
          <ListCardRow className={cn("flex items-center gap-3", touch ? "flex-col items-stretch gap-3 px-4 py-4" : "py-4")}>
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <KeyTile />
              <p className="min-w-0 flex-1 text-ui leading-relaxed text-muted-foreground">Keys let scripts, CI and other programs start and follow runs with Mako's API.</p>
            </div>
            <MakeButton touch={touch} onClick={start} />
          </ListCardRow>
        </ListCard>
      ) : null}
    </>
  )
}

/** Why the list couldn't be read, in a line that says the one thing to do. */
const keysUnread = (message: string) => `Your keys couldn't be read: ${message.replace(/\.$/, "")}.`

function MakeButton({ touch, onClick }: { touch: boolean; onClick: () => void }) {
  return (
    <Action tone="solid" size={touch ? "md" : "sm"} data-api-key-make onClick={onClick} className={cn(touch && "h-11")}>
      Make a key
    </Action>
  )
}

function KeyTile({ dim = false }: { dim?: boolean }) {
  return (
    <div aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center bg-fill-hover [&_svg]:size-4", dim ? "text-faint" : "text-muted-foreground")}>
      <KeyRoundIcon />
    </div>
  )
}

// -------------------------------------------------------------------------------------------------------------- make

/**
 * The name, and Make: everything else has a default (everything but reasoning, Mako's cloud, Full access, no expiry),
 * changed under one quiet disclosure in plain words. Escape puts it away, as it does a field mid-edit.
 */
function MakeForm({ client, devices, touch, onCancel, onMade }: {
  client: ApiKeysClient
  devices: readonly ApiKeyDevice[] | undefined
  touch: boolean
  onCancel: () => void
  onMade: (created: Awaited<ReturnType<ApiKeysClient["make"]>>) => void
}) {
  const [name, setName] = useState("")
  const [scopes, setScopes] = useState<ApiScope[]>([...KEY_DEFAULTS.scopes])
  const [places, setPlaces] = useState<string[]>([...KEY_DEFAULTS.places])
  const [access, setAccess] = useState<ApiAccess>(KEY_DEFAULTS.access)
  const [expiry, setExpiry] = useState<Expiry>(KEY_DEFAULTS.expiry)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const field = useRef<HTMLInputElement>(null)
  const nameId = useId()
  useEffect(() => field.current?.focus({ preventScroll: true }), [])
  const ready = name.trim().length > 0 && scopes.length > 0 && places.length > 0 && !busy
  const make = async () => {
    if (!ready) return
    setBusy(true)
    setFailure(undefined)
    try {
      onMade(await client.make({ name: name.trim(), scopes, places, max_access: access, expires_at: expiresAt(expiry) }))
    } catch (error) {
      setFailure(said(error instanceof Error ? error : new Error(String(error))))
      setBusy(false)
    }
  }
  const toggle = <T,>(list: readonly T[], item: T) => (list.includes(item) ? list.filter((each) => each !== item) : [...list, item])
  const lasts = EXPIRIES.find((each) => each.value === expiry)
  const summary = [scopesWords(scopes), placesWords(places, devices), accessWords(access).label, lasts?.days ? `Expires in ${lasts.label}` : "Never expires"].join(" · ")
  return (
    <ListCard className={cn("motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:duration-150", touch && "px-0")}>
      <form
        data-api-key-form
        data-takes-escape
        className={cn("flex flex-col gap-3 py-4", touch && "px-4")}
        onSubmit={(event) => {
          event.preventDefault()
          void make()
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || busy) return
          event.stopPropagation()
          onCancel()
        }}
      >
        <label htmlFor={nameId} className="text-ui font-medium">Name it</label>
        <div className={cn("flex gap-2", touch ? "flex-col" : "items-center")}>
          <Field
            ref={field}
            id={nameId}
            value={name}
            maxLength={60}
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
            placeholder="CI for acme/web"
            onChange={(event) => setName(event.target.value)}
            className={cn("flex-1", touch && "h-11")}
          />
          <div className="flex shrink-0 items-center gap-2">
            <Action type="submit" tone="solid" size={touch ? "md" : "sm"} disabled={!ready} data-api-key-submit className={cn(touch && "h-11 flex-1")}>
              {busy ? <Spinner /> : null}
              {busy ? "Making…" : "Make key"}
            </Action>
            <Action tone="tonal" size={touch ? "md" : "sm"} disabled={busy} onClick={onCancel} className={cn(touch && "h-11 flex-1")}>Cancel</Action>
          </div>
        </div>
        {failure ? <p role="status" data-api-key-failure className="text-label text-muted-foreground">{failure}</p> : null}
        <button
          type="button"
          aria-expanded={more}
          data-api-key-options
          onClick={() => setMore((open) => !open)}
          className="pressable -mx-1 flex min-h-7 items-start gap-1 px-1 text-left text-label text-faint hover:text-muted-foreground"
        >
          <ChevronRightIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 transition-transform duration-150", more && "rotate-90")} />
          <span className="min-w-0">{summary}</span>
        </button>
        <Collapse open={more}>
          <div className="flex flex-col gap-5 pt-1 pb-1 pl-5">
            <Choice title="What it can do">
              {API_SCOPES.map((scope) => (
                <CheckLine
                  key={scope}
                  label={SCOPE_WORDS[scope]}
                  checked={scopes.includes(scope)}
                  // Reading runs comes with every key: a key that starts runs it can't follow is no use.
                  disabled={scope === "runs:read" || busy}
                  touch={touch}
                  onChange={() => setScopes((held) => toggle(held, scope))}
                />
              ))}
            </Choice>
            <Choice title="Where its runs go" note={places.length === 0 ? "Choose at least one place." : undefined}>
              <CheckLine label="Mako's cloud" checked={places.includes("cloud")} disabled={busy} touch={touch} onChange={() => setPlaces((held) => toggle(held, "cloud"))} />
              {(devices ?? []).filter((device) => device.accepts).map((device) => (
                <CheckLine
                  key={device.id}
                  label={device.name}
                  checked={places.includes(`device:${device.id}`)}
                  disabled={busy}
                  touch={touch}
                  onChange={() => setPlaces((held) => toggle(held, `device:${device.id}`))}
                />
              ))}
              <Waiting devices={(devices ?? []).filter((device) => !device.accepts)} />
            </Choice>
            <Choice title="How far its runs may go without you">
              <Select
                aria-label="Most access its runs may ask for"
                value={access}
                disabled={busy}
                onChange={(event) => setAccess(ApiAccessSchema.parse(event.target.value))}
                className={cn("w-56 self-start", touch && "h-11 w-full")}
              >
                {ACCESS_CHOICES.map((tier) => <option key={tier} value={tier}>{accessWords(tier).label}</option>)}
              </Select>
              <p className="text-label leading-relaxed text-faint">{accessWords(access).summary} A run can ask for less, never more.</p>
            </Choice>
            <Choice title="Expires">
              <div className="self-start"><Segmented<Expiry> label="When it expires" value={expiry} options={EXPIRIES.map(({ value, label }) => ({ value, label }))} onChange={setExpiry} disabled={busy} size={touch ? "touch" : "sm"} /></div>
            </Choice>
          </div>
        </Collapse>
      </form>
    </ListCard>
  )
}

/** The person's devices that could take a key's runs once they accept API runs, in one line with the way to turn it on. */
function Waiting({ devices }: { devices: readonly ApiKeyDevice[] }) {
  if (!devices.length) return null
  const names = devices.length <= 2 ? devices.map((device) => device.name).join(" and ") : `${devices[0]!.name}, ${devices[1]!.name} and ${devices.length - 2} more`
  return (
    <p className="pl-6 text-label leading-relaxed text-faint" data-api-key-waiting>
      {names} {devices.length === 1 ? "takes" : "take"} a key's runs once {devices.length === 1 ? "it accepts" : "they accept"} API runs.{" "}
      <button type="button" onClick={() => openSettings("account#devices")} className="pressable text-muted-foreground underline decoration-hairline underline-offset-2 hover:text-foreground">Turn it on in Devices &amp; sync</button>
    </p>
  )
}

function Choice({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-label font-medium text-muted-foreground">{title}</legend>
      {children}
      {note ? <p className="text-label text-caution">{note}</p> : null}
    </fieldset>
  )
}

function CheckLine({ label, checked, disabled, touch, onChange }: { label: string; checked: boolean; disabled?: boolean; touch: boolean; onChange: () => void }) {
  return (
    <div className={cn("flex items-start gap-2.5", touch && "min-h-9")}>
      <span className={cn("flex items-center", touch ? "h-6" : "h-5")}>
        <Check label={label} checked={checked} disabled={disabled} onChange={onChange} />
      </span>
      <div className="min-w-0">
        <button type="button" tabIndex={-1} disabled={disabled} onClick={onChange} className={cn("text-left text-ui leading-5 disabled:cursor-default", disabled && !checked ? "text-faint" : "text-foreground", touch && "leading-6")}>{label}</button>
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------------------ reveal

/**
 * The key just made, the one time its secrets are shown: each to copy, an example that runs with it, and Done. Done
 * before anything was copied asks first, at Done, since the key can't be shown again.
 */
function Reveal({ touch }: { touch: boolean }) {
  const made = useMadeKey((state) => state.made)
  const [copied, setCopied] = useState(false)
  const [example, setExample] = useState<"curl" | "mcp">("curl")
  const [asking, setAsking] = useState(false)
  const done = useRef<HTMLButtonElement>(null)
  if (!made) return null
  const copiedOne = () => setCopied(true)
  return (
    <ListCard className={cn("motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150", touch && "px-0")}>
      <section data-api-key-reveal aria-label={`The key “${made.key.name}”`} className={cn("flex flex-col gap-4 py-4", touch && "px-4")}>
        <div className="flex items-start gap-3">
          <div aria-hidden className="flex size-8 shrink-0 items-center justify-center bg-positive/12 text-positive [&_svg]:size-4">
            <CheckIcon />
          </div>
          <div className="min-w-0">
            <p className="text-ui font-medium">“{made.key.name}” is ready</p>
            <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">Copy it now: you won't see it again. Mako keeps only a fingerprint of it.</p>
          </div>
        </div>
        <Secret label="API key" value={made.secret} primary touch={touch} onCopied={copiedOne} />
        <Secret label="Webhook secret" note="Checks that a webhook from one of its runs came from Mako." value={made.webhook_secret} touch={touch} onCopied={copiedOne} />
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-label font-medium text-muted-foreground">Try it</span>
            <Segmented<"curl" | "mcp">
              label="Example"
              value={example}
              options={[{ value: "curl", label: "Start a run" }, { value: "mcp", label: "Claude Code MCP" }]}
              onChange={setExample}
              size={touch ? "touch" : "sm"}
            />
          </div>
          <CopyBlock
            text={example === "curl" ? curlSnippet(made.secret) : mcpSnippet(made.secret)}
            label={example === "curl" ? "the example" : "the line"}
            note={example === "curl" ? "Put one of your repositories in place of owner/name. Starts a run there in the cloud and streams what it does, with curl and jq." : "For Claude Code where it can't sign in through a browser, such as on a server."}
            touch={touch}
            onCopied={copiedOne}
          />
        </div>
        <div className="flex justify-end">
          <Action
            ref={done}
            tone="tonal"
            size={touch ? "md" : "sm"}
            data-api-key-done
            className={cn(touch && "h-11 w-full")}
            onClick={() => (copied ? madeKey.dismiss() : setAsking(true))}
          >
            Done
          </Action>
          <AnchoredPopover open={asking} onOpenChange={setAsking} anchor={done} side="top" align="end" className="w-[min(22rem,calc(100vw-24px))]" data-api-key-done-ask>
            <div className="px-4 pt-3.5">
              <AnchoredTitle>Close without copying it?</AnchoredTitle>
              <p className="mt-0.5 text-ui leading-relaxed text-muted-foreground">The key can't be shown again. If you lose it, revoke it and make another.</p>
            </div>
            <div className="mt-1 flex justify-end gap-2 px-4 py-3">
              <Action tone="tonal" onClick={() => setAsking(false)}>Keep it open</Action>
              <Action tone="danger" className="bg-negative/12 hover:not-disabled:bg-negative/20" onClick={() => madeKey.dismiss()}>Close</Action>
            </div>
          </AnchoredPopover>
        </div>
      </section>
    </ListCard>
  )
}

/** Copies `text`, and says so where it was pressed for a moment. */
function useCopied(text: string, onCopied: () => void) {
  const [copied, setCopied] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1_600)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => {
        setFailed(false)
        setCopied(true)
        onCopied()
      },
      // Unwritten, the value is still on screen to select by hand.
      () => setFailed(true),
    )
  return { copied, failed, copy }
}

function Secret({ label, note, value, primary = false, touch, onCopied }: { label: string; note?: string; value: string; primary?: boolean; touch: boolean; onCopied: () => void }) {
  const { copied, failed, copy } = useCopied(value, onCopied)
  return (
    <div className="flex flex-col gap-1.5" data-api-key-secret={primary ? "key" : "webhook"}>
      <span className="text-label font-medium text-muted-foreground">{label}</span>
      <div className={cn("flex gap-2", touch ? "flex-col" : "items-center")}>
        <code className={cn("min-w-0 flex-1 bg-raised px-3 font-mono text-label leading-relaxed break-all text-foreground select-all", touch ? "py-3" : "py-1.5")}>{value}</code>
        <Action tone={primary ? "solid" : "tonal"} size={touch ? "md" : "sm"} aria-label={`Copy the ${label.toLowerCase()}`} onClick={copy} className={cn("min-w-20", touch && "h-11")}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </Action>
      </div>
      {failed ? <p className="text-label text-muted-foreground">It wasn't copied. Select it and copy it by hand.</p> : note ? <p className="text-label leading-relaxed text-faint">{note}</p> : null}
    </div>
  )
}

function CopyBlock({ text, label, note, touch, onCopied }: { text: string; label: string; note: string; touch: boolean; onCopied: () => void }) {
  const { copied, failed, copy } = useCopied(text, onCopied)
  return (
    <div className="flex flex-col gap-1.5" data-api-key-example>
      <pre className={cn("overflow-x-auto bg-raised px-3 font-mono text-label leading-relaxed whitespace-pre text-foreground", touch ? "py-3" : "py-2.5")}>{text}</pre>
      <div className="flex items-start gap-3">
        <p className="min-w-0 flex-1 text-label leading-relaxed text-faint">{failed ? "It wasn't copied. Select it and copy it by hand." : note}</p>
        <Action size={touch ? "md" : "xs"} tone="tonal" aria-label={`Copy ${label}`} onClick={copy} className={cn("min-w-18", touch && "h-11")}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </Action>
      </div>
    </div>
  )
}

// --------------------------------------------------------------------------------------------------------------- row

/** One key: its name and first characters, what it may do and where, when it was made and last used, and Revoke. */
function KeyRow({ apiKey, devices, touch, fresh, client, onRevoked }: {
  apiKey: ApiKey
  devices: readonly ApiKeyDevice[] | undefined
  touch: boolean
  fresh: boolean
  client: ApiKeysClient
  onRevoked: () => void
}) {
  const ran = expired(apiKey)
  const what = [scopesWords(apiKey.scopes), placesWords(apiKey.places, devices), accessWords(apiKey.max_access).label].join(" · ")
  const when = [`Made ${agoWords(apiKey.created_at)}`, lastUsedWords(apiKey), expiryWords(apiKey)].join(" · ")
  return (
    <ListCardRow data-api-key={apiKey.id} data-api-key-state={ran ? "expired" : "live"} className={cn("flex gap-3", touch ? "items-start px-4" : "items-center")}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <KeyTile dim={ran} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className={cn("truncate text-ui font-medium", ran && "text-muted-foreground")}>{apiKey.name}</span>
            <code className="font-mono text-label text-faint">{maskedKey(apiKey)}</code>
            {ran ? <Chip tone="caution">Expired</Chip> : fresh ? <Chip tone="positive">New</Chip> : null}
          </div>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">{what}</p>
          <p className="text-label leading-relaxed text-faint">{when}</p>
        </div>
      </div>
      <Revoke apiKey={apiKey} client={client} touch={touch} onRevoked={onRevoked} />
    </ListCardRow>
  )
}

function Revoke({ apiKey, client, touch, onRevoked }: { apiKey: ApiKey; client: ApiKeysClient; touch: boolean; onRevoked: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const button = useRef<HTMLButtonElement>(null)
  const revoke = async () => {
    setBusy(true)
    setFailure(undefined)
    try {
      await client.revoke(apiKey.id)
      setOpen(false)
      // The key on screen above, revoked: its secrets are no use now.
      if (madeKey.id() === apiKey.id) madeKey.dismiss()
      onRevoked()
    } catch (error) {
      setFailure(said(error instanceof Error ? error : new Error(String(error))))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Action
        ref={button}
        size={touch ? "md" : "xs"}
        data-api-key-revoke
        aria-label={`Revoke ${apiKey.name}`}
        // Quiet at rest, so a list of keys isn't a column of red; it reads as what it does under the pointer and while asked.
        data-on={open}
        className={cn("hover:not-disabled:bg-negative/12 hover:not-disabled:text-negative data-[on=true]:bg-negative/12 data-[on=true]:text-negative", touch ? "h-10 shrink-0 px-3" : "shrink-0")}
        onClick={() => {
          setFailure(undefined)
          setOpen(true)
        }}
      >
        Revoke
      </Action>
      <AnchoredPopover open={open} onOpenChange={(next) => !busy && setOpen(next)} anchor={button} align="end" className="w-[min(24rem,calc(100vw-24px))]" data-api-key-revoke-ask>
        <div className="px-4 pt-3.5">
          <AnchoredTitle className="truncate">Revoke “{apiKey.name}”?</AnchoredTitle>
          <p className="mt-0.5 text-ui leading-relaxed text-muted-foreground">Anything using it is refused from now on. This can't be undone.</p>
          {failure ? <p role="status" className="mt-2 text-label text-muted-foreground">It wasn't revoked: {failure}</p> : null}
        </div>
        <div className="mt-1 flex justify-end gap-2 px-4 py-3">
          <Action tone="tonal" disabled={busy} onClick={() => setOpen(false)}>Cancel</Action>
          <Action tone="danger" disabled={busy} data-api-key-revoke-confirm className="bg-negative/12 hover:not-disabled:bg-negative/20" onClick={() => void revoke()}>
            {busy ? <Spinner /> : null}
            {failure ? "Try again" : "Revoke key"}
          </Action>
        </div>
      </AnchoredPopover>
    </>
  )
}
