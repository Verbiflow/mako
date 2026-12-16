import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react"
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, LockKeyholeIcon, ScanIcon, SendIcon, SnowflakeIcon, Trash2Icon, XIcon } from "lucide-react"
import type { FreezeStatus, FrozenBox, FrozenFrame } from "@mako/host/contracts/element-picks"
import { PictureEditor } from "./image-markup"
import { Action, IconAction } from "@/components/ui/kit"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"
import { cutPin, PIN_LIMIT, pinDetails, pinInputs, targetAt, type FrozenPin, type PinTarget } from "@/lib/frozen-pins"
import { elementPicks, type FrozenReview } from "@/state/element-picks"

function Crop({ image, label }: { image: Blob; label: string }) {
  const ref = useRef<HTMLImageElement>(null)
  useEffect(() => {
    const url = URL.createObjectURL(image)
    if (ref.current) ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image])
  return <img alt={label} ref={ref} className="size-full object-contain" draggable={false} />
}

function position(box: FrozenBox, frame: FrozenFrame) {
  return {
    left: `${100 * box.x / frame.width}%`, top: `${100 * box.y / frame.height}%`,
    width: `${100 * box.width / frame.width}%`, height: `${100 * box.height / frame.height}%`,
  }
}

function point(event: PointerEvent<HTMLButtonElement>, frame: FrozenFrame) {
  const rect = event.currentTarget.getBoundingClientRect()
  return {
    x: Math.max(0, Math.min(frame.width, Math.round((event.clientX - rect.left) * frame.width / rect.width))),
    y: Math.max(0, Math.min(frame.height, Math.round((event.clientY - rect.top) * frame.height / rect.height))),
  }
}

function Frame({ frame, pins, active, disabled, select, add }: {
  frame: FrozenFrame
  pins: FrozenPin[]
  active?: string
  disabled: boolean
  select: (id: string) => void
  add: (target: PinTarget | undefined, image: HTMLImageElement) => void
}) {
  const image = useRef<HTMLImageElement>(null)
  const down = useRef<{ x: number; y: number } | null>(null)
  const [hover, setHover] = useState<PinTarget>()
  const [ready, setReady] = useState(false)
  const source = useMemo(() => `data:image/png;base64,${frame.png}`, [frame])
  const hit = (event: PointerEvent<HTMLButtonElement>) => {
    const { x, y } = point(event, frame)
    const start = down.current
    if (start && Math.hypot(start.x - x, start.y - y) > 5)
      return { tag: "region", x: Math.min(start.x, x), y: Math.min(start.y, y), width: Math.abs(start.x - x), height: Math.abs(start.y - y) }
    return targetAt(frame.targets, x, y)
  }
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 bg-shell p-4">
      <div className="flex min-h-0 flex-1 items-center justify-center" style={{ containerType: "size" }}>
        <div className="relative ring-1 ring-border" style={{ aspectRatio: frame.width / frame.height, width: `min(100%, ${100 * frame.width / frame.height}cqh)` }}>
          <img ref={image} src={source} alt="Frozen browser view" draggable={false} onLoad={() => setReady(true)} className="absolute inset-0 size-full" />
          <button
            type="button" disabled={disabled || !ready}
            className="absolute inset-0 touch-none cursor-crosshair focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Choose a target. Arrow keys cycle elements. R starts a region. Arrows move it and Shift with arrows resizes it. Enter adds a pin."
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return
              event.currentTarget.setPointerCapture(event.pointerId)
              down.current = point(event, frame)
            }}
            onPointerMove={(event) => { if (event.isPrimary) setHover(hit(event)) }}
            onPointerLeave={() => { if (!down.current) setHover(undefined) }}
            onPointerCancel={() => { down.current = null; setHover(undefined) }}
            onPointerUp={(event) => {
              if (!event.isPrimary || !down.current || !image.current) return
              const target = hit(event)
              down.current = null
              setHover(undefined)
              add(target, image.current)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault()
                if (image.current && !event.repeat) add(hover ?? frame.targets[0], image.current)
                return
              }
              if (event.key.toLowerCase() === "r") {
                setHover({ tag: "region", x: 0, y: 0, width: Math.min(120, frame.width), height: Math.min(60, frame.height) })
                return
              }
              if (!event.key.startsWith("Arrow")) return
              event.preventDefault()
              const direction = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1
              if (hover?.tag === "region") {
                const dx = event.key === "ArrowLeft" || event.key === "ArrowRight" ? 8 * direction : 0
                const dy = dx ? 0 : 8 * direction
                const { x, y, width, height } = hover
                setHover(event.shiftKey ? { ...hover, width: Math.max(8, Math.min(frame.width - x, width + dx)), height: Math.max(8, Math.min(frame.height - y, height + dy)) }
                  : { ...hover, x: Math.max(0, Math.min(frame.width - width, x + dx)), y: Math.max(0, Math.min(frame.height - height, y + dy)) })
              } else {
                const index = hover ? frame.targets.indexOf(hover) : direction > 0 ? -1 : 0
                setHover(frame.targets[(index + direction + frame.targets.length) % frame.targets.length])
              }
            }}
          />
          {frame.masks.map((mask, i) => (
            <span key={i} style={position(mask, frame)} className="pointer-events-none absolute grid place-items-center overflow-hidden bg-foreground text-background">
              <LockKeyholeIcon className="size-3.5" />
            </span>
          ))}
          {!disabled && hover && <span style={position(hover, frame)} className="pointer-events-none absolute bg-fill-selected ring-2 ring-foreground outline outline-background" />}
          {pins.map((pin, i) => (
            <div key={pin.id} style={position(pin.target, frame)} className={cn("pointer-events-none absolute ring-2", pin.id === active ? "ring-foreground outline outline-background" : "ring-foreground/60")}>
              <button type="button" aria-label={`Edit pin ${i + 1}`} onClick={() => select(pin.id)}
                className="pointer-events-auto absolute top-0 left-0 grid size-5 -translate-x-1/3 -translate-y-1/3 place-items-center rounded-full bg-primary text-label font-semibold text-primary-foreground shadow-sm ring-2 ring-background">
                {i + 1}
              </button>
            </div>
          ))}
        </div>
      </div>
      <p className="text-center text-label text-muted-foreground" aria-live="polite">
        {hover ? `${hover.tag} · ${hover.width} × ${hover.height} at ${hover.x}, ${hover.y}` : "Click an element or drag a region. Use arrow keys to choose, R for a region."}
      </p>
    </section>
  )
}

function Editor({ review }: { review: FrozenReview }) {
  const { frame } = review
  const [pins, setPins] = useState<FrozenPin[]>([])
  const [active, setActive] = useState<string>()
  const [preview, setPreview] = useState<FreezeStatus>()
  const [confirmed, setConfirmed] = useState(false)
  const [problem, setProblem] = useState("")
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const note = useRef<HTMLTextAreaElement>(null)
  const activePin = pins.find((pin) => pin.id === active)
  const blocked = busy || preview === "gone" || (preview === "changed" && !confirmed)
  const inputs = useMemo(() => preview ? pinInputs(frame, pins) : [], [frame, pins, preview])
  const detailSummary = (target: PinTarget) => {
    const fields = pinDetails(frame, target)
    const source = fields?.source
    return [fields?.role, fields?.component, fields?.selector,
      source && [source.file, source.line, source.column].filter(Boolean).join(":")].filter(Boolean).join(" · ")
  }
  const select = (id: string) => {
    setActive(id)
    setProblem("")
    requestAnimationFrame(() => note.current?.focus())
  }
  const run = async (action: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setProblem("")
    try { await action() } catch (error) {
      setProblem(error instanceof Error ? error.message : "Choose another area.")
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  const add = (target: PinTarget | undefined, image: HTMLImageElement) => void run(async () => {
    if (!target) throw new Error("Drag a region to pin this area.")
    const pin = await cutPin(frame, image, target, pins)
    setPins((items) => [...items, pin])
    select(pin.id)
  })
  const deliver = (send: boolean) => void run(async () => {
    if (preview) setPreview(await review.deliver(pins, preview, send))
  })
  return (
    <>
      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        {preview ? (
          <section className="min-h-0 flex-1 overflow-y-auto bg-shell p-5" aria-label="What the agent receives">
            <h3 className="mb-4 text-ui font-medium">What the agent receives</h3>
            <ol className="space-y-4">
              {inputs.map(({ label, detail, image }, index) => (
                <li key={pins[index]!.id} className="bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-label text-muted-foreground">
                    <strong className="text-ui text-foreground">{label}</strong>
                    {image.name} · {detail.box.width} × {detail.box.height} at {detail.box.x}, {detail.box.y}
                  </div>
                  <div className="my-3 h-36 overflow-auto bg-shell p-2">
                    <Crop image={image} label={`Crop for pin ${index + 1}`} />
                  </div>
                  <p className="text-ui whitespace-pre-wrap wrap-anywhere">{detail.comment}</p>
                  {pinDetails(frame, pins[index]!.target) && (
                    <label className="mt-2 flex items-start gap-2 text-label">
                      <input type="checkbox" disabled={busy} checked={Boolean(pins[index]!.includeDetails)} onChange={event => {
                        const includeDetails = event.target.checked
                        setConfirmed(false)
                        setPins(items => items.map((pin, i) => i === index ? { ...pin, includeDetails } : pin))
                      }} />
                      <span>Include element details
                        <span className="block font-mono text-muted-foreground wrap-anywhere">
                          {detailSummary(pins[index]!.target)}
                        </span>
                      </span>
                    </label>
                  )}
                </li>
              ))}
            </ol>
          </section>
        ) : <Frame frame={frame} pins={pins} active={active} disabled={busy} select={select} add={add} />}
        <aside className="flex min-h-0 w-72 flex-col border-l border-border max-sm:h-1/2 max-sm:w-full">
          <div className="flex items-center justify-between px-4 pt-4 pb-2 text-ui font-medium">
            {preview ? "Delivery" : "Notes"}<span className="text-label text-muted-foreground tabular-nums">{pins.length} / {PIN_LIMIT}</span>
          </div>
          {preview ? (
            <div className="space-y-3 overflow-auto px-4 text-ui leading-relaxed text-muted-foreground">
              <p>Only the crops, locations, notes and details you select will be attached. The full frame stays out of the message.</p>
              <p>Check each crop for private information.</p>
              {review.hasDraft && <p>Your draft already has content. Add the pins and send from the composer.</p>}
              {preview === "changed" && (
                <>
                  <p role="alert" className="text-caution">The page changed. These pins still show the original frozen view.</p>
                  <label className="flex items-center gap-2 text-foreground">
                    <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                    Use the frozen version
                  </label>
                </>
              )}
              {preview === "gone" && <p role="alert" className="text-caution">The source changed or closed. Cancel and freeze the new view.</p>}
            </div>
          ) : !pins.length ? (
            <div className="m-auto max-w-56 space-y-2 p-3 text-center text-ui text-muted-foreground">
              <ScanIcon className="mx-auto size-6" />
              <p className="font-medium text-foreground">Pin your first note</p>
              <p>Choose an element or draw a box on the frame. Locked areas stay private.</p>
            </div>
          ) : (
            <>
              <ol className="min-h-0 flex-1 space-y-1 overflow-auto px-2">
                {pins.map((pin, i) => (
                  <li key={pin.id} className={cn("flex items-center gap-1 pr-1", pin.id === active ? "bg-fill-selected" : "hover:bg-fill-hover")}>
                    <button type="button" className="flex min-w-0 flex-1 items-center gap-2 p-2 text-left" onClick={() => select(pin.id)}>
                      <span className="size-10 shrink-0 overflow-hidden bg-shell"><Crop image={pin.image} label="" /></span>
                      <span className="min-w-0 text-ui">
                        <span className="block font-medium">Pin {i + 1} · {pin.target.tag}</span>
                        <span className="block truncate text-label text-muted-foreground">{pin.note.trim() || "Add a note"}</span>
                      </span>
                    </button>
                    <IconAction label={`Remove pin ${i + 1}`} disabled={busy} onClick={() => {
                      const kept = pins.filter((item) => item !== pin)
                      setPins(kept)
                      if (pin.id === active) setActive(kept[Math.min(i, kept.length - 1)]?.id)
                      setProblem("")
                    }}><Trash2Icon /></IconAction>
                  </li>
                ))}
              </ol>
              {activePin && (
                <label className="block p-3 text-label font-medium">Note for pin {pins.indexOf(activePin) + 1}
                  <textarea ref={note} maxLength={2000} rows={4} value={activePin.note} disabled={busy}
                    className="mt-2 block w-full resize-none bg-shell p-2 text-ui font-normal outline-hidden focus:ring-1 focus:ring-primary"
                    placeholder="What should change?"
                    onChange={(event) => {
                      const value = event.target.value
                      setPins((items) => items.map((pin) => pin.id === active ? { ...pin, note: value } : pin))
                    }} />
                </label>
              )}
            </>
          )}
        </aside>
      </div>
      {problem && <p role="alert" className="border-t border-border px-4 py-2 text-ui text-caution">{problem}</p>}
      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border p-3">
        <Action size="md" onClick={() => elementPicks.cancel()}>Cancel</Action>
        {preview ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Action disabled={busy} onClick={() => { setConfirmed(false); setPreview(undefined) }}><ArrowLeftIcon />Edit pins</Action>
            <Action tone={review.hasDraft ? "solid" : "tonal"} disabled={blocked} onClick={() => deliver(false)}>Add to draft</Action>
            {!review.hasDraft && <Action size="md" tone="solid" disabled={blocked} onClick={() => deliver(true)}>
              <SendIcon />{preview === "changed" ? "Send frozen version" : "Send feedback"}
            </Action>}
          </div>
        ) : (
          <Action size="md" tone="solid" disabled={busy || !pins.length || pins.some((pin) => !pin.note.trim())}
            onClick={() => void run(async () => setPreview(await review.check()))}>
            {busy ? <Spinner className="size-4" /> : <CheckIcon />}Review feedback<ArrowRightIcon />
          </Action>
        )}
      </footer>
    </>
  )
}

export function FrozenFeedback({ review, place }: { review?: FrozenReview; place?: string }) {
  return (
    <PictureEditor title="Frozen feedback" onCancel={elementPicks.cancel} onPointerDownOutside={(event) => event.preventDefault()}>
        <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <SnowflakeIcon className="size-4" />
          <h2 className="text-ui font-medium">Frozen feedback</h2>
          <span className="min-w-0 flex-1 truncate text-ui text-muted-foreground">{review?.place ?? place}</span>
          {review && <span className="shrink-0 text-label text-faint">{review.frame.width} × {review.frame.height}</span>}
          <IconAction label="Cancel review" onClick={() => elementPicks.cancel()}><XIcon /></IconAction>
        </header>
        {review ? <Editor key={review.frame.id} review={review} /> : <div role="status" className="m-auto flex items-center gap-2 text-ui"><Spinner className="size-4" />Freezing the view…</div>}
    </PictureEditor>
  )
}
