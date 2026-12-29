import { useMemo, useState } from "react"
import { ChevronRightIcon, FolderOpenIcon, Trash2Icon } from "lucide-react"
import type { ReclaimItem, ReclaimOutcome, ReclaimPlan, ReclaimStore } from "@mako/host/contracts/storage"
import { Action, Check, Chip, IconAction, ListCard, ListCardRow } from "@/components/ui/kit"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { formatAgo, formatBytes, plural } from "@/lib/format"
import { desktop } from "@/state/desktop"
import { useCloudAccount } from "@/state/cloud-account"

const PAGE = 12
const STORES = {
  scratch: "Scratch",
  "thread-data": "Thread data",
  "app-data": "Old data folder",
  worktrees: "Worktree",
  snapshots: "Rewind",
  cold: "To your account",
  "build-output": "Build output",
} satisfies Record<ReclaimStore, string>

function basis(item: ReclaimItem) {
  if (!item.measurement) return "Estimate"
  const { cached, at, kind } = item.measurement
  return [kind === "logical" ? "Logical" : "Allocated", cached ? "cached" : "", formatAgo(at)].filter(Boolean).join(" · ")
}

function ItemRow({ item, checked, onCheck }: { item: ReclaimItem; checked?: boolean; onCheck?: () => void }) {
  return (
    <ListCardRow className="flex items-start gap-2" data-reclaim-item={item.class}>
      {onCheck ? <Check label={`Select ${item.label}`} checked={checked === true} onChange={onCheck} /> : null}
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-ui text-foreground">{item.label}</span>
          <Chip>{STORES[item.store]}</Chip>
          <span className="ml-auto text-label text-muted-foreground tabular-nums">
            {item.bytes === null ? "Size unknown" : `${formatBytes(item.bytes)} · ${basis(item)}`}
          </span>
        </div>
        <p className="mt-1 text-label leading-relaxed text-muted-foreground">
          {[item.project, item.usedAt && `used ${formatAgo(item.usedAt)}`, item.class === "keep" ? "Kept" : item.class === "approve" ? "Needs review" : "", item.reason].filter(Boolean).join(" · ")}
        </p>
      </div>
      <IfCanReveal>
        <IconAction label={`Show the folder for ${item.label}`} size="xs" onClick={() => void desktop.revealPath(item.path)}>
          <FolderOpenIcon />
        </IconAction>
      </IfCanReveal>
    </ListCardRow>
  )
}

interface Group {
  key: string
  title: string
  items: ReclaimItem[]
  measured: number
  estimates: number
  unknown: number
  cached: number
  logical: boolean
}

/** Keep estimates out of measured totals. A family can include a mix of stores and protection reasons. */
function groupPlan(plan: ReclaimPlan) {
  const groups = new Map<string, Group>()
  const packages: ReclaimItem[] = []
  const ready: ReclaimItem[] = []
  for (const item of plan.items) {
    if (item.reviewedSet && item.store === "snapshots" && item.class === "now" && item.parts?.length && item.bytes !== null) {
      ready.push(item)
      continue
    }
    if (item.reviewedSet && item.store === "build-output" && item.class === "approve" && item.bytes !== null) {
      packages.push(item)
      continue
    }
    const thread = item.family?.thread ?? item.thread
    const key = thread ? `thread:${thread}` : item.project ? `project:${item.project}` : item.id
    let group = groups.get(key)
    if (!group) {
      group = { key, title: item.family?.title ?? (thread ? item.label : item.project ?? item.label), items: [], measured: 0, estimates: 0, unknown: 0, cached: 0, logical: false }
      groups.set(key, group)
    }
    group.items.push(item)
    if (item.bytes === null) group.unknown++
    else if (!item.measurement) group.estimates += item.bytes
    else {
      if (item.measurement.cached) group.cached += item.bytes
      else group.measured += item.bytes
      group.logical = item.measurement.kind === "logical"
    }
  }
  return { ready, packages, groups: [...groups.values()].sort((a, b) => b.measured - a.measured || b.cached - a.cached || b.estimates - a.estimates) }
}

function Family({ group }: { group: Group }) {
  const [limit, setLimit] = useState(PAGE)
  const [open, setOpen] = useState(false)
  const { items, measured, estimates, unknown, cached, logical } = group
  const sizes = [
    measured > 0 && `${formatBytes(measured)} ${logical ? "logical" : "allocated"}`,
    estimates > 0 && `${formatBytes(estimates)} estimated`,
    cached > 0 && `${formatBytes(cached)} cached`,
    unknown > 0 && `${unknown} unknown`,
  ].filter(Boolean).join(" · ")
  return (
    <details data-family className="group border-b border-foreground/5 last:border-0" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="pressable flex cursor-pointer list-none items-center gap-2 py-3 hover:bg-fill-hover [&::-webkit-details-marker]:hidden">
        <ChevronRightIcon className="size-3.5 shrink-0 text-faint group-open:rotate-90" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-ui font-medium [overflow-wrap:anywhere]">{group.title}</span>
            <span className="text-label text-muted-foreground tabular-nums">{sizes || formatBytes(0)}</span>
          </div>
          <p className="mt-0.5 text-label text-faint">
            {plural(items.length, "item")} · {[...new Set(items.map(item => STORES[item.store]))].join(", ")}
          </p>
        </div>
      </summary>
      {open ? <div className="border-l border-foreground/10 pl-3">
        {items.slice(0, limit).map(item => <ItemRow key={item.id} item={item} />)}
        {items.length > limit ? <Action size="xs" onClick={() => setLimit(limit + PAGE)}>Show more items</Action> : null}
      </div> : null}
    </details>
  )
}

function Selection({ items, onRemove, packages = false }: { packages?: boolean; items: ReclaimItem[]; onRemove: (ids: string[], consent: "now" | "approve") => void }) {
  const [selected, setSelected] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const chosen = items.filter(item => selected.includes(item.id))
  const count = chosen.reduce((sum, item) => sum + (item.parts?.length ?? 0), 0)
  return (
    <div data-checkpoints={packages ? undefined : true} data-packages={packages || undefined}>
      <h4 className="text-ui font-medium">{packages ? "Duplicate package files" : "Rewind checkpoints"}</h4>
      <p className="mt-1 text-label text-muted-foreground">{packages ? "Choose matching files in Done checkouts. Each copy stays independently editable. Files may already share disk space." : "Choose sets to remove. Mako checks the budget and active turns again before removal."}</p>
      <ListCard>
        {items.slice(0, limit).map(item => (
          <ItemRow key={item.id} item={item} checked={selected.includes(item.id)} onCheck={() => {
            setConfirming(false)
            setSelected(selected.includes(item.id) ? selected.filter(id => id !== item.id) : [...selected, item.id])
          }} />
        ))}
        {items.length > limit ? <Action size="xs" onClick={() => setLimit(limit + PAGE)}>Show more sets</Action> : null}
        {chosen.length ? (
          <ListCardRow className="flex flex-wrap items-center gap-2">
            <span className="flex-auto text-label text-muted-foreground" aria-live="polite">
              {packages ? plural(chosen.length, "file") : plural(count, "checkpoint")} · {formatBytes(chosen.reduce((sum, item) => sum + (item.bytes ?? 0), 0))} {packages ? "allocated" : "estimated"}
            </span>
            {confirming ? <>
              <p className="w-full text-label text-foreground">{packages ? "Replace the selected files with identical copies that share disk space until edited?" : "Rewind will no longer reach these turns. This can’t be undone."}</p>
              <Action size="xs" onClick={() => setConfirming(false)}>Cancel</Action>
              <Action size="xs" tone="tonal" className={packages ? undefined : "text-negative"} onClick={() => onRemove(chosen.map(item => item.id), packages ? "approve" : "now")}>
                {packages ? "Replace copies" : <><Trash2Icon className="size-3" />Remove checkpoints</>}
              </Action>
            </> : <Action size="xs" tone="tonal" onClick={() => setConfirming(true)}>Review selection</Action>}
          </ListCardRow>
        ) : null}
      </ListCard>
    </div>
  )
}

export function StorageReview({ plan, busy, onRemove }: { plan: ReclaimPlan; busy: boolean; onRemove: (ids: string[], consent: "now" | "approve") => void }) {
  const [limit, setLimit] = useState(PAGE)
  const { ready, groups, packages } = useMemo(() => groupPlan(plan), [plan])
  const device = useCloudAccount(({ account }) => account?.state.status === "signed-in" ? account.state.device.name : undefined)
  return (
    <div className="flex min-w-0 flex-col gap-4" data-storage-review>
      <div>
        <h4 className="text-ui font-medium [overflow-wrap:anywhere]">Storage on {device || "this device"}</h4>
        <p className="mt-1 text-label leading-relaxed text-muted-foreground">
          Allocated space may include shared blocks. Logical sizes count file lengths. Cached sizes may be out of date. Removing files can free less space.
        </p>
      </div>
      {!busy && ready.length ? <Selection key={"rewind" + plan.at} items={ready} onRemove={onRemove} /> : null}
      {!busy && packages.length ? <Selection key={"packages" + plan.at} items={packages} onRemove={onRemove} packages /> : null}
      {groups.length ? <div>
        <h4 className="text-ui font-medium">Review only · {plural(groups.length, "group")}</h4>
        <p className="mt-1 text-label leading-relaxed text-muted-foreground">
          Open a group to inspect related Threads and folders. Finish active work or save pending changes, then choose Look again.
        </p>
        <ListCard>
          {groups.slice(0, limit).map(group => <Family key={group.key} group={group} />)}
        </ListCard>
        {groups.length > limit ? <Action size="xs" tone="tonal" onClick={() => setLimit(limit + PAGE)}>Show more groups ({groups.length - limit} left)</Action> : null}
      </div> : null}
      {!busy && !plan.items.length ? <p className="text-label text-faint">No items to review.</p> : null}
    </div>
  )
}

const TRIGGERS = { person: "when you asked", "low disk": "when the disk ran low", done: "from Done Threads' build output" } satisfies Record<ReclaimOutcome["trigger"], string>

function reclaimLine(outcome: ReclaimOutcome): string {
  const when = `${TRIGGERS[outcome.trigger]}, ${formatAgo(outcome.at)}`
  if (outcome.unmatched && !outcome.removed.length && !outcome.kept.length) {
    return `Nothing matched the current preview ${when}. Choose Look again to review the available sets.`
  }
  const rows = [...outcome.removed, ...outcome.kept]
  const packages = rows.length > 0 && rows.every(item => item.store === "build-output" && item.reviewedSet)
  const checkpoints = rows.length > 0 && rows.every(item => item.store === "snapshots" && item.parts?.length)
  const count = (items: ReclaimItem[]) => checkpoints
    ? plural(items.reduce((total, item) => total + (item.parts?.length ?? 0), 0), "checkpoint")
    : plural(items.length, "item")
  const change = !outcome.measuredFreeSpace ? "Free space change unknown"
    : outcome.freedBytes ? `Free space increased by ${formatBytes(outcome.freedBytes)}` : "No increase in free space"
  const kept = outcome.kept.length ? ` ${count(outcome.kept)} left for review. ${outcome.kept[0]!.reason}` : ""
  const unmatched = outcome.unmatched ? ` ${plural(outcome.unmatched, "selection")} no longer matched. Choose Look again.` : ""
  return `${change} ${when}. ${count(outcome.removed)} ${packages ? "replaced" : "removed"}.${kept}${unmatched}`
}

/** The latest removals, the person's and the low-disk pass's, newest first. */
export function ReclaimHistory({ reclaims }: { reclaims: readonly ReclaimOutcome[] }) {
  if (!reclaims.length) return null
  return (
    <div className="flex flex-col gap-1 pt-3" data-storage-reclaims>
      {reclaims.map((outcome) => <p key={`${outcome.trigger}:${outcome.at}`} className="text-label text-faint">{reclaimLine(outcome)}</p>)}
    </div>
  )
}
