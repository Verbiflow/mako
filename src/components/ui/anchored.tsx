import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"

import type { PressedPlace } from "@/lib/pressed-anchor"
import { cn } from "@/lib/utils"

/** What a popover opens at: the control's element or a ref to it; none opens near the top, centered. */
export type Anchor = Element | PressedPlace | null | undefined | React.RefObject<Element | null>

/** The title's id, so the popover is named by it. */
const TitleId = React.createContext<string | undefined>(undefined)

/** A phone's width: an anchored popover is a sheet from the bottom there, as `src/web-client/sheet.tsx` draws one. */
const PHONE_QUERY = "(max-width: 767px)"

function usePhoneWidth(): boolean {
  const [phone, setPhone] = React.useState(() => Boolean(globalThis.matchMedia?.(PHONE_QUERY).matches))
  React.useEffect(() => {
    const query = matchMedia(PHONE_QUERY)
    const changed = () => setPhone(query.matches)
    query.addEventListener("change", changed)
    return () => query.removeEventListener("change", changed)
  }, [])
  return phone
}

const SIDES = ["top", "right", "bottom", "left"] as const
type Side = (typeof SIDES)[number]
type Align = "start" | "center" | "end"
/** Where an open popover stays: its side, and its start edge's distance from its anchor's along that side. */
interface Held { side: Side; alignOffset: number; room: number; anchor: unknown }

/** Keys that move between a popover's buttons when focus is on one: a field keeps its own arrows. */
/** How far a popover keeps from the window's edges. */
const EDGE_PX = 12
const STEPS = new Map([["ArrowDown", 1], ["ArrowRight", 1], ["ArrowUp", -1], ["ArrowLeft", -1]])
const TABBABLE = "input:not([disabled]):not([type=hidden]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"
const STEPPED = "button:not([disabled]), [role=option], [role=menuitem], a[href]"
const FIELDS = "input:not([disabled]):not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea:not([disabled]), select:not([disabled])"

function stepFocus(event: React.KeyboardEvent<HTMLElement>) {
  const step = STEPS.get(event.key)
  const target = event.target
  if (step === undefined || event.defaultPrevented || event.metaKey || event.altKey || event.ctrlKey) return
  if (!(target instanceof HTMLElement) || target.closest("input, textarea, select, [contenteditable=true], [role=listbox], [role=menu], [role=radiogroup], [role=tablist], [data-own-arrows]")) return
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(STEPPED)].filter((node) => node.offsetParent !== null || node === target)
  if (!all.length) return
  event.preventDefault()
  const at = all.indexOf(target)
  const next = at === -1 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length
  all[next]?.focus()
}

/**
 * A short choice or form opened at the control that asked for it: no dim, the rest of the desk still there, closed by
 * Escape or a press outside. The one primitive for what used to be a centered dialog (`docs/design-rules.md`,
 * "Popovers, not dialogs"); `scripts/check-centered-modals.mjs` keeps new ones from coming back.
 *
 * - `anchor` is the control: a ref's element, or `pressedAnchor()` for one asked for from state. A control gone by the
 *   time it draws (a menu's row, the menu closed) leaves its last place; none at all opens near the top, centered.
 * - Once drawn it holds its place: a side that fit stays, whatever its content does after (a list that loads, a line
 *   that answers), so a press aimed at a row lands on that row (#2097). It still follows its anchor when that moves.
 * - Focus goes in (its first field, else its first button but a corner's ✕, or what `onOpenAutoFocus` picks) and back to the anchor when it closes. Arrows
 *   step between its buttons; Return presses the focused one.
 * - At a phone's width it is a sheet along the bottom, its full width, with nothing dimmed behind it.
 */
export function AnchoredPopover({
  open,
  onOpenChange,
  anchor,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
  onKeyDown,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onFocusOutside,
  style,
  ...props
}: Omit<React.ComponentProps<typeof PopoverPrimitive.Content>, "side" | "align" | "avoidCollisions" | "alignOffset"> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchor: Anchor
  side?: Side
  align?: Align
}) {
  const phone = usePhoneWidth()
  const titleId = React.useId()
  const content = React.useRef<HTMLDivElement>(null)
  const opener = React.useRef<Element | null>(null)
  // What had focus inside it last: given back when a closing menu takes focus as this opens.
  const within = React.useRef<HTMLElement | null>(null)
  const openedAt = React.useRef(0)
  const [kept, setHeld] = React.useState<Held | null>(null)
  // A new anchor while open (a second confirmation asked for) is placed afresh.
  const held = kept?.anchor === anchor ? kept : null

  // The anchor's place, kept while it's in the page, so one that leaves (a menu's row) still says where it was.
  const current = React.useRef<Element | PressedPlace | null | undefined>(null)
  const last = React.useRef<DOMRect | null>(null)
  const virtual = React.useRef({
    getBoundingClientRect(): DOMRect {
      const element = current.current
      if (element && (!(element instanceof Element) || element.isConnected)) last.current = element.getBoundingClientRect()
      return last.current ?? new DOMRect(innerWidth / 2, Math.round(innerHeight * 0.14), 0, 0)
    },
  })
  React.useLayoutEffect(() => {
    const element = anchor && "current" in anchor ? anchor.current : anchor
    current.current = element
    last.current = element && (!(element instanceof Element) || element.isConnected) ? element.getBoundingClientRect() : null
  }, [anchor])
  React.useEffect(() => {
    openedAt.current = open ? Date.now() : 0
  }, [open])
  if (!open && kept) setHeld(null)

  // Once placed, the place is kept: the side it took and its start edge, so a size change never flips or shifts it.
  React.useLayoutEffect(() => {
    if (!open || held || phone) return
    let frame = 0
    const settle = () => {
      const node = content.current
      const wrapper = node?.parentElement
      if (!node || !wrapper || wrapper.style.transform.includes("-200%")) {
        frame = requestAnimationFrame(settle)
        return
      }
      const placed = SIDES.find((each) => each === node.dataset["side"]) ?? side
      const box = wrapper.getBoundingClientRect()
      const at = virtual.current.getBoundingClientRect()
      // The room it has to grow into from where it stands, to the window's edge less the margin: read once, since the
      // library's own measure, kept live, set off a resize loop with the content it limits.
      const room = placed === "top" ? box.bottom - EDGE_PX : innerHeight - box.top - EDGE_PX
      setHeld({ side: placed, alignOffset: placed === "top" || placed === "bottom" ? box.left - at.left : box.top - at.top, room, anchor })
    }
    frame = requestAnimationFrame(settle)
    return () => cancelAnimationFrame(frame)
  }, [open, held, phone, side, anchor])

  const placement = phone || !held
    ? { side, align: anchor ? align : ("center" as const), avoidCollisions: true }
    : { side: held.side, align: "start" as const, alignOffset: held.alignOffset, avoidCollisions: false }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Anchor virtualRef={virtual} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={content}
          data-slot="anchored-popover"
          data-anchored-form={phone ? "sheet" : "popover"}
          aria-describedby={undefined}
          aria-labelledby={props["aria-label"] ? undefined : titleId}
          sideOffset={sideOffset}
          collisionPadding={EDGE_PX}
          {...placement}
          className={cn(
            "overlay-panel z-50 flex max-h-[calc(100dvh-24px)] w-[min(var(--container-dialog),calc(100vw-24px))] origin-(--radix-popover-content-transform-origin) flex-col overflow-hidden text-ui text-popover-foreground outline-hidden",
            "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-[0.97] data-open:duration-150 data-open:ease-(--ease-out) data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-[0.98] data-closed:duration-100 data-closed:ease-(--ease-swift)",
            "data-[anchored-form=sheet]:max-h-[85dvh] data-[anchored-form=sheet]:w-full data-[anchored-form=sheet]:zoom-in-100 data-[anchored-form=sheet]:slide-in-from-bottom-4 data-[anchored-form=sheet]:pb-[var(--safe-bottom,env(safe-area-inset-bottom))]",
            className
          )}
          style={{ ...(held && { maxHeight: Math.max(120, held.room) }), ...style }}
          onKeyDown={(event) => {
            onKeyDown?.(event)
            stepFocus(event)
          }}
          onOpenAutoFocus={(event) => {
            opener.current = document.activeElement
            onOpenAutoFocus?.(event)
            if (event.defaultPrevented) return
            // Its first field, or its first button but a corner's ✕, whose tooltip would stand over the title.
            const node = content.current
            const first = node?.querySelector<HTMLElement>(FIELDS) ?? [...(node?.querySelectorAll<HTMLElement>(TABBABLE) ?? [])].find((each) => each.getAttribute("aria-label") !== "Close")
            if (!first) return
            event.preventDefault()
            first.focus({ preventScroll: true })
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event)
            if (event.defaultPrevented) return
            event.preventDefault()
            const back = [current.current, opener.current].find((node): node is HTMLElement => node instanceof HTMLElement && node.isConnected)
            back?.focus({ preventScroll: true })
          }}
          onFocusOutside={(event) => {
            onFocusOutside?.(event)
            // Only a press outside or Escape closes it. A menu that closed as this opened hands focus back to its own
            // button a moment later; that takes it back.
            event.preventDefault()
            if (Date.now() - openedAt.current < 600) requestAnimationFrame(() => {
              const node = content.current
              if (!node || node.contains(document.activeElement)) return
              const back = within.current?.isConnected && node.contains(within.current) ? within.current : node.querySelector<HTMLElement>(TABBABLE)
              ;(back ?? node).focus({ preventScroll: true })
            })
          }}
          onFocus={(event) => {
            if (event.target instanceof HTMLElement) within.current = event.target
          }}
          {...props}
        >
          <TitleId.Provider value={titleId}>{children}</TitleId.Provider>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

/** A popover's title: the words it opens with, and its name for assistive tech. */
export function AnchoredTitle({ className, ...props }: React.ComponentProps<"h2">) {
  return <h2 id={React.useContext(TitleId)} data-slot="anchored-title" className={cn("text-title leading-6 font-medium", className)} {...props} />
}
