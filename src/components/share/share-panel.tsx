import { CheckIcon, CopyIcon, LinkIcon } from "lucide-react"
import { useState } from "react"
import { Action, FIELD } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { copyShareLink, liveShareOf, threadShares, useShares } from "@/state/thread-shares"
import { SHARE_LINE } from "./share-words"


/**
 * Sharing one conversation, the same on every device: what's shared in one line, then Create link, or the live link
 * with Copy link and Stop sharing. `touch`: the phone's sheet, its buttons a thumb's height.
 */
export function SharePanel({ conversation, touch = false }: { conversation: string; touch?: boolean }) {
  const share = useShares((state) => liveShareOf(state, conversation))
  const busy = useShares((state) => state.busy === conversation)
  const listed = useShares((state) => state.shares !== undefined)
  const failure = useShares((state) => (state.failure?.conversation === conversation ? state.failure.message : undefined))
  const [stopping, setStopping] = useState(false)
  const create = async () => {
    const made = await threadShares.share(conversation)
    if (made) await copyShareLink(made)
  }
  const button = touch ? "web-button" : undefined
  return (
    <div data-share-panel={share ? "live" : "off"} className="flex flex-col gap-3">
      <p className="text-ui leading-relaxed text-pretty text-muted-foreground">{SHARE_LINE}</p>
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
            {touch ? null : (
              <Action tone="solid" size="md" data-share-action="copy" onClick={() => void copyShareLink(share)}>
                <CopyIcon />Copy link
              </Action>
            )}
          </div>
          {touch ? (
            <button type="button" data-share-action="copy" className="web-button" onClick={() => void copyShareLink(share)}>
              Copy link
            </button>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-label text-faint">
              <CheckIcon className="size-3 text-positive" />Shared {formatRelative(share.createdAt)}
            </span>
            {stopping ? (
              <span className="flex items-center gap-1">
                <Action size={touch ? "md" : "sm"} disabled={busy} onClick={() => setStopping(false)}>Keep sharing</Action>
                <Action size={touch ? "md" : "sm"} tone="danger" data-share-action="stop-confirm" disabled={busy} onClick={() => void threadShares.stop(share).then((ok) => ok && setStopping(false))}>
                  {busy ? <Spinner /> : null}Stop now
                </Action>
              </span>
            ) : (
              <Action size={touch ? "md" : "sm"} tone="danger" data-share-action="stop" disabled={busy} onClick={() => setStopping(true)}>
                Stop sharing
              </Action>
            )}
          </div>
          {stopping ? <p className="text-label text-faint">The link stops working at once, for anyone who has it.</p> : null}
        </>
      ) : touch ? (
        <button type="button" data-share-action="create" className={button} disabled={busy || !listed} onClick={() => void create()}>
          {busy ? "Making the link…" : "Create link"}
        </button>
      ) : (
        <div className="flex justify-end">
          <Action tone="solid" size="md" data-share-action="create" disabled={busy || !listed} onClick={() => void create()}>
            {busy || !listed ? <Spinner /> : <LinkIcon />}Create link
          </Action>
        </div>
      )}
      {failure ? <p role="alert" className="text-label text-negative">{failure}</p> : null}
    </div>
  )
}
