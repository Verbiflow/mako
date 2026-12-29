import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { ScreenInputEvent } from "@mako/host/contracts/screen-view"
import { ControlVideoPlayer } from "@/lib/control-video-player"
import { Action } from "@/components/ui/kit"
import { closeScreenView, screenInputSender, useScreenView, watchDeviceScreen, type OpenScreenView } from "@/state/screen-view"

/**
 * Another device's screen over the whole window, live, taking this Mac's pointer, wheel and keys while it has the
 * focus (`docs/screen-view.md`). Each picture is drawn as it's decoded, never held to a pace: the view is for driving.
 */
export function ScreenViewLayer() {
  const open = useScreenView((state) => state.open)
  if (!open) return null
  return <ScreenView key={`${open.device}:${JSON.stringify(open.source)}`} view={open} />
}

/** A browser's `MouseEvent.button` is the screen's button number already (0 left, 1 middle, 2 right, 3 back, 4 forward). */
const BUTTONS = 5
/** Pixels a wheel line is worth, and the device's units (120 a notch) per pixel of a desk's wheel. */
const LINE_PIXELS = 40
const WHEEL_PER_PIXEL = 1.2

function ScreenView({ view }: { view: OpenScreenView }) {
  const layer = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [painted, setPainted] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [inputProblem, setInputProblem] = useState<string | null>(null)
  const [controlling, setControlling] = useState(false)
  const [locked, setLocked] = useState(false)

  useLayoutEffect(() => {
    const element = canvas.current
    const context = element?.getContext("2d", { desynchronized: true })
    if (!element || !context) return
    layer.current?.focus()
    let closed = false
    let box: { width: number; height: number } | undefined
    let visible = false
    const player = new ControlVideoPlayer((picture, width, height) => {
      if (closed) return
      if (element.width !== width) element.width = width
      if (element.height !== height) element.height = height
      const ratio = `${width} / ${height}`
      if (element.style.aspectRatio !== ratio) element.style.aspectRatio = ratio
      context.drawImage(picture, 0, 0, width, height)
      if (!visible) {
        visible = true
        setPainted(true)
      }
    }, () => watch.restart())
    // The device scales to the canvas's device pixels at most: a smaller window costs fewer bits.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const device = entry.devicePixelContentBoxSize?.[0]
      const ratio = globalThis.devicePixelRatio || 1
      const width = Math.round(device ? device.inlineSize : entry.contentRect.width * ratio)
      const height = Math.round(device ? device.blockSize : entry.contentRect.height * ratio)
      box = width && height ? { width, height } : undefined
    })
    const frame = element.parentElement
    if (frame) observer.observe(frame)
    const watch = watchDeviceScreen(view, {
      box: () => box,
      reset: () => player.restart(),
      packet: (bytes) => player.push(bytes),
      failed(reason) {
        setProblem(reason)
        if (reason) {
          visible = false
          setControlling(false)
          setPainted(false)
        }
      },
    })
    return () => {
      closed = true
      watch.stop()
      observer.disconnect()
      player.close()
    }
  }, [view])

  useEffect(() => {
    if (!controlling) return
    const root = layer.current
    const element = canvas.current
    if (!root || !element) return
    let active = true
    const input = screenInputSender(view, (reason) => {
      if (!active || !reason) return
      setInputProblem(reason)
      setControlling(false)
    })
    const keys = new Set<string>()
    const buttons = new Set<number>()
    const send = (event: ScreenInputEvent) => input.send(event)
    const isLocked = () => document.pointerLockElement === element
    const place = (event: MouseEvent) => {
      const rect = element.getBoundingClientRect()
      if (!rect.width || !rect.height) return undefined
      const x = (event.clientX - rect.left) / rect.width
      const y = (event.clientY - rect.top) / rect.height
      return { t: "move" as const, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
    }
    const letGo = () => {
      for (const code of keys) send({ t: "key", code, down: false })
      for (const b of buttons) send({ t: "up", b })
      keys.clear()
      buttons.clear()
    }
    const move = (event: PointerEvent) => {
      if (isLocked()) {
        if (event.movementX || event.movementY) send({ t: "nudge", dx: Math.round(event.movementX), dy: Math.round(event.movementY) })
        return
      }
      const at = place(event)
      if (at) send(at)
    }
    const down = (event: PointerEvent) => {
      if (event.button < 0 || event.button >= BUTTONS) return
      event.preventDefault()
      root.focus()
      element.setPointerCapture(event.pointerId)
      if (!isLocked()) {
        const at = place(event)
        if (at) send(at)
      }
      buttons.add(event.button)
      send({ t: "down", b: event.button })
    }
    const up = (event: PointerEvent) => {
      if (!buttons.delete(event.button)) return
      event.preventDefault()
      send({ t: "up", b: event.button })
    }
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PIXELS : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? LINE_PIXELS * 10 : 1
      const dx = Math.round(event.deltaX * scale * WHEEL_PER_PIXEL)
      const dy = Math.round(event.deltaY * scale * WHEEL_PER_PIXEL)
      if (dx || dy) send({ t: "wheel", dx, dy })
    }
    const key = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const pressed = event.type === "keydown"
      if (event.code) {
        if (pressed) keys.add(event.code)
        else if (!keys.delete(event.code)) return
        send({ t: "key", code: event.code, down: pressed })
      } else if (pressed && event.key.length === 1) {
        // A key with no position (an input method's, a virtual keyboard's) goes as the text it typed.
        send({ t: "text", text: event.key })
      }
    }
    const menu = (event: MouseEvent) => event.preventDefault()
    const lockChanged = () => setLocked(isLocked())
    element.addEventListener("pointermove", move)
    element.addEventListener("pointerdown", down)
    element.addEventListener("pointerup", up)
    element.addEventListener("wheel", wheel, { passive: false })
    element.addEventListener("contextmenu", menu)
    root.addEventListener("keydown", key)
    root.addEventListener("keyup", key)
    root.addEventListener("blur", letGo)
    window.addEventListener("blur", letGo)
    document.addEventListener("pointerlockchange", lockChanged)
    root.focus()
    return () => {
      active = false
      letGo()
      input.close()
      element.removeEventListener("pointermove", move)
      element.removeEventListener("pointerdown", down)
      element.removeEventListener("pointerup", up)
      element.removeEventListener("wheel", wheel)
      element.removeEventListener("contextmenu", menu)
      root.removeEventListener("keydown", key)
      root.removeEventListener("keyup", key)
      root.removeEventListener("blur", letGo)
      window.removeEventListener("blur", letGo)
      document.removeEventListener("pointerlockchange", lockChanged)
      if (isLocked()) document.exitPointerLock()
    }
  }, [view, controlling])

  const shown = problem ?? (painted ? null : `Connecting to ${view.name}…`)
  return (
    <div data-screen-view={view.device} className="fixed inset-0 z-[60] flex flex-col bg-background">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-hairline px-3 text-ui">
        <span className="min-w-0 flex-1 truncate font-medium">{view.name}</span>
        {inputProblem ? <span role="status" className="truncate text-label text-caution" title={inputProblem}>{inputProblem}</span> : null}
        {!controlling ? <span className="text-label text-muted-foreground">View only</span> : null}
        <Action
          size="xs"
          data-screen-view-control
          disabled={!painted || !!problem}
          onClick={() => {
            setInputProblem(null)
            setLocked(false)
            setControlling(!controlling)
          }}
          title={controlling ? "Keep watching without sending input" : "Send your pointer, wheel and keys to this device"}
        >
          {controlling ? "Stop control" : "Take control"}
        </Action>
        {controlling ? (
          <Action size="xs" data-screen-view-lock={locked ? "on" : "off"} disabled={!painted} onClick={() => locked ? document.exitPointerLock() : void canvas.current?.requestPointerLock()} title="Hold the pointer in the view and send its moves, as a game reads a mouse. Escape lets it go.">
            {locked ? "Release pointer" : "Lock pointer"}
          </Action>
        ) : null}
        <Action size="xs" tone="tonal" data-screen-view-close onClick={closeScreenView}>
          Close
        </Action>
      </div>
      {/* The focus is here while the view is driven: its keys go to the device, none to the desk. */}
      <div ref={layer} tabIndex={0} aria-label={`${view.name}'s screen`} className="relative flex min-h-0 flex-1 items-center justify-center bg-black outline-none">
        <canvas ref={canvas} className="max-h-full max-w-full cursor-default" style={{ touchAction: "none" }} />
        {shown ? (
          <span role="status" className="absolute inset-0 flex items-center justify-center px-6 text-center text-label text-pretty text-faint">
            {shown}
          </span>
        ) : null}
      </div>
    </div>
  )
}
