import { acknowledge } from "./composer-motion"
import { useRef, useState, type PointerEvent } from "react"
import type { SettingValue } from "@mako/sessions/settings"
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu"
import { ChevronDownIcon, ZapIcon } from "lucide-react"
import { chooseComposerOption, settingsTargetKey } from "@/state/composer-settings"
import { cn } from "@/lib/utils"
import { inlineOptions } from "@/lib/inline-options"
import type { ComposerSettingsView } from "./use-composer-settings"
import "./inline-controls.css"

export function InlineControls({ view }: { view: ComposerSettingsView }) {
  const { effort, fast, effortMenu, speedMenu } = inlineOptions(view.options, view.resolved.options, view.model)
  return (
    <>
      {effort && <Effort key={JSON.stringify([settingsTargetKey(view.target), view.accountName, view.model?.id, effort.id, effort.values.map((entry) => entry.value)])} {...effort}
        choose={(value) => chooseComposerOption(view.target, effort.id, value)} />}
      {effortMenu && <OptionMenu {...effortMenu} view={view} label="Effort" />}
      {speedMenu && <OptionMenu {...speedMenu} view={view} label="Speed" />}
      {fast && (
        <button type="button" role="switch" aria-checked={fast.on} data-fast
          className={cn("pressable flex h-8 items-center gap-1.5 px-2 text-ui hover:bg-fill-hover", fast.on && "bg-fill-selected")}
          onClick={(event) => {
            const button = event.currentTarget
            chooseComposerOption(view.target, fast.id, fast.next)
            acknowledge(button.querySelector("[data-knob]"), [
              { transform: `translateX(${fast.on ? 12 : 0}px)` },
              { transform: `translateX(${fast.on ? -1 : 13}px)`, offset: 0.7 },
              { transform: `translateX(${fast.on ? 0 : 12}px)` },
            ])
            if (!fast.on) acknowledge(button.querySelector("svg"), [
              { transform: "scale(.7) rotate(-12deg)" }, { transform: "scale(1.22)" }, { transform: "none" },
            ], 280)
          }}>
          <ZapIcon className={cn("size-3.5", fast.on && "fill-current")} />Fast
          <span aria-hidden className={cn("flex h-4 w-7 items-center rounded-full p-0.5", fast.on ? "bg-foreground" : "bg-foreground/15")}>
            <span data-knob className="size-3 rounded-full bg-background" style={{ transform: `translateX(${fast.on ? 12 : 0}px)` }} />
          </span>
        </button>
      )}
    </>
  )
}

type Steps = NonNullable<ReturnType<typeof inlineOptions>["effort"]>

function OptionMenu({ id, level, values, label, view }: Steps & { label: string; view: ComposerSettingsView }) {
  const current = values[level]
  return (
    <Menu modal={false}>
      <MenuTrigger asChild>
        <button type="button" aria-label={label + ": " + (current?.label ?? "Not reported")}
          className="pressable flex h-8 items-center gap-1 px-2 text-ui hover:bg-fill-hover data-[state=open]:bg-fill-selected">
          {current?.label ?? label}<ChevronDownIcon className="size-3 text-faint" />
        </button>
      </MenuTrigger>
      <MenuContent side="top" align="start">
        <MenuRadioGroup value={String(level)} onValueChange={(next) => chooseComposerOption(view.target, id, values[Number(next)].value)}>
          {values.map((entry, index) => <MenuRadioItem key={String(entry.value)} value={String(index)}>{entry.label}</MenuRadioItem>)}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  )
}

type EffortProps = Steps & { choose(value: SettingValue): void }

function Effort({ level, values, choose }: EffortProps) {
  const [preview, setPreview] = useState<number>()
  const drag = useRef<{ pointer: number; left: number; width: number; step: number } | null>(null)
  const track = useRef<HTMLSpanElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const label = useRef<HTMLSpanElement>(null)
  const index = preview ?? level
  const max = values.length - 1
  const position = (step: number) => `${100 * step / max}%`
  function stopFeedback() {
    for (const node of [track.current, label.current]) {
      for (const animation of node?.getAnimations({ subtree: true }) ?? []) animation.cancel()
    }
  }
  function commit(step: number) {
    if (step === level) return
    choose(values[step].value)
    stopFeedback()
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const rising = step > level
    const peak = rising && step === max
    if (rising) {
      const ticks = track.current?.querySelectorAll("[data-tick]")
      ticks?.forEach((tick, i) => {
        if (i >= step) return
        const progress = (i + 1) / step
        tick.animate([
          { transform: "none" },
          { transform: `scaleY(${1 + progress * (peak ? 2 : 1.2)})`, backgroundColor: "var(--sea)", offset: .32 },
          { transform: "none" },
        ], { duration: peak ? 390 : 280, delay: i / step * 125, easing: "ease-out" })
      })
    }
    acknowledge(thumb.current, [{ transform: "scaleY(.75)" }, { transform: peak ? "scaleY(1.32)" : "scaleY(1.12)" }, { transform: "none" }])
    acknowledge(label.current, [{ transform: `translateY(${rising ? 4 : -4}px)`, opacity: .55 }, { transform: peak ? "translateY(-3px)" : "none" }, { transform: "none", opacity: 1 }], peak ? 350 : 210)
  }

  // Keep pointer motion local. Layout is read once, and React only sees stops.
  function move(event: PointerEvent<HTMLInputElement>) {
    const held = drag.current
    if (!held || held.pointer !== event.pointerId) return
    const fraction = Math.max(0, Math.min(1, (event.clientX - held.left) / held.width))
    track.current?.style.setProperty("--effort-position", fraction * 100 + "%")
    const step = Math.round(fraction * max)
    if (held.step !== step) {
      held.step = step
      setPreview(step)
    }
  }
  function cancel(event: PointerEvent<HTMLInputElement>) {
    if (drag.current?.pointer !== event.pointerId) return
    drag.current = null
    track.current?.style.removeProperty("--effort-position")
    setPreview(undefined)
  }
  return (
    <label data-effort className="relative flex h-8 items-center gap-3 px-2 text-ui">
      <span ref={track} className="relative mx-1.5 h-0.5 w-[5.5rem] bg-foreground/25">
        <span className="absolute inset-y-0 left-0 bg-foreground" style={{ width: `var(--effort-position, ${position(index)})` }} />
        {values.map((entry, step) => (
          <span data-tick key={String(entry.value)} style={{ left: position(step) }}
            className={cn("absolute -top-0.5 -ml-px h-1.5 w-0.5", step <= index ? "bg-foreground" : "bg-muted-foreground")} />
        ))}
        <span ref={thumb} data-thumb className="absolute -top-1.5 -ml-1.5 h-3.5 w-3 border-x-2 border-raised bg-foreground" style={{ left: `var(--effort-position, ${position(index)})` }} />
        <input type="range" min={0} max={max} step={1} value={index} aria-label="Reasoning effort" aria-valuetext={values[index].label}
          className="absolute -inset-x-2 -top-[15px] h-8 w-[calc(100%+1rem)] cursor-ew-resize touch-none opacity-0"
          onPointerDown={(event) => {
            if (event.button !== 0 || drag.current || !track.current) return
            event.preventDefault()
            event.currentTarget.focus({ preventScroll: true })
            event.currentTarget.setPointerCapture(event.pointerId)
            stopFeedback()
            const { left, width } = track.current.getBoundingClientRect()
            drag.current = { pointer: event.pointerId, left, width, step: level }
            move(event)
          }}
          onPointerMove={move}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onPointerUp={(event) => {
            const held = drag.current
            if (!held || held.pointer !== event.pointerId) return
            move(event)
            cancel(event)
            commit(held.step)
          }}
          onChange={(event) => {
            if (!drag.current) commit(event.currentTarget.valueAsNumber)
          }} />
      </span>
      <span ref={label} data-effort-label className="w-[4.5rem] truncate" title={values[index].description ?? values[index].label}>{values[index].label}</span>
    </label>
  )
}
