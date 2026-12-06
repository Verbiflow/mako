import { useState } from "react"
import { CopyIcon, ExternalLinkIcon, PlusIcon, TriangleAlertIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import {
  accounts as accountActions,
  accountGroups,
  useAccounts,
  usageKey,
  type AccountSignIn,
  type ProviderAccount,
} from "@/state/accounts"
import type { AccountKindInfo } from "@/lib/types"
import { FIELD, Action, ListCard } from "@/components/ui/kit"
import { Collapse } from "@/components/ui/collapse"
import { Shimmer } from "@/components/ui/shimmer"
import { HarnessAccounts } from "@/components/identity/account-usage"
import { useProviders } from "@/state/providers"
import { accountIdentity, isSignedOut } from "@/lib/account-identity"
import { cn } from "@/lib/utils"
import { Menu, MenuContent, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu"
import { prefsStore, setPref, usePrefs } from "@/state/prefs"
import { accountLabel, WARN_AT_PERCENT_LEFT } from "@/lib/account-health"

/**
 * One harness's logins inside its Settings → Agents row: the same account
 * entries and limits as the identity menu, plus adding, signing in again and
 * removing logins. Signing in is a browser sign-in the host runs, shown as
 * one card in place of the Add button until it ends. `hint` says how to
 * change a login the CLI owns, for harnesses whose row has no sign-in
 * controls of its own.
 */
export function ProviderAccounts({
  providerId,
  hint = true,
}: {
  providerId: string
  hint?: boolean
}) {
  const provider = useAccounts((state) =>
    state.providers.find((entry) => entry.provider === providerId)
  )
  const group = useAccounts((state) =>
    accountGroups(state).find((entry) => entry.provider.provider === providerId)
  )
  const signIn = useAccounts((state) =>
    state.signIn?.harness === providerId ? state.signIn : undefined
  )
  // An ACP harness with no login of its own to run asks for its sign-in in the conversation (an authentication
  // ask with its methods), so that, not a terminal, is where it signs in.
  const inConversation = useProviders((state) => state.profiles[providerId]?.transport === "acp")
  if (!provider) return null

  const selectable = provider.mode === "selectable"
  const addable = selectable && provider.nativeLogin === true
  const several = (group?.accounts.length ?? 0) > 1
  const renewing = signIn?.renew
    ? group?.accounts.find((account) => account.name === signIn.renew)
    : undefined
  return (
    <div className="@container flex flex-col gap-2">
      {group ? (
        <HarnessAccounts
          group={group}
          heading={false}
          quietUsage
          actions={(account) => account.missing || account.removing ? null : (
            <>
              <WarnAtMenu account={account} />
              {selectable && account.source === "mako" ? <AccountActions account={account} renewable={addable && account.authType !== "api"} /> : null}
            </>
          )}
        />
      ) : null}
      {!addable && hint ? (
        <p className="text-label leading-relaxed text-muted-foreground">
          {inConversation && !provider.readOnlyReason ? (
            `${provider.label} asks you to sign in in the conversation, the first time you send.`
          ) : (
            <>
              {provider.readOnlyReason ? `${provider.readOnlyReason} ` : group ? `${provider.label} owns this login. ` : `No ${provider.label} login found. `}
              To {group ? "change" : "add"} it, run{" "}
              <code className="font-mono text-foreground/80">{provider.loginCommand}</code>{" "}
              in a terminal, then check again under Details.
            </>
          )}
        </p>
      ) : null}
      {addable ? (
        signIn ? (
          <SignInCard
            signIn={signIn}
            label={provider.label}
            who={renewing ? accountIdentity(renewing) : undefined}
            kind={provider.kinds?.find((kind) => kind.id === (signIn.kind?.id ?? renewing?.kind))}
          />
        ) : group ? (
          <Action
            size="xs"
            onClick={() => void accountActions.signIn(providerId)}
            className="-ml-1.5 self-start font-normal"
          >
            <PlusIcon className="text-faint" />
            Add {provider.label} account
          </Action>
        ) : (
          <ListCard className="flex items-center justify-between gap-4 py-3">
            <span className="text-ui text-muted-foreground">
              No {provider.label} account yet.
            </span>
            <Action tone="solid" size="xs" onClick={() => void accountActions.signIn(providerId)}>
              Sign in
            </Action>
          </ListCard>
        )
      ) : null}
      {addable && provider.kinds?.map((kind) => <KindSignIn key={kind.id} harness={providerId} kind={kind} />)}
      {provider.apiKey && <ApiKeyForm harness={providerId} label={provider.label} />}
      {selectable && several ? (
        <p className="text-label leading-relaxed text-faint">
          New Threads start on the selected account. A Thread stays on the
          account it runs on; move one from its model picker, or with one click
          when its account runs out.
        </p>
      ) : null}
    </div>
  )
}

const WARN_CHOICES = [5, 10, 25, 50] as const

/**
 * "Warn me at N% left" for one account: the line above the composer and the accounts table say it's near its limit
 * from then on. A tenth left unless the person picks another; kept on this device.
 */
function WarnAtMenu({ account }: { account: ProviderAccount }) {
  const key = usageKey(account.harness, account.name)
  const chosen = usePrefs((state) => state.accountWarnAt[key])
  const at = chosen ?? WARN_AT_PERCENT_LEFT
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Action size="xs" tone="ghost" data-warn-at={at} className="font-normal text-faint">
          Warn at {at}% left
        </Action>
      </MenuTrigger>
      <MenuContent align="end" className="min-w-44">
        <MenuLabel>Warn me when {accountLabel(account)} has</MenuLabel>
        <MenuRadioGroup value={String(at)} onValueChange={(value) => {
          const next = { ...prefsStore.get().accountWarnAt }
          if (Number(value) === WARN_AT_PERCENT_LEFT) delete next[key]
          else next[key] = Number(value)
          setPref("accountWarnAt", next)
        }}>
          {WARN_CHOICES.map((choice) => (
            <MenuRadioItem key={choice} value={String(choice)}>{`${choice}% left${choice === WARN_AT_PERCENT_LEFT ? " (default)" : ""}`}</MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}

/**
 * A saved login's own controls, shown while its row is pointed at. A signed
 * out login offers signing in again on its row instead, where it stays in
 * view.
 */
function AccountActions({ account, renewable }: { account: ProviderAccount; renewable: boolean }) {
  const usage = useAccounts((state) => state.usage[usageKey(account.harness, account.name)])
  const busy = useAccounts((state) => Boolean(state.busy))
  const signingIn = useAccounts((state) => state.signIn?.phase === "starting")
  return (
    <>
      {renewable && !isSignedOut(account, usage) ? (
        <Action
          size="xs"
          tone="ghost"
          disabled={busy || signingIn}
          onClick={() => void accountActions.signIn(account.harness, account.name)}
          className="font-normal text-faint"
        >
          Sign in again
        </Action>
      ) : null}
      {account.active ? null : (
        <Action
          size="xs"
          tone="ghost"
          aria-label={`Remove ${account.email ?? account.name}`}
          disabled={busy}
          onClick={() => void accountActions.remove(account.harness, account.name)}
          className="font-normal text-faint hover:not-disabled:text-negative"
        >
          Remove
        </Action>
      )}
    </>
  )
}

/**
 * Another way the harness signs an account in (`AccountKindInfo`): one click when it asks nothing, else a form with
 * only its own fields. The form stays as typed while the sign-in runs and after it fails, so a fix is one edit; it
 * closes once the account is added.
 */
function KindSignIn({ harness, kind }: { harness: string; kind: AccountKindInfo }) {
  const initial = () => Object.fromEntries(kind.fields.map((field) => [field.id, field.value ?? ""]))
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState<Record<string, string>>(initial)
  const running = useAccounts((state) =>
    state.signIn?.harness === harness && state.signIn.kind?.id === kind.id ? state.signIn.phase : undefined
  )
  const [sent, setSent] = useState(false)
  if (sent && running === undefined) {
    setSent(false)
    setOpen(false)
    setValues(initial())
  }
  const start = () => {
    setSent(true)
    void accountActions.signIn(harness, undefined, { id: kind.id, fields: values })
  }
  if (!kind.fields.length)
    return <Action size="xs" className="-ml-1.5 self-start font-normal" disabled={running === "starting" || running === "waiting"} onClick={start}>{kind.action}</Action>
  if (!open) return <Action size="xs" className="-ml-1.5 self-start font-normal" onClick={() => setOpen(true)}>{kind.action}</Action>
  const busy = running === "starting" || running === "waiting"
  const missing = kind.fields.some((field) => !field.optional && !values[field.id]?.trim())
  return <form className="flex flex-col gap-2" aria-label={kind.label} onSubmit={(event) => {
    event.preventDefault()
    if (!busy && !missing) start()
  }}>
    {kind.fields.map((field, index) => (
      <label key={field.id} className="flex flex-col gap-1 text-label">
        {field.optional ? `${field.label} (optional)` : field.label}
        <input autoComplete="off" spellCheck={false} className={FIELD} value={values[field.id] ?? ""} placeholder={field.placeholder}
          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })} disabled={busy} autoFocus={index === 0} />
        {field.hint && <span className="text-faint">{field.hint}</span>}
      </label>
    ))}
    <div className="flex gap-2">
      <Action size="xs" type="submit" tone="solid" disabled={busy || missing}>{busy ? "Signing in…" : "Sign in"}</Action>
      <Action size="xs" type="button" disabled={busy} onClick={() => { setOpen(false); setValues(initial()) }}>Cancel</Action>
    </div>
  </form>
}

function ApiKeyForm({ harness, label }: { harness: string; label: string }) {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  if (!open) return <Action size="xs" className="-ml-1.5 self-start font-normal" onClick={() => setOpen(true)}>Use an API key</Action>
  return <form className="flex flex-col gap-2" onSubmit={async (event) => {
    event.preventDefault()
    if (busy || !key.trim()) return
    setBusy(true)
    setError("")
    try { await accountActions.addKey(harness, key); setKey(""); setOpen(false) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t save the key.") }
    finally { setBusy(false) }
  }}>
    <label className="flex flex-col gap-1 text-label">{label} API key
      <input type="password" autoComplete="off" spellCheck={false} className={FIELD} value={key}
        onChange={(event) => setKey(event.target.value)} disabled={busy} autoFocus />
    </label>
    {error && <span role="alert" className="text-label text-negative">{error}</span>}
    <div className="flex gap-2">
      <Action size="xs" type="submit" tone="solid" disabled={busy || !key.trim()}>{busy ? "Saving…" : "Save and use key"}</Action>
      <Action size="xs" type="button" disabled={busy} onClick={() => { setOpen(false); setKey(""); setError("") }}>Cancel</Action>
    </div>
  </form>
}

const CARD =
  "animate-enter bg-raised px-4 py-3.5"

function pageHost(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).host
  } catch {
    return undefined
  }
}

/**
 * The sign-in under way. The provider or the window opened the page; this
 * says so, offers it again for a closed tab and as a link for another
 * browser, and takes whatever the page hands back by hand: a code, or the
 * address the browser ended on.
 */
export function SignInCard({ signIn, label, who, kind }: { signIn: AccountSignIn; label: string; who?: string; kind?: AccountKindInfo }) {
  if (signIn.phase === "failed")
    return (
      <div role="alert" className={cn(CARD, "flex items-start gap-3")}>
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-ui font-medium text-foreground">
            {signIn.renew ? "You weren't signed in again" : "The account wasn't added"}
          </p>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">
            {signIn.message}
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            <Action tone="solid" size="xs" onClick={() => void accountActions.signIn(signIn.harness, signIn.renew, signIn.kind)}>
              Try again
            </Action>
            <Action size="xs" onClick={() => accountActions.cancelSignIn()}>
              Dismiss
            </Action>
          </div>
        </div>
      </div>
    )
  const waiting = signIn.phase === "waiting" ? signIn : undefined
  const login = waiting?.login
  const pasteFirst = login?.pasteOnly === true && login.paste !== undefined
  const host = pageHost(login?.url)
  // A kind that signs in with what was entered alone has no page: the card says it's checking.
  const checking = kind !== undefined && !kind.browser
  const title = checking
    ? <Shimmer text={`Checking your ${kind.label} credentials…`} />
    : !waiting
      ? <Shimmer text={`Opening ${label} sign-in…`} />
      : pasteFirst
        ? "Sign in, then paste the code"
        : "Continue in your browser"
  const body = checking
    ? signIn.renew
      ? `${label} is signing ${who ?? "this account"} in with them again. Sessions already running keep the login they started with.`
      : `${label} is signing in with them. The account shows up here when it has, and your current login stays as it is.`
    : signIn.renew
      ? `Sign in as ${who ?? "this account"} to bring it back. Sessions already running keep the login they started with.`
      : `Sign in with the ${label} account you want to add. It shows up here when you're done, and your current login stays as it is.`
  return (
    <div role="status" aria-live="polite" className={cn(CARD, "flex items-start gap-3")}>
      <Spinner className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-ui font-medium text-foreground">{title}</p>
        <p className="mt-0.5 text-label leading-relaxed text-muted-foreground">{body}</p>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {login?.url ? (
            <>
              <Action
                tone="tonal"
                size="xs"
                title={host ? `Opens ${host}` : undefined}
                onClick={() => accountActions.openSignInPage()}
              >
                <ExternalLinkIcon className="text-faint" />
                Open sign-in page
              </Action>
              <Action size="xs" onClick={() => void accountActions.copySignInLink()}>
                <CopyIcon className="text-faint" />
                Copy link
              </Action>
            </>
          ) : null}
          <Action size="xs" onClick={() => accountActions.cancelSignIn()}>
            Cancel
          </Action>
        </div>
        {login?.url ? (
          <p className="mt-2 text-label leading-relaxed text-faint">
            Signed in to {host ?? label} as someone else? Copy the link into a
            private window.
          </p>
        ) : null}
        {waiting && login?.paste ? (
          <PasteEntry
            kind={login.paste}
            label={label}
            first={pasteFirst}
            sent={waiting.codeSent}
          />
        ) : null}
      </div>
    </div>
  )
}

/**
 * What the page hands back by hand. Where pasting is the only way back the
 * field is the next step; elsewhere it is tucked away until asked for,
 * since the browser usually hands back by itself.
 */
function PasteEntry({
  kind,
  label,
  first,
  sent,
}: {
  kind: "code" | "address"
  label: string
  first: boolean
  sent: boolean
}) {
  const [open, setOpen] = useState(first)
  const [value, setValue] = useState("")
  const [sending, setSending] = useState(false)
  if (sent)
    return (
      <p className="mt-3 pt-3 text-label text-muted-foreground">
        <Shimmer text={kind === "address" ? "Finishing sign-in…" : "Checking the code…"} />
      </p>
    )
  const submit = async () => {
    if (!value.trim() || sending) return
    setSending(true)
    try {
      if (await accountActions.submitSignInCode(value)) setValue("")
    } finally {
      setSending(false)
    }
  }
  const prompt = kind === "address"
    ? `The browser didn't return to ${label}?`
    : "The page showed a code instead?"
  const fieldLabel = kind === "address"
    ? "Paste the address from your browser's address bar"
    : first
      ? "When the page shows a code, paste it here"
      : "Paste the code from the sign-in page"
  return (
    <div className="mt-3 pt-3">
      {open ? null : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="pressable text-label text-faint underline-offset-2 hover:text-muted-foreground hover:underline"
        >
          {prompt}
        </button>
      )}
      <Collapse open={open}>
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label htmlFor="account-sign-in-paste" className="text-label text-muted-foreground">
            {fieldLabel}
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="account-sign-in-paste"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              maxLength={4096}
              disabled={sending}
              placeholder={kind === "address" ? "http://localhost:…" : "Code"}
              className={cn(FIELD, "h-7 flex-1 px-2 font-mono text-code placeholder:font-sans placeholder:text-ui")}
            />
            <Action tone="solid" size="sm" type="submit" disabled={!value.trim() || sending}>
              Continue
            </Action>
          </div>
        </form>
      </Collapse>
    </div>
  )
}
