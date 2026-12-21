import { fileSize } from "./attachments"
import type { HeldFile } from "./held-files"

/** How much of a file is there, 0 to 1. */
export const share = (file: HeldFile) => (file.size ? Math.min(1, file.done / file.size) : 0)

/** What a tile says under its picture: its size, or how far it is on its way. */
export function tileWords(file: HeldFile): string {
  if (file.standing.kind === "sending") return `${Math.floor(share(file) * 100)}%`
  return fileSize(file.size)
}

export function tileLabel(file: HeldFile): string {
  const { standing } = file
  const how = standing.kind === "failed" ? "not sent" : standing.kind === "sending" ? tileWords(file) : standing.kind === "preparing" ? "getting ready" : standing.kind === "waiting" ? "waiting" : standing.kind === "there" ? "sent ahead" : ""
  return [file.name, fileSize(file.size), how].filter(Boolean).join(", ")
}

/** "43 of 125 MB": both in the unit of the whole, which is said once. */
function ofWhole(done: number, whole: number): string {
  const total = fileSize(whole)
  const unit = total.slice(total.indexOf(" "))
  const by = unit === " GB" ? 1024 ** 3 : unit === " MB" ? 1024 ** 2 : 1024
  const some = done / by
  return `${unit === " GB" || (unit === " MB" && whole < 10 * by) ? some.toFixed(1) : Math.floor(some)} of ${total}`
}

/** Files on their way, in one line: what they wait for, else how much is there. */
export function filesWords(files: readonly HeldFile[], to: string, online: boolean): string {
  const left = files.filter((file) => file.standing.kind !== "there")
  if (!left.length) return "Sending…"
  if (left.some((file) => file.standing.kind === "waiting" && file.standing.why === "off")) return `Waiting for ${to} to come back`
  if (!online || left.every((file) => file.standing.kind === "waiting")) return "Waiting for a connection"
  const whole = files.reduce((sum, file) => sum + file.size, 0)
  if (left.every((file) => file.standing.kind === "preparing" || file.standing.kind === "kept")) return left.length === 1 ? `Getting ${left[0]!.name} ready` : `Getting ${left.length} files ready`
  const done = files.reduce((sum, file) => sum + (file.standing.kind === "there" ? file.size : file.standing.kind === "sending" ? file.done : 0), 0)
  return `Sending ${ofWhole(done, whole)}`
}

export const failedWhy = (files: readonly HeldFile[]) => files.flatMap((file) => (file.standing.kind === "failed" ? [file.standing.why] : []))[0]

/** Bytes that take long enough to send for the person to put the phone away meanwhile. */
const LONG_BYTES = 20 * 1024 ** 2
/** A phone's browser stops a page it isn't showing, so sending stops with it: said while it matters. */
export function pausesWords(files: readonly HeldFile[]): string | undefined {
  const left = files.reduce((sum, file) => sum + (file.standing.kind === "sending" || file.standing.kind === "preparing" ? file.size - (file.standing.kind === "sending" ? file.done : 0) : 0), 0)
  return left > LONG_BYTES && matchMedia("(pointer: coarse)").matches ? "Keep Mako open. Sending pauses when you leave it and carries on when you're back." : undefined
}
