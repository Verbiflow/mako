import { Action } from "@/components/ui/kit"

/**
 * One quiet line under a field whose kept words changed while the person was writing in it (`useSyncedText`): another
 * device, or an agent's approved proposal, saved newer words. Theirs stay in the field until they choose; leaving the
 * field saves neither.
 */
export function NewerWords({ id, newer, keep, take, marker }: {
  id: string
  /** The newer words, shown on hover. */
  newer: string
  keep(): void
  take(): void
  /** The data attribute that names the field in tests and the page. */
  marker: Record<`data-${string}`, string>
}) {
  return (
    <p id={id} {...marker} className="-mt-1.5 flex items-center gap-1 text-label text-faint">
      <span className="min-w-0 flex-1 truncate" title={newer || "Now empty"}>
        Changed elsewhere while you were writing.
      </span>
      <Action size="xs" tone="quiet" data-newer-keep onMouseDown={(event) => event.preventDefault()} onClick={keep}>
        Keep yours
      </Action>
      <Action size="xs" tone="quiet" data-newer-take onMouseDown={(event) => event.preventDefault()} onClick={take}>
        Use the newer
      </Action>
    </p>
  )
}
