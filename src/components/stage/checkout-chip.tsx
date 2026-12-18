import { useEffect } from "react"
import { toast } from "sonner"
import { DropdownMenu } from "radix-ui"
import { ArrowUpIcon, CopyIcon, DiffIcon, FolderGit2Icon, FolderOpenIcon, GitBranchIcon, SquareArrowOutUpRightIcon, Trash2Icon } from "lucide-react"
import { useCurrentCheckout } from "./workspace-git"
import { workspaceName } from "@/lib/format"
import { homeRelative } from "@/lib/skill-matrix"
import { checkoutSentence, followCheckouts, useCheckoutHead } from "@/state/checkout-heads"
import { desktop } from "@/state/desktop"
import { IfCanReveal } from "@/components/ui/machine-gate"
import { prefsStore } from "@/state/prefs"
import { removeWorktree } from "@/state/worktrees"

const item = "flex cursor-default items-center gap-2 px-2 py-1.5 outline-none data-[highlighted]:bg-fill-hover"

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function copy(text: string, what: string): void {
  void navigator.clipboard.writeText(text).then(
    () => toast(`${what} copied`),
    () => toast.error(`The ${what.toLowerCase()} wasn't copied`)
  )
}

export function CheckoutName({ member, label }: { member?: string; label: string }) {
  return <>
    {member ? <span className="max-w-[38%] shrink-0 truncate text-muted-foreground">{member}</span> : null}
    {member ? <span aria-hidden className="shrink-0">·</span> : null}
    <span className="min-w-0 truncate">{label}</span>
  </>
}

/** A split pane without focus has no Git selection of its own. Never borrow the focused pane's status. */
export function BackgroundCheckout({ cwd }: { cwd: string }) {
  useEffect(() => followCheckouts([cwd]), [cwd])
  const head = useCheckoutHead(cwd)
  if (!head) return null
  const label = checkoutSentence(head)
  return <span className="max-w-36 truncate px-1.5 text-label text-faint" title={`${workspaceName(cwd)} · ${label}`}>{label}</span>
}

export function CheckoutChip({ cwd, device, composer }: { cwd?: string; device?: string; composer?: boolean }) {
  const { selected, folder, worktree, outside, where, message, linked } = useCurrentCheckout(cwd, device)
  const style = composer ? "h-7 max-w-60 gap-1.5 px-2 text-ui" : "h-6 max-w-60 gap-1 px-1.5 text-label"
  if (!cwd) return null
  if (!selected) return <span className={`flex min-w-0 items-center text-faint ${style}`}><span className="truncate">{message}</span></span>
  const { branch, changed, ahead } = selected
  const counts = [
    changed ? plural(changed, "uncommitted file", "uncommitted files") : "Working tree clean",
    ahead ? `${plural(ahead, "commit", "commits")} to push` : "",
  ].filter(Boolean).join(" · ")
  const description = `${where} · ${selected.label} · ${counts}`
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-checkout-chip={linked ? "worktree" : "checkout"}
          data-repository={selected.root}
          data-worktree-origin={outside ? "outside" : undefined}
          aria-label={description}
          title={description}
          className={`pressable flex min-w-0 shrink items-center overflow-hidden text-faint transition-colors duration-100 hover:bg-fill-hover hover:text-muted-foreground data-[state=open]:bg-fill-hover data-[state=open]:text-foreground ${style}`}
        >
          {linked ? <FolderGit2Icon className="size-3 shrink-0" /> : <GitBranchIcon className="size-3 shrink-0" />}
          <CheckoutName {...selected} />
          {!composer && (changed || ahead) ? (
            <span data-checkout-counts className="flex shrink-0 items-center gap-1.5 pl-0.5 tabular-nums">
              {changed ? (
                <span className="flex items-center gap-0.5">
                  <DiffIcon className="size-2.5" />
                  {changed}
                </span>
              ) : null}
              {ahead ? (
                <span className="flex items-center gap-0.5">
                  <ArrowUpIcon className="size-2.5" />
                  {ahead}
                </span>
              ) : null}
            </span>
          ) : null}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="overlay-panel z-50 w-72 max-w-[calc(100vw-1rem)] p-1 text-ui">
          <div className="px-2 pt-1 pb-1.5">
            <p className="wrap-anywhere text-label text-faint">{where}</p>
            <p className="wrap-anywhere font-medium">{selected.label}</p>
            <p className="text-label text-muted-foreground">{counts}</p>
            {/* Right-to-left so a long path gives up its start, not the folder's own name. */}
            <p dir="rtl" className="truncate text-left text-label text-faint" title={folder}>
              <bdi dir="ltr">{homeRelative(folder)}</bdi>
            </p>
          </div>
          {!device ? <>
            <DropdownMenu.Item className={item} onSelect={() => { void desktop.openInEditor(folder, prefsStore.get().externalEditor) }}>
              <SquareArrowOutUpRightIcon className="size-3.5" />Open in editor
            </DropdownMenu.Item>
            <IfCanReveal>
              <DropdownMenu.Item className={item} onSelect={() => { void desktop.revealPath(folder) }}>
                <FolderOpenIcon className="size-3.5" />Show the folder
              </DropdownMenu.Item>
            </IfCanReveal>
          </> : null}
          <DropdownMenu.Item className={item} onSelect={() => copy(folder, "Path")}>
            <CopyIcon className="size-3.5" />Copy path
          </DropdownMenu.Item>
          {branch ? (
            <DropdownMenu.Item className={item} onSelect={() => copy(branch, "Branch name")}>
              <GitBranchIcon className="size-3.5" />Copy branch name
            </DropdownMenu.Item>
          ) : null}
          {worktree && branch ? (
            <>
              <DropdownMenu.Separator className="h-2" />
              <DropdownMenu.Item data-checkout-action="remove-worktree" className={item} onSelect={() => { void removeWorktree({ path: worktree.path, branch }) }}>
                <Trash2Icon className="size-3.5" />{selected.member ? "Remove project worktree, keep branches" : "Remove worktree, keep branch"}
              </DropdownMenu.Item>
            </>
          ) : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
