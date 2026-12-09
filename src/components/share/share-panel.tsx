import { CheckIcon, CopyIcon, LinkIcon } from "lucide-react"
import { useState } from "react"
import { ShareAudienceSchema, type ShareAudience } from "@mako/protocol/shares"
import { Action, FIELD, Segmented } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { copyShareLink, liveShareOf, threadShares, useShares } from "@/state/thread-shares"
import { AUDIENCE_WORDS, SHARE_LINE, audienceLine } from "./share-words"

type Who = "link" | "emails"

/** The addresses a field names: split at commas, spaces and new lines, each read as its lower case, once. */
function addressesOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((each) => each.trim().toLowerCase()).filter(Boolean))]
}

/** The audience the panel's choice says, or why it says none yet. */
function audienceOf(who: Who, text: string): { audience: ShareAudience } | { problem: string } {
  if (who === "link") return { audience: { kind: "link" } }
  const emails = addressesOf(text)
  if (!emails.length) return { problem: "Add the email address of each person who may watch it." }
  const parsed = ShareAudienceSchema.safeParse({ kind: "emails", emails })
  return parsed.success ? { audience: parsed.data } : { problem: `Check the addresses: ${emails.filter((email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)).join(", ") || "up to 50"}.` }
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
  const listed = useShares((state) => state.shares !== undefined)
  const failure = useShares((state) => (state.failure?.conversation === conversation ? state.failure.message : undefined))
  const [stopping, setStopping] = useState(false)
  const held = share?.audience
  const [who, setWho] = useState<Who>(held?.kind === "emails" ? "emails" : "link")
  const [text, setText] = useState(held?.kind === "emails" ? held.emails.join(", ") : "")
  // The account's word on who may watch, read after the panel opened or changed elsewhere: the choice follows it.
  const [seen, setSeen] = useState(held)
  if (held !== seen) {
    setSeen(held)
    setWho(held?.kind === "emails" ? "emails" : "link")
    setText(held?.kind === "emails" ? held.emails.join(", ") : "")
  }
  const chosen = audienceOf(who, text)
  const changed = share && "audience" in chosen && !sameAudience(chosen.audience, share.audience)
  const create = async () => {
    if (!("audience" in chosen)) return
    const made = await threadShares.share(conversation, chosen.audience)
    if (made) await copyShareLink(made)
  }
  const size = touch ? "md" : "sm"
  return (
    <div data-share-panel={share ? "live" : "off"} className="flex flex-col gap-3">
      <p className={cn("leading-relaxed text-pretty text-muted-foreground", compact ? "text-label" : "text-ui")}>{SHARE_LINE}</p>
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
            <textarea
              aria-label="Email addresses"
              placeholder="ada@example.com, grace@example.com"
              value={text}
              rows={2}
              onChange={(event) => setText(event.target.value)}
              className={cn(touch ? "web-field min-h-16" : cn(FIELD, "h-auto min-h-14 py-1.5"), "resize-none")}
            />
            <p className="text-label text-faint">They sign in to Mako as that address to watch it.</p>
          </>
        ) : null}
        {"problem" in chosen && text.trim() ? <p className="text-label text-caution">{chosen.problem}</p> : null}
      </div>
      {share ? (
        <>
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="Share link"
              value={share.url}
              onFocus={(event) => event.currentTarget.select()}
              className={cn(touch ? "web-field min-w-0 flex-1" : cn(FIELD, "flex-1 font-mono text-label"))}
            />
            {changed ? (
              <Action tone="solid" size={compact ? "sm" : "md"} data-share-action="save" disabled={busy} onClick={() => "audience" in chosen && void threadShares.change(share, chosen.audience)}>
                {busy ? <Spinner /> : null}Save
              </Action>
            ) : (
              <Action tone="solid" size={compact ? "sm" : "md"} data-share-action="copy" onClick={() => void copyShareLink(share)}>
                <CopyIcon />Copy link
              </Action>
            )}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5 text-label text-faint">
              <CheckIcon className="size-3 shrink-0 text-positive" />
              <span className="truncate">Shared {formatRelative(share.createdAt)} · {audienceLine(share.audience)}</span>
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
      ) : (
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
