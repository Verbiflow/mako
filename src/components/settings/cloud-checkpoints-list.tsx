import { useEffect, useState } from "react"
import type { CloudCheckpointItem } from "@mako/host/contracts/cloud-threads"
import type { MoveLeftWhy } from "@mako/protocol/moves"
import { Action } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { formatBytes, formatRelative } from "@/lib/format"
import { handOff } from "@/state/handoff"

/** Why a path stayed on this Mac, in the list's words. */
const STAYED = { secret: "a secret", "too-large": "over 8 MB", folder: "a dependency or build folder", unreadable: "couldn't be read", elsewhere: undefined, "older-cloud": undefined } as const satisfies Record<MoveLeftWhy, string | undefined>

/**
 * Each Thread this Mac keeps a cloud checkpoint of, as the account holds it: its name, how old, how big, what it holds
 * and what stayed here, with Delete; and Delete all. Read from the account when it opens, and again after a delete. A
 * Thread still changing keeps a new one at its next change; the switch above stops them all.
 */
export function CloudCheckpointsList() {
  const [items, setItems] = useState<CloudCheckpointItem[] | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const read = () =>
    handOff.listCheckpoints().then(
      (listed) => {
        setItems(listed)
        setFailed(null)
      },
      (error: Error) => setFailed(error.message),
    )
  useEffect(() => void read(), [])
  const remove = async (thread?: string) => {
    setBusy(thread ?? "all")
    await handOff.deleteCheckpoints(thread).catch((error: Error) => setFailed(error.message))
    await read()
    setBusy(null)
  }
  if (failed && !items)
    return (
      <div className="flex items-center justify-between gap-4 text-label text-muted-foreground" data-cloud-checkpoints="failed">
        <span>{`Your account didn't answer: ${failed}`}</span>
        <Action onClick={() => void read()}>Try again</Action>
      </div>
    )
  if (!items) return <Spinner className="size-4 text-muted-foreground" />
  if (!items.length) return <p className="text-label text-muted-foreground" data-cloud-checkpoints="none">Nothing yet. A Thread keeps one once it has work that isn't pushed.</p>
  return (
    <div className="flex flex-col gap-1" data-cloud-checkpoints={items.length}>
      {items.map((item) => (
        <div key={item.thread} className="flex items-center justify-between gap-4 px-2 py-1.5 hover:bg-foreground/[0.03]" data-cloud-checkpoint={item.thread}>
          <div className="min-w-0">
            <div className="truncate text-ui text-foreground">{item.title ?? "A Thread"}</div>
            <div className="truncate text-label text-muted-foreground">{described(item)}</div>
          </div>
          <Action disabled={busy !== null} onClick={() => void remove(item.thread)}>
            {busy === item.thread ? "Deleting…" : "Delete"}
          </Action>
        </div>
      ))}
      <div className="flex justify-end pt-1">
        <Action disabled={busy !== null} onClick={() => void remove()} data-cloud-checkpoints-delete-all>
          {busy === "all" ? "Deleting…" : "Delete all"}
        </Action>
      </div>
    </div>
  )
}

/** "12 min ago · 340 KB · 3 changed files, 2 commits · stayed here: a secret, a dependency or build folder". */
function described(item: CloudCheckpointItem): string {
  const held = [
    item.changed ? `${item.changed} changed file${item.changed === 1 ? "" : "s"}` : undefined,
    item.unpushed ? `${item.unpushed} commit${item.unpushed === 1 ? "" : "s"}` : undefined,
  ].filter(Boolean).join(", ")
  const stayed = [...new Set(item.left.flatMap((each) => STAYED[each.why] ?? []))]
  return [formatRelative(item.at), formatBytes(item.bytes), held, stayed.length ? `stayed here: ${stayed.join(", ")}` : undefined].filter(Boolean).join(" · ")
}
