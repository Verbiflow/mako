import { personNow } from "@/state/screen-origin"
import { z } from "zod"
import { ArchiveIcon, ChevronRightIcon, GitPullRequestIcon, Trash2Icon } from "lucide-react"
import type { AutomationRun } from "@mako/host/contracts/automations"
import { desktop } from "@/state/desktop"

const ItemSchema = z.object({
  key: z.string(),
  kind: z.string(),
  title: z.string().optional(),
  conversation: z.string().optional(),
  worktree: z.string().optional(),
  branch: z.string().optional(),
  detail: z.string(),
  actions: z.array(z.string()).optional(),
  pull: z.object({ url: z.string(), number: z.number() }).optional(),
})
const ItemsSchema = z.object({ items: z.array(z.unknown()) })

/** What Mako can do about each kind in one press; the gate prints the kind, not its buttons. */
function actionsOf(kind: string): readonly string[] {
  switch (kind) {
    case "unsaved-work":
    case "fin-stopped":
    case "turn-failed":
      return ["continue", "archive"]
    case "unanswered":
      return ["continue"]
    case "pull-request":
    case "pull-comments":
    case "pull-changes":
    case "pull-conflict":
      return ["continue", "open-pull"]
    case "merged-worktree":
      return ["remove-worktree", "archive"]
    default:
      return []
  }
}

/** The items a loose-ends gate found, read from the run's gate context; anything else there reads as none. */
function looseEndItems(run: AutomationRun): Array<Omit<z.infer<typeof ItemSchema>, "actions"> & { actions: readonly string[] }> {
  const parsed = ItemsSchema.safeParse(run.gate?.context)
  if (!parsed.success) return []
  return parsed.data.items.flatMap((item) => {
    const one = ItemSchema.safeParse(item)
    return one.success ? [{ ...one.data, actions: one.data.actions ?? actionsOf(one.data.kind) }] : []
  })
}

const BUTTON = "pressable flex h-6 shrink-0 items-center gap-1 px-1.5 text-label text-muted-foreground hover:bg-fill-selected hover:text-foreground"

/**
 * What a Loose ends run found, one line each with its Thread to open and what Mako can do about it in one press:
 * archive the Thread, remove a merged worktree, or open the pull request. Nothing here acts on its own.
 */
export function LooseEndItems({ run }: { run: AutomationRun }) {
  const items = looseEndItems(run)
  if (!items.length) return null
  return (
    <ul data-run-items={items.length} className="flex flex-col pt-1">
      {items.map((item) => (
        <li key={item.key} data-run-item={item.kind} className="flex min-w-0 flex-wrap items-center gap-x-2 py-1.5">
          <span className="min-w-0 basis-full wrap-anywhere text-label text-muted-foreground @3xl/detail:flex-1">
            {item.conversation ? (
              <button type="button" data-run-item-action="continue" className="pressable inline-flex max-w-full items-center gap-1 text-left font-medium text-foreground hover:underline" onClick={() => void openConversation(item.conversation!)}>
                {item.title || "Open Thread"}
                <ChevronRightIcon className="size-3 shrink-0" />
              </button>
            ) : item.title ? <span className="font-medium text-foreground">{item.title}</span> : null}
            <span className="block">{item.detail}</span>
          </span>
          {item.actions.includes("open-pull") && item.pull ? (
            <button type="button" data-run-item-action="open-pull" className={BUTTON} onClick={() => void desktop.openUrl(item.pull!.url)}>
              <GitPullRequestIcon className="size-3" />#{item.pull.number}
            </button>
          ) : null}
          {item.actions.includes("remove-worktree") && item.worktree ? (
            <button type="button" data-run-item-action="remove-worktree" className={BUTTON} onClick={() => void removeWorktreeOf(item.worktree!, item.branch ?? "")}>
              <Trash2Icon className="size-3" />
              Remove worktree
            </button>
          ) : null}
          {item.actions.includes("archive") && item.conversation ? (
            <button type="button" data-run-item-action="archive" className={BUTTON} onClick={() => void archiveConversation(item.conversation!)}>
              <ArchiveIcon className="size-3" />
              Archive
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

async function openConversation(conversation: string): Promise<void> {
  const by = personNow()
  const { acp } = await import("@/state/acp")
  acp.open(by, conversation)
}

async function archiveConversation(conversation: string): Promise<void> {
  const { threadLifecycle } = await import("@/state/thread-lifecycle")
  await threadLifecycle.archive([{ kind: "live", id: conversation }], true)
}

async function removeWorktreeOf(path: string, branch: string): Promise<void> {
  const { removeWorktree } = await import("@/state/worktrees")
  await removeWorktree({ path, branch })
}
