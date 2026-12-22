import { useEffect, useRef } from "react"
import { XIcon } from "lucide-react"
import { partOfWords } from "@mako/host/contracts/apex-belonging"
import { ApexMark } from "@/components/ui/apex-mark"
import { offerArmed } from "@/lib/apex-offer"
import { dismissApexOffer, fileUnderApex, useShownOffer } from "@/state/apex-belonging"
import { useOnScreen } from "@/state/thread-sessions"

/**
 * "Part of Thread Environments and Cloud?": a Thread of its own that its host's router clearly places under an Apex
 * (`mako:apex-belongs`), offered above the composer in one quiet line with its one action. File it there makes it one
 * of the Apex's Fins, history and all, with Undo in the toast; × says it isn't, and it isn't offered again. Nothing
 * while the host offers nothing: no line saying there's no Apex, or no model to ask. Never while a turn runs, nor in a
 * visit the person sent in (`offerShown`): the line stands where their next click on the composer would land.
 */
export function PartOfApexNote({ running }: { running: boolean }) {
  const here = useOnScreen()
  const thread = here.draft ? undefined : here.thread
  const offer = useShownOffer(thread, running)
  if (!offer || !thread) return null
  return <PartOfApexLine key={thread} thread={thread} offer={offer} />
}

/**
 * The line itself, for any client that knows the Thread on screen: the desk's composer, the phone's dock. Its button
 * files only once the line has stood on screen a moment (`offerArmed`): a click meant for what was there before it
 * appeared does nothing.
 */
export function PartOfApexLine({ thread, offer, className = "px-4 pt-2.5" }: { thread: string; offer: { apex: string; name: string; why: string }; className?: string }) {
  const shownAt = useRef<number | undefined>(undefined)
  useEffect(() => {
    shownAt.current = Date.now()
  }, [])
  return (
    <div data-part-of-apex={offer.name} title={`Why ${offer.name}: ${offer.why}`} className={`flex min-w-0 items-center gap-1.5 text-label text-faint ${className}`}>
      <ApexMark className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{partOfWords(offer.name)}</span>
      <button
        type="button"
        data-part-of-apex-file
        onClick={() => {
          if (offerArmed(shownAt.current, Date.now())) void fileUnderApex(thread, { thread: offer.apex, name: offer.name })
        }}
        className="pressable flex h-6 shrink-0 items-center bg-fill-hover px-2 text-ui text-foreground hover:bg-fill-selected"
      >
        File it there
      </button>
      <button
        type="button"
        aria-label="It isn't part of it"
        title="It isn't part of it"
        onClick={() => dismissApexOffer(thread, offer.apex)}
        className="pressable flex size-5 shrink-0 items-center justify-center text-faint hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  )
}
