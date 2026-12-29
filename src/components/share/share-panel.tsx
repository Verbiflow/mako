import { CheckIcon, CopyIcon, LinkIcon, XIcon } from "lucide-react"
import { useEffect, useState, type KeyboardEvent } from "react"
import { ShareAudienceSchema, type ShareAudience, type ShareListing } from "@mako/protocol/shares"
import { Action, FIELD, Segmented } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { copyShareLink, liveShareOf, threadShares, useShares } from "@/state/thread-shares"
import { AUDIENCE_WORDS, SHARE_LINE, audienceLine } from "./share-words"

type Who = "link" | "emails"

/** Text that splits into addresses: at commas, semicolons, spaces and new lines. */
const SEPARATOR = /[\s,;]+/
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Whether `text` reads as an email address. */
function isAddress(text: string): boolean {
  return ADDRESS.test(text)
}

/** The addresses held as chips and the one being typed, each read as its lower case, once. */
function addressesOf(chips: readonly string[], draft: string): string[] {
  return [...new Set([...chips, draft.trim()].map((each) => each.toLowerCase()).filter(Boolean))]
}

/** The audience the panel's choice says, or why it says none yet. */
function audienceOf(who: Who, chips: readonly string[], draft: string): { audience: ShareAudience } | { problem: string } {
  if (who === "link") return { audience: { kind: "link" } }
  const emails = addressesOf(chips, draft)
  if (!emails.length) return { problem: "Add the email address of each person who may watch it." }
  const wrong = emails.filter((email) => !isAddress(email))
  if (wrong.length) return { problem: `${wrong.join(", ")} ${wrong.length === 1 ? "isn't an email address" : "aren't email addresses"}.` }
  const parsed = ShareAudienceSchema.safeParse({ kind: "emails", emails })
  return parsed.success ? { audience: parsed.data } : { problem: "A share names at most 50 people." }
}

function sameAudience(left: ShareAudience, right: ShareAudience): boolean {
  if (left.kind !== right.kind) return false
  if (left.kind !== "emails" || right.kind !== "emails") return true
  return [...left.emails].sort().join(",") === [...right.emails].sort().join(",")
}

/**
 * Sharing one conversation, the same on every device: what's shared in one line, who may watch (anyone with the link,
 * or only the people named, who sign in as their address), then Create link, or the live link with Copy link, its
 * audience changed in place, and Stop sharing. `touch`: the phone's sheet, its controls a thumb's height. `compact`: the
 * desk's popover, its words a size down.
 */
export function SharePanel({ conversation, touch = false, compact = false }: { conversation: string; touch?: boolean; compact?: boolean }) {
  const share = useShares((state) => liveShareOf(state, conversation))
  const busy = useShares((state) => state.busy === conversation)
  const listFailure = useShares((state) => state.listFailure)
  const listed = useShares((state) => state.shares !== undefined)
  const failure = useShares((state) => (state.failure?.conversation === conversation ? state.failure.message : undefined))
  const [stopping, setStopping] = useState(false)
  const held = share?.audience
  const [who, setWho] = useState<Who>(held?.kind === "emails" ? "emails" : "link")
  const [chips, setChips] = useState<string[]>(held?.kind === "emails" ? held.emails : [])
  const [draft, setDraft] = useState("")
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1_500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async (url: Pick<ShareListing, "url">) => setCopied(await copyShareLink(url))
  // The account's word on who may watch, read after the panel opened or changed elsewhere: the choice follows it.
  const [seen, setSeen] = useState(held)
  if (held !== seen) {
    setSeen(held)
    setWho(held?.kind === "emails" ? "emails" : "link")
    setChips(held?.kind === "emails" ? held.emails : [])
    setDraft("")
  }
  const chosen = audienceOf(who, chips, draft)
  const changed = share && ("problem" in chosen || !sameAudience(chosen.audience, share.audience))
  const create = async () => {
    if (!("audience" in chosen)) return
    const made = await threadShares.share(conversation, chosen.audience)
    if (made) await copy(made)
  }
  const size = touch ? "md" : "sm"
  return (
    <div data-share-panel={share ? "live" : "off"} className="flex flex-col gap-3">
      <p className={cn("leading-relaxed text-pretty text-muted-foreground", compact ? "text-label" : "text-ui")}>{SHARE_LINE}</p>
      {listFailure ? (
        <div role="alert" className="flex items-center justify-between gap-2 text-label">
          Couldn’t check who has access.
          <Action size="xs" onClick={() => void threadShares.load()}>Try again</Action>
        </div>
      ) : null}
      <div className="flex flex-col gap-2" data-share-audience={who}>
        <Segmented<Who>
          label="Who can watch it"
          value={who}
          size={touch ? "touch" : "sm"}
          disabled={busy}
          options={[{ value: "link", label: AUDIENCE_WORDS.link }, { value: "emails", label: AUDIENCE_WORDS.emails }]}
          onChange={setWho}
        />
        {who === "emails" ? (
          <>
            <EmailChips chips={chips} draft={draft} touch={touch} onChips={setChips} onDraft={setDraft} />
            <p className="text-label text-faint">Send them the link. They sign in with an address listed here.</p>
          </>
        ) : <p className="text-label text-faint">Anyone who gets the link can watch without signing in.</p>}
        {"problem" in chosen && (draft.trim() || chips.length) ? <p className="text-label text-caution">{chosen.problem}</p> : null}
      </div>
      {share ? (
        <>
          {changed ? (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 truncate text-label">{listFailure ? "Last known access" : "Current access"} · {audienceLine(share.audience)}</span>
              <Action tone="solid" size={compact ? "sm" : "md"} data-share-action="save" disabled={busy || !!listFailure || "problem" in chosen} onClick={() => "audience" in chosen && void threadShares.change(share, chosen.audience)}>
                {busy ? <Spinner /> : null}Save
              </Action>
            </div>
          ) : !listFailure ? (
            <div className="flex items-center gap-2">
              <input
                readOnly
                aria-label="Share link"
                value={share.url}
                onFocus={(event) => event.currentTarget.select()}
                className={cn(touch ? "web-field min-w-0 flex-1" : cn(FIELD, "flex-1 font-mono text-label"))}
              />
              <Action tone="solid" size={compact ? "sm" : "md"} data-share-action="copy" onClick={() => void copy(share)}>
                {copied ? <CheckIcon /> : <CopyIcon />}{copied ? "Copied" : "Copy link"}
              </Action>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5 text-label text-faint">
              <CheckIcon className="size-3 shrink-0 text-positive" />
              <span className="truncate">Shared {formatRelative(share.createdAt)}{changed ? null : ` · ${audienceLine(share.audience)}`}</span>
            </span>
            {stopping ? (
              <span className="flex shrink-0 items-center gap-1">
                <Action size={size} disabled={busy} onClick={() => setStopping(false)}>Keep sharing</Action>
                <Action size={size} tone="danger" data-share-action="stop-confirm" disabled={busy} onClick={() => void threadShares.stop(share).then((ok) => ok && setStopping(false))}>
                  {busy ? <Spinner /> : null}Stop now
                </Action>
              </span>
            ) : (
              <Action size={size} tone="danger" data-share-action="stop" disabled={busy} onClick={() => setStopping(true)}>
                Stop sharing
              </Action>
            )}
          </div>
          {stopping ? <p className="text-label text-faint">The link stops working at once, for everyone who has it.</p> : null}
        </>
      ) : listFailure ? null : (
        <div className={cn("flex", touch ? "flex-col" : "justify-end")}>
          <Action tone="solid" size={compact ? "sm" : "md"} data-share-action="create" className={touch ? "h-11" : undefined} disabled={busy || !listed || !("audience" in chosen)} onClick={() => void create()}>
            {busy || !listed ? <Spinner /> : <LinkIcon />}Create link
          </Action>
        </div>
      )}
      {failure ? <p role="alert" className="text-label text-negative">{failure}</p> : null}
    </div>
  )
}

/**
 * The people a share names, as chips: an address becomes a chip at a comma, a space, Enter or Tab, and a pasted list
 * becomes chips at once. One that isn't an address is marked as it's typed; × or Backspace takes one off.
 */
function EmailChips({ chips, draft, touch, onChips, onDraft }: { chips: readonly string[]; draft: string; touch: boolean; onChips: (chips: string[]) => void; onDraft: (draft: string) => void }) {
  const add = (more: readonly string[]) => onChips([...new Set([...chips, ...more.map((each) => each.trim().toLowerCase()).filter(Boolean)])])
  const typed = (text: string) => {
    const parts = text.split(SEPARATOR)
    if (parts.length === 1) return onDraft(text)
    add(parts.slice(0, -1))
    onDraft(parts.at(-1) ?? "")
  }
  const key = (event: KeyboardEvent<HTMLInputElement>) => {
    if ((event.key === "Enter" || event.key === "Tab") && draft.trim()) {
      event.preventDefault()
      add([draft])
      onDraft("")
    } else if (event.key === "Backspace" && !draft && chips.length) onChips(chips.slice(0, -1))
  }
  const wrongDraft = draft.includes("@") && !isAddress(draft.trim()) && draft.trim().length > 3
  return (
    <div data-share-emails className={cn("flex min-h-9 flex-wrap items-center gap-1 bg-raised px-1.5 py-1 focus-within:ring-1 focus-within:ring-border", touch && "min-h-11", wrongDraft && "ring-1 ring-caution/60")}>
      {chips.map((email) => (
        <span key={email} data-share-email={isAddress(email) ? "ok" : "wrong"} className={cn("flex h-6 items-center gap-1 pl-2 pr-0.5 text-label", isAddress(email) ? "bg-fill-hover text-foreground" : "bg-caution/15 text-caution")}>
          {email}
          <button type="button" aria-label={`Remove ${email}`} onClick={() => onChips(chips.filter((each) => each !== email))} className="pressable flex size-5 items-center justify-center text-faint hover:text-foreground">
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <input
        aria-label="Email addresses"
        placeholder={chips.length ? "" : "ada@example.com, grace@example.com"}
        value={draft}
        onChange={(event) => typed(event.target.value)}
        onKeyDown={key}
        onBlur={() => {
          if (!draft.trim()) return
          add([draft])
          onDraft("")
        }}
        className="h-6 min-w-32 flex-1 bg-transparent px-1 text-ui text-foreground placeholder:text-faint focus:outline-none"
      />
    </div>
  )
}
