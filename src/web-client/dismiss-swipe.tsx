import { useRef, type ReactNode } from "react"
import { EyeOffIcon } from "lucide-react"
import { putAside } from "./dismissed-asks"
import { useRowGestures } from "./row-gestures"
import { Sheet, SheetScroll } from "./sheet"

/**
 * An ask's card under a finger: swiped left it uncovers Dismiss, as a row uncovers Archive (`row-gestures.ts`), and a
 * full swipe, or Dismiss pressed, slides it out and puts it aside. Taps are the card's own: its answers and its head.
 */
export function DismissSwipe({ onDismiss, children }: { onDismiss: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const front = useRef<HTMLDivElement>(null)
  useRowGestures(box, front, true, { onArchive: onDismiss })
  return (
    <div ref={box} data-dismiss-swipe className="web-swipe">
      <div className="web-swipe-actions" aria-hidden>
        <button type="button" tabIndex={-1} data-swipe-action="archive" className="web-swipe-archive">
          <EyeOffIcon className="size-5" />
          <span>Dismiss</span>
        </button>
      </div>
      <div ref={front}>{children}</div>
    </div>
  )
}

/** One way to clear Needs you: its words, how many asks it puts aside, and those asks. */
export interface ClearChoice {
  label: string
  keys: readonly string[]
}

/**
 * Needs you's Clear: the asks put aside a few at a time, without answering any, for a list gone stale: those waiting
 * over a day, or all of them. Each says how many it takes; Undo brings them back.
 */
export function ClearSheet({ open, onDismiss, choices }: { open: boolean; onDismiss: () => void; choices: readonly ClearChoice[] }) {
  return (
    <Sheet open={open} onDismiss={onDismiss} label="Clear Needs you">
      <h3 className="web-sheet-title">Clear Needs you</h3>
      <SheetScroll className="flex flex-col px-2 pb-[calc(var(--safe-bottom,env(safe-area-inset-bottom))+12px)]">
        <p className="px-3 pb-2 text-label text-muted-foreground">Dismissed asks stay in their Threads to answer. Nothing is denied.</p>
        {choices.map((choice) => (
          <button
            key={choice.label}
            type="button"
            data-clear-choice={choice.keys.length}
            className="web-choice"
            onClick={() => {
              onDismiss()
              putAside(choice.keys, choice.keys.length === 1 ? "1 ask dismissed" : `${choice.keys.length} asks dismissed`)
            }}
          >
            <EyeOffIcon className="size-[18px]" />
            <span className="flex-1">{choice.label}</span>
            <span className="tabular text-label text-faint">{choice.keys.length}</span>
          </button>
        ))}
      </SheetScroll>
    </Sheet>
  )
}
