import { createContext, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactElement, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ContextMenu as ContextMenuPrimitive, DropdownMenu, Slot } from "radix-ui"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * One menu surface for the desk: a floating panel, rows that highlight
 * with a tint of the text colour, submenus that open on hover and keep
 * their row lit while open. Entrances rise 4px over 140ms; exits are
 * faster and do not travel. The same rows serve a right-click menu
 * (`ContextMenu`), so one list of items can open from a button and from
 * the thing itself.
 */
export function Menu(props: ComponentProps<typeof DropdownMenu.Root>) {
  return <DropdownMenu.Root {...props} />
}

/** Which Radix menu the rows below belong to; their primitives must match it. */
const Flavor = createContext<"dropdown" | "context">("dropdown")

export function ContextMenu(props: ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root {...props} />
}

export function ContextMenuTrigger(props: ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return <ContextMenuPrimitive.Trigger {...props} />
}

export function ContextMenuContent({
  className,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <Flavor.Provider value="context">
        <ContextMenuPrimitive.Content
          collisionPadding={8}
          className={cn(panel, fits.context, "origin-(--radix-context-menu-content-transform-origin)", className)}
          {...props}
        />
      </Flavor.Provider>
    </ContextMenuPrimitive.Portal>
  )
}

export function MenuTrigger(props: ComponentProps<typeof DropdownMenu.Trigger>) {
  return <DropdownMenu.Trigger {...props} />
}

export function MenuSub(props: ComponentProps<typeof DropdownMenu.Sub>) {
  const Sub = useContext(Flavor) === "context" ? ContextMenuPrimitive.Sub : DropdownMenu.Sub
  return <Sub {...props} />
}

export function MenuRadioGroup(props: ComponentProps<typeof DropdownMenu.RadioGroup>) {
  return <DropdownMenu.RadioGroup {...props} />
}

/**
 * A panel is a column that never leaves the window: Radix places it on the side with room (flipping and shifting
 * inside `collisionPadding`) and says how much room that side has, which bounds its height and width (`fits` below).
 * What's taller scrolls inside it. Rows keep their height (a truncated label would otherwise shrink to nothing), and
 * a model list (`ModelList`) is the one part that gives way, down to its own minimum, before the panel scrolls.
 */
const panel =
  "overlay-panel z-50 flex min-w-48 flex-col overflow-y-auto overscroll-contain p-1 text-ui text-popover-foreground outline-none " +
  "*:shrink-0 [&>[data-model-list]]:shrink " +
  "data-open:animate-in data-open:fade-in-0 data-open:zoom-in-98 data-open:duration-140 " +
  "data-[side=top]:data-open:slide-in-from-bottom-1 data-[side=bottom]:data-open:slide-in-from-top-1 " +
  "data-[side=right]:data-open:slide-in-from-left-1 data-[side=left]:data-open:slide-in-from-right-1 " +
  "data-closed:animate-out data-closed:fade-out-0 data-closed:duration-100"

const fits = {
  dropdown: "max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width)",
  context: "max-h-(--radix-context-menu-content-available-height) max-w-(--radix-context-menu-content-available-width)",
}

const row =
  "relative flex min-h-8 cursor-default select-none items-center gap-2 px-2 outline-none " +
  "transition-colors duration-100 data-[highlighted]:bg-fill-hover " +
  "data-[disabled]:pointer-events-none data-[disabled]:opacity-45"

export function MenuContent({
  className,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof DropdownMenu.Content>) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn(panel, fits.dropdown, "origin-(--radix-dropdown-menu-content-transform-origin)", className)}
        {...props}
      />
    </DropdownMenu.Portal>
  )
}

export function MenuSubContent({
  className,
  ...props
}: ComponentProps<typeof DropdownMenu.SubContent>) {
  // A submenu of a right-click menu is the context menu's own: Radix keeps the two kinds apart.
  const flavor = useContext(Flavor)
  if (flavor === "context")
    return (
      <ContextMenuPrimitive.Portal>
        <Flavor.Provider value="context">
          <ContextMenuPrimitive.SubContent sideOffset={6} alignOffset={-4} collisionPadding={8} className={cn(panel, fits.context, className)} {...props} />
        </Flavor.Provider>
      </ContextMenuPrimitive.Portal>
    )
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.SubContent
        sideOffset={6}
        alignOffset={-4}
        collisionPadding={8}
        className={cn(panel, fits.dropdown, className)}
        {...props}
      />
    </DropdownMenu.Portal>
  )
}

export function MenuItem({
  className,
  ...props
}: ComponentProps<typeof DropdownMenu.Item>) {
  const Item = useContext(Flavor) === "context" ? ContextMenuPrimitive.Item : DropdownMenu.Item
  return <Item className={cn(row, className)} {...props} />
}

export function MenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.SubTrigger>) {
  const SubTrigger = useContext(Flavor) === "context" ? ContextMenuPrimitive.SubTrigger : DropdownMenu.SubTrigger
  return (
    <SubTrigger
      className={cn(row, "data-[state=open]:bg-fill-hover", className)}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto size-3.5 shrink-0 text-faint" />
    </SubTrigger>
  )
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem className={cn(row, className)} {...props}>
      {children}
      <DropdownMenu.ItemIndicator className="ml-auto">
        <CheckIcon className="size-3.5" />
      </DropdownMenu.ItemIndicator>
    </DropdownMenu.RadioItem>
  )
}

export function MenuSeparator({ className }: { className?: string }) {
  const Separator = useContext(Flavor) === "context" ? ContextMenuPrimitive.Separator : DropdownMenu.Separator
  return <Separator className={cn("h-2", className)} />
}

export function MenuLabel({ children }: { children: ReactNode }) {
  const Label = useContext(Flavor) === "context" ? ContextMenuPrimitive.Label : DropdownMenu.Label
  return (
    <Label className="truncate px-2 pt-1.5 pb-1 text-label font-medium text-faint">
      {children}
    </Label>
  )
}

/** A right-click at `point`, for a menu's own trigger to open there. */
function handTo(trigger: HTMLElement | null, point: { x: number; y: number }) {
  trigger?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y }))
}

/** How long a finger holds still on something before its right-click menu opens, as Radix's own trigger waits. */
const LONG_PRESS_MS = 700

/**
 * A right-click menu that mounts none of Radix's menu until it's first asked for. A rail lists dozens of rows, and each
 * row's closed menu, dropdown and dialog were about 90 components drawn at start and again with the row. `children` is
 * what's right-clicked, and stays as it is: never wrapped in a Radix trigger, so asking for the menu re-mounts nothing.
 * The first `contextmenu` on it (a right-click, the keyboard's menu key, or a finger held still) mounts the menu with
 * a trigger of its own, out of sight, and hands it the same event at the same point; the menu stays mounted after.
 * `content` is a `ContextMenuContent`, whose rows render only while it's open.
 */
export function ContextMenuOnDemand({ children, content, modal = false, onOpenChange }: { children: ReactElement; content: ReactNode; modal?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [asked, setAsked] = useState(false)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  /**
   * The first ask's point, handed to the menu's own trigger in the commit that mounts it, and only once: a layout effect
   * runs again when a part of the page a Suspense boundary hid is shown again, and handing it again opened the menu by
   * itself.
   */
  const waiting = useRef<{ x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    const point = waiting.current
    waiting.current = null
    if (asked && point) handTo(anchor.current, point)
  }, [asked])
  const ask = (point: { x: number; y: number }) => {
    if (anchor.current) return handTo(anchor.current, point)
    waiting.current = point
    setAsked(true)
  }
  const letGo = () => clearTimeout(press.current)
  return (
    <>
      <Slot.Root
        data-state={asked ? (open ? "open" : "closed") : undefined}
        onContextMenu={(event: ReactMouseEvent) => {
          if (event.defaultPrevented) return
          event.preventDefault()
          letGo()
          ask({ x: event.clientX, y: event.clientY })
        }}
        onPointerDown={(event: ReactPointerEvent) => {
          letGo()
          if (event.pointerType === "mouse") return
          const point = { x: event.clientX, y: event.clientY }
          press.current = setTimeout(() => ask(point), LONG_PRESS_MS)
        }}
        onPointerMove={(event: ReactPointerEvent) => {
          if (event.pointerType !== "mouse") letGo()
        }}
        onPointerUp={letGo}
        onPointerCancel={letGo}
      >
        {children}
      </Slot.Root>
      {asked
        ? createPortal(
            <ContextMenu
              modal={modal}
              open={open}
              onOpenChange={(next) => {
                setOpen(next)
                onOpenChange?.(next)
              }}
            >
              <ContextMenuTrigger ref={anchor} hidden />
              {content}
            </ContextMenu>,
            document.body
          )
        : null}
    </>
  )
}

/**
 * A button's menu that mounts none of Radix's menu until it's first opened: until then `trigger` is the button alone,
 * and a press, Enter, Space or ↓ on it mounts the menu already open, with the button as its trigger from then on.
 * `content` is a `MenuContent`.
 */
export function MenuOnDemand({ trigger, content, modal = false, onOpenChange }: { trigger: ReactElement; content: ReactNode; modal?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  const change = (next: boolean) => {
    setOpen(next)
    onOpenChange?.(next)
  }
  const first = () => {
    setMounted(true)
    change(true)
  }
  if (mounted)
    return (
      <Menu modal={modal} open={open} onOpenChange={change}>
        <MenuTrigger asChild>{trigger}</MenuTrigger>
        {content}
      </Menu>
    )
  return (
    <Slot.Root
      aria-haspopup="menu"
      aria-expanded={false}
      // As Radix's trigger: a left press opens it, and keeps focus where it was.
      onPointerDown={(event: ReactPointerEvent) => {
        if (event.button !== 0 || event.ctrlKey) return
        event.preventDefault()
        first()
      }}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Enter" && event.key !== " " && event.key !== "ArrowDown") return
        event.preventDefault()
        first()
      }}
    >
      {trigger}
    </Slot.Root>
  )
}
