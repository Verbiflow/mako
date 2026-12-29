import { useEffect, useState } from "react"
import { CheckIcon, CopyIcon, Share2Icon } from "lucide-react"
import type { ManagedShare, ShareListing } from "@mako/protocol/shares"
import { Action, Eyebrow, ListCard, ListCardRow } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { copyShareLink, threadShares, useShares } from "@/state/thread-shares"
import { useShareExpiry } from "./use-share-expiry"
import { audienceLine } from "./share-words"

/**
 * The account's shared Threads and outputs, in Settings beside its browsers and devices: each live link with Copy and Stop, then
 * those stopped in the last week, so a person sees at a glance what anyone with a link can watch. Read as it's shown.
 */
/** `onOpen`: opens the shared Thread, from its row: the desk's and the web's own way there. */
export function SharedLinks({ touch = false, onOpen }: { touch?: boolean; onOpen?: (share: ShareListing) => void }) {
  const shares = useShares((state) => state.shares)
  const failure = useShares((state) => state.listFailure)
  useEffect(() => void threadShares.load(), [])
  const empty = shares?.length === 0
  return (
    <div className="flex flex-col gap-2" data-shared-links>
      {touch ? <h2 className="text-label font-medium text-faint">Shared links</h2> : <Eyebrow>Shared links</Eyebrow>}
      {failure && empty ? null : (
        <ListCard className={touch ? "flex flex-col px-0" : undefined}>
          {shares === undefined ? (
            <ListCardRow className="flex items-center gap-2 text-ui text-muted-foreground"><Spinner className="size-3.5" />Reading your shared links…</ListCardRow>
          ) : empty ? (
            <ListCardRow>
              <p className="text-ui text-muted-foreground">Nothing is shared. Share a Thread from its menu or a saved file from Runs.</p>
            </ListCardRow>
          ) : (
            shares.map((share) => <SharedLinkRow key={share.token} share={share} touch={touch} {...(onOpen && { onOpen })} />)
          )}
        </ListCard>
      )}
      {failure ? (
        <p className="flex items-center gap-2 px-1 text-label text-negative">
          <span className="min-w-0 flex-1">Your shared links couldn't be read: {failure}</span>
          <Action size="xs" onClick={() => void threadShares.load()}>Try again</Action>
        </p>
      ) : (
        <p className="px-1 text-label leading-relaxed text-faint">Stopping a link ends it at once, with everything it showed.</p>
      )}
    </div>
  )
}

function SharedLinkRow({ share, touch, onOpen }: { share: ManagedShare; touch: boolean; onOpen?: (share: ShareListing) => void }) {
  const output = "output" in share ? share : undefined
  const key = "conversation" in share ? share.conversation : share.token
  const title = "title" in share ? share.title || "A Thread" : `${share.output.file} · v${share.output.revision}`
  const expired = useShareExpiry(output?.expiresAt)
  const stale = useShares((state) => !!state.listFailure)
  const busy = useShares((state) => state.busy === key)
  const failure = useShares((state) => (state.failure?.conversation === key ? state.failure.message : undefined))
  const [confirming, setConfirming] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1_500)
    return () => clearTimeout(timer)
  }, [copied])
  const stopped = Boolean(share.stoppedAt || expired || output?.unavailable)
  return (
    <ListCardRow data-shared-link={stopped ? "stopped" : "live"} className={cn("flex items-center gap-3", touch && "min-h-14 px-4")}>
      <div className={cn("flex size-8 shrink-0 items-center justify-center bg-fill-hover [&_svg]:size-4", stopped ? "text-faint" : "text-muted-foreground")}>
        <Share2Icon />
      </div>
      <div className="min-w-0 flex-1">
        {onOpen && "conversation" in share ? (
          <button type="button" data-shared-link-open onClick={() => onOpen(share)} className={cn("block max-w-full truncate text-left text-ui font-medium hover:underline", stopped && "text-muted-foreground")}>
            {title}
          </button>
        ) : (
          <span className={cn("block truncate text-ui font-medium", stopped && "text-muted-foreground")}>{title}</span>
        )}
        <p className={cn("mt-0.5 text-label", output ? "[overflow-wrap:anywhere]" : "truncate", failure ? "text-negative" : confirming ? "text-caution" : "text-faint")}>
          {failure ?? (confirming && !stopped ? "Everyone with the link loses it at once." : share.stoppedAt ? `Stopped ${formatRelative(share.stoppedAt)}` : output ? (
            <>{output.audience.emails.join(", ")}<br />{expired ? "Expired" : output.unavailable ? "Unavailable" : "Expires"} {output.unavailable && !expired ? null : new Date(output.expiresAt).toLocaleString()}</>
          ) : `${audienceLine(share.audience)} · shared ${formatRelative(share.createdAt)}`)}
        </p>
      </div>
      {stopped ? null : confirming ? (
        <div className="flex shrink-0 items-center gap-1">
          <Action size="xs" disabled={busy} onClick={() => setConfirming(false)}>Keep</Action>
          <Action size="xs" tone="danger" disabled={busy} onClick={() => void threadShares.stop(share).then((ok) => ok && setConfirming(false))}>
            {busy ? <Spinner /> : null}Stop
          </Action>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <Action size="xs" disabled={stale} aria-label={`Copy the link to ${title}`} onClick={() => void copyShareLink(share).then(setCopied)}>
            {copied ? <CheckIcon /> : <CopyIcon />}{copied ? "Copied" : "Copy"}
          </Action>
          <Action size="xs" tone="danger" data-share-action="stop" onClick={() => setConfirming(true)}>Stop</Action>
        </div>
      )}
    </ListCardRow>
  )
}
