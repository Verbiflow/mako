import { useState } from "react"
import { CopyIcon, ExternalLinkIcon, PlusIcon, TriangleAlertIcon } from "lucide-react"
import { Spinner } from "@/components/ui/spinner"
import {
  accounts as accountActions,
  accountGroups,
  useAccounts,
  type AccountSignIn,
} from "@/state/accounts"
import type { AccountKindInfo } from "@/lib/types"
import { kindFieldLabel, kindMissing, kindStartValues } from "@/lib/account-kind-form"
import { FIELD, Action } from "@/components/ui/kit"
import { Collapse } from "@/components/ui/collapse"
import { Shimmer } from "@/components/ui/shimmer"
import { useProviders } from "@/state/providers"
import { accountIdentity } from "@/lib/account-identity"
import { cn } from "@/lib/utils"
import { AccountRows, NoAccounts } from "./account-rows"
import { AddConnection } from "./add-connection"
import { ConnectedModels } from "./connected-models"
import { useModelConnections } from "@/state/model-connections"
import { checkedModelsWords } from "@/lib/account-rows"

/**
 * One harness's logins in its Settings › Accounts block: every account in view (`AccountRows`), the sign-in under way
 * in place, and the ways to add another on one line under them: its own sign-in, its other kinds of account, an API key.
 * `hint` says how to change a login the CLI owns, for harnesses whose block has no sign-in controls of its own. A
 * harness with no account yet is signed in from its header, so its block shows only the other ways in until it has one.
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
  const [form, setForm] = useState<string | undefined>(undefined)
  const snapshot = useModelConnections((state) => state.snapshot)
  const target = snapshot?.harnesses.find((entry) => entry.harness === providerId && entry.routes.kind === "accepts")
  const [adding, setAdding] = useState(false)
  if (!provider) return null

  const selectable = provider.mode === "selectable"
  const addable = selectable && provider.nativeLogin === true
  const renewing = signIn?.renew
    ? group?.accounts.find((account) => account.name === signIn.renew)
    : undefined
  const running = signIn?.phase === "starting" || signIn?.phase === "waiting"
  const ways = [
    ...(addable && group ? [{ id: "add", label: `Add ${provider.label} account`, run: () => void accountActions.signIn(providerId) }] : []),
    ...(selectable ? (provider.kinds ?? []).map((kind) => ({ id: kind.id, label: kind.action, run: () => kind.fields.length ? setForm(kind.id) : void accountActions.signIn(providerId, undefined, { id: kind.id, fields: {} }) })) : []),
    ...(provider.apiKey ? [{ id: "key", label: "Use an API key", run: () => setForm("key") }] : []),
  ]
  const openKind = provider.kinds?.find((kind) => kind.id === form)
  return (
    <div className="flex flex-col">
      {group ? <AccountRows provider={provider} accounts={group.accounts} renewable={addable} /> : null}
      {target ? (
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-ui font-medium">Model providers on this device</p>
            <Action size="xs" tone="tonal" onClick={() => setAdding(true)}><PlusIcon />Add provider</Action>
          </div>
          <p className="text-label text-muted-foreground">
            {group?.accounts.some((account) => account.active && account.route === "managed" && account.authType === "api")
              ? "Your selected API key has its own catalog. Choose the terminal account to use these providers."
              : "Add a plan, gateway or local server. Your current account and default model stay the same."}
          </p>
          {snapshot?.connections.map((connection) => {
            const served = connection.serves.find((entry) => entry.harness === providerId)
            if (!served) return null
            const issue = snapshot.issues.find((entry) => entry.id === connection.id)
            return (
              <div key={connection.id} className="flex flex-wrap items-center gap-2 text-ui">
                <span className="min-w-0 flex-1 truncate">{connection.name}</span>
                <span className="text-label text-muted-foreground">{issue ? "Check connection" : `${served.models} ${served.models === 1 ? "model" : "models"}`}</span>
                <ConnectedModels connection={connection} />
              </div>
            )
          })}
          {adding ? <AddConnection target={target} onClose={() => setAdding(false)} /> : null}
        </div>
      ) : null}
      {!addable && hint && !target ? (
        <NoAccounts>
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
        </NoAccounts>
      ) : null}
      {signIn ? (
        <SignInCard
          signIn={signIn}
          label={provider.label}
          who={renewing ? accountIdentity(renewing) : undefined}
          kind={provider.kinds?.find((kind) => kind.id === (signIn.kind?.id ?? renewing?.kind))}
        />
      ) : null}
      {ways.length ? (
        <div className="flex flex-wrap items-center gap-x-1 px-2.5 py-1.5" data-account-ways={providerId}>
          {ways.map((way, index) => (
            <Action
              key={way.id}
              size="xs"
              tone="ghost"
              data-on={form === way.id || undefined}
              disabled={running}
              onClick={way.run}
              className={cn("font-normal", index > 0 && "text-faint")}
            >
              {way.id === "add" ? <PlusIcon className="text-faint" /> : null}
              {way.label}
            </Action>
          ))}
        </div>
      ) : null}
      {openKind ? <KindSignIn harness={providerId} kind={openKind} onClose={() => setForm(undefined)} /> : null}
      {form === "key" && provider.apiKey ? (
        <ApiKeyForm harness={providerId} label={provider.label} check={provider.keyCheck === true} onClose={() => setForm(undefined)} />
      ) : null}
    </div>
  )
}

/**
 * Another way the harness signs an account in (`AccountKindInfo`) that asks for its own fields, opened from the block's
 * ways line: a form with only those fields. It stays as typed while the sign-in runs and after it fails, so a fix is
 * one edit; it closes once the account is added. A kind that asks nothing starts with one click from that line.
 */
function KindSignIn({ harness, kind, onClose }: { harness: string; kind: AccountKindInfo; onClose(): void }) {
  const initial = () => kindStartValues(kind)
  const [values, setValues] = useState<Record<string, string>>(initial)
  const running = useAccounts((state) =>
    state.signIn?.harness === harness && state.signIn.kind?.id === kind.id ? state.signIn.phase : undefined
  )
  const [sent, setSent] = useState(false)
  if (sent && running === undefined) {
    setSent(false)
    onClose()
  }
  const start = () => {
    setSent(true)
    void accountActions.signIn(harness, undefined, { id: kind.id, fields: values })
  }
  const busy = running === "starting" || running === "waiting"
  const missing = kindMissing(kind, values)
  return <form className={FORM} aria-label={kind.label} onSubmit={(event) => {
    event.preventDefault()
    if (!busy && !missing) start()
  }}>
    {kind.fields.map((field, index) => (
      <label key={field.id} className="flex flex-col gap-1 text-label">
        {kindFieldLabel(field)}
        <input autoComplete="off" spellCheck={false} className={cn(FIELD, "bg-surface")} value={values[field.id] ?? ""} placeholder={field.placeholder}
          onChange={(event) => setValues({ ...values, [field.id]: event.target.value })} disabled={busy} autoFocus={index === 0} />
        {field.hint && <span className="text-faint">{field.hint}</span>}
      </label>
    ))}
    <div className="flex gap-2">
      <Action size="xs" type="submit" tone="solid" disabled={busy || missing}>{busy ? "Signing in…" : "Sign in"}</Action>
      <Action size="xs" type="button" disabled={busy} onClick={onClose}>Cancel</Action>
    </div>
  </form>
}

const FORM = "flex flex-col gap-2 px-4 pt-1 pb-3"

type KeyCheck = { kind: "idle" } | { kind: "checking" } | { kind: "checked"; models: readonly { id: string; name?: string }[]; truncated: boolean } | { kind: "refused"; why: string }

/**
 * A pasted API key. Where the harness's provider lists a key's models (`keyCheck`), Check access lists them before the
 * key is kept, as a gateway's key is checked: nothing is saved and no prompt is sent until Save. A refused key says so
 * beside the field and stays as typed. Editing the key asks for the check again.
 */
function ApiKeyForm({ harness, label, check, onClose }: { harness: string; label: string; check: boolean; onClose(): void }) {
  const [key, setKey] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [checked, setChecked] = useState<KeyCheck>({ kind: "idle" })
  const runCheck = async () => {
    setChecked({ kind: "checking" })
    try {
      const { models, truncated } = await accountActions.checkKey(harness, key)
      setChecked({ kind: "checked", models, truncated })
    } catch (cause) {
      setChecked({ kind: "refused", why: cause instanceof Error ? cause.message : "Couldn't check the key." })
    }
  }
  const save = async () => {
    setBusy(true)
    setError("")
    try { await accountActions.addKey(harness, key); setKey(""); onClose() }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Couldn’t save the key.") }
    finally { setBusy(false) }
  }
  const ready = !check || checked.kind === "checked"
  return <form className={FORM} aria-label={`${label} API key`} onSubmit={(event) => {
    event.preventDefault()
    if (busy || !key.trim() || checked.kind === "checking") return
    void (ready ? save() : runCheck())
  }}>
    <label className="flex flex-col gap-1 text-label">{label} API key
      <input type="password" autoComplete="off" spellCheck={false} className={cn(FIELD, "bg-surface")} value={key}
        onChange={(event) => { setKey(event.target.value); setChecked({ kind: "idle" }) }} disabled={busy} autoFocus />
    </label>
    {checked.kind === "checked" ? (
      <span role="status" className="text-label text-muted-foreground" data-key-check="checked">{checkedModelsWords(checked.models, checked.truncated)}</span>
    ) : checked.kind === "refused" ? (
      <span role="alert" className="text-label text-negative" data-key-check="refused">{checked.why}</span>
    ) : check ? (
      <span className="text-label text-faint">Check access lists the models it reaches. Nothing is saved and no prompt is sent.</span>
    ) : null}
    {error && <span role="alert" className="text-label text-negative">{error}</span>}
    <div className="flex gap-2">
      <Action size="xs" type="submit" tone="solid" disabled={busy || !key.trim() || checked.kind === "checking"}>
        {busy ? "Saving…" : checked.kind === "checking" ? "Checking…" : ready ? "Save and use key" : "Check access"}
      </Action>
      <Action size="xs" type="button" disabled={busy} onClick={() => { setKey(""); setError(""); onClose() }}>Cancel</Action>
    </div>
  </form>
}

/** The sign-in under way sits in its harness's block, between the accounts and the ways in, as a line, not a card. */
const LINE =
  "animate-enter flex items-start gap-3 px-4 py-2.5"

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
      <div role="alert" className={LINE} data-sign-in-line="failed">
        <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-ui text-foreground">
            {signIn.renew ? "You weren't signed in again" : "The account wasn't added"}
          </p>
          <p className="mt-0.5 text-label leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            {signIn.message}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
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
      ? <Shimmer text={`Opening ${kind?.label ?? label} sign-in…`} />
      : pasteFirst
        ? "Sign in, then paste the code"
        : "Continue in your browser"
  const body = checking
    ? signIn.renew
      ? `${label} is signing ${who ?? "this account"} in with them again. Sessions already running keep the login they started with.`
      : `${label} is signing in with them. The account shows up here when it has, and your current login stays as it is.`
    : signIn.renew
      ? `Sign in as ${who ?? "this account"} to bring it back. Sessions already running keep the login they started with.`
      : `Sign in with the ${kind?.label ?? label} account you want to add. It shows up here when you're done, and your current login stays as it is.`
  return (
    <div role="status" aria-live="polite" className={LINE} data-sign-in-line="waiting">
      <Spinner className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-ui text-foreground">{title}</p>
        <div className="flex flex-wrap items-center gap-1">
          {login?.url ? (
            <>
              <Action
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
        </div>
        <p className="mt-0.5 text-label leading-relaxed text-faint">
          {body}
          {login?.url ? ` Signed in to ${host ?? label} as someone else? Copy the link into a private window.` : ""}
        </p>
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
      <p className="mt-2 text-label text-muted-foreground">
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
    <div className="mt-2">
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
