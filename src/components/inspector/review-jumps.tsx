import { useRef, useSyncExternalStore } from "react"
import { describe, lines, reviewFocus, type ReviewFocus } from "./use-review-jumps"
import { ArrowLeftIcon, ArrowLeftRightIcon } from "lucide-react"
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { LineMatch, ReviewMatches } from "@/lib/review-matches"

export function ReviewBack({ previous, announcement, back }: {
  previous?: string
  announcement?: string
  back?: () => void
}) {
  return (
    <>
      <span className="sr-only" role="status">{announcement}</span>
      {previous ? (
        <button
          type="button"
          data-review-back=""
          aria-label={`Back to ${previous}`}
          aria-keyshortcuts="Alt+ArrowLeft"
          title={`Back to ${previous} (Alt + ←)`}
          className="pressable inline-flex h-6 shrink-0 items-center gap-1 px-1 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
          onClick={back}
        >
          <ArrowLeftIcon className="size-3.5" />Back
        </button>
      ) : null}
    </>
  )
}

export function MatchButton({ path, matches, revision, jump }: {
  path: string
  matches: ReviewMatches
  revision: symbol
  jump: (path: string, match: LineMatch, focus?: ReviewFocus) => void
}) {
  const returning = useRef<ReviewFocus | undefined>(undefined)
  const followed = useRef(false)
  const links = useSyncExternalStore(matches.subscribe, () => matches.get(revision, path))
  const first = links?.[0]
  if (!links || !first) return null
  const go = (link: LineMatch, from?: ReviewFocus) => {
    if (!matches.get(revision, path)?.includes(link)) return
    followed.current = links.length > 1
    jump(link.there.path, link, from)
  }
  const many = links.length > 1
  const button = (
    <button
      type="button"
      data-review-match={path}
      onPointerDownCapture={() => {
        returning.current = reviewFocus()
      }}
      className="pressable inline-flex h-6 shrink-0 items-center gap-1 px-1.5 text-label text-muted-foreground hover:bg-fill-hover hover:text-foreground"
      aria-label={many ? `Show ${links.length} matching blocks` : `Jump to ${first.length} matching lines in ${describe(first)}`}
      onMouseDown={many ? undefined : (event) => event.preventDefault()}
      onClick={many ? undefined : () => go(first)}
    >
      <ArrowLeftRightIcon className="size-3.5" />
      <span className="hidden @min-[560px]/file:inline">{many ? `${links.length} matches` : `${first.length} matching lines`}</span>
    </button>
  )
  if (!many) return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>Lines {lines(first.here, first.length)} match {describe(first)}</TooltipContent>
    </Tooltip>
  )
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>{button}</MenuTrigger>
      <MenuContent align="end" onCloseAutoFocus={(event) => {
        if (followed.current) event.preventDefault()
        followed.current = false
        returning.current = undefined
      }}>
        <MenuLabel>Exact matches in loaded files</MenuLabel>
        {links.map((link) => (
          <MenuItem key={`${link.here.side}:${link.here.start}`} onSelect={() => go(link, returning.current?.field ? returning.current : { button: path })}>
            <span className="tabular text-faint">{lines(link.here, link.length)}</span>
            <span className="max-w-80 truncate">{describe(link)}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}
