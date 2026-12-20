import { windowsPath } from "@mako/protocol/attribution"
export { formatTokens, formatUsd } from "@mako/sessions/amounts"

const time = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
})
const day = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
})
const dayYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
})

export function formatTime(value?: string | number) {
  const date = toDate(value)
  return date ? time.format(date) : ""
}

/** How long something took, as a person rounds it: "8s", "3m 12s", "4m", "1h 20m". */
export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remaining = seconds % 60
  if (minutes < 60) return remaining ? `${minutes}m ${remaining}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

export function formatDay(value?: string | number) {
  const date = toDate(value)
  if (!date) return ""
  return date.getFullYear() === new Date().getFullYear()
    ? day.format(date)
    : dayYear.format(date)
}

/** "now", "12m", "3h", "Mon", "Apr 3" — the rail needs width discipline. */
export function formatRelative(value?: string | number) {
  const date = toDate(value)
  if (!date) return ""
  const seconds = (Date.now() - date.getTime()) / 1000
  if (seconds < 60) return "now"
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  if (seconds < 604_800) return `${Math.floor(seconds / 86_400)}d`
  return formatDay(date.getTime())
}

/** How long ago something was written, in words, for a sentence: "a moment ago", "4 minutes ago", "2 hours ago", "3 days ago". */
export function copyAge(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return "a moment ago"
  if (minutes < 60) return minutes === 1 ? "a minute ago" : `${minutes} minutes ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "an hour ago" : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  return days === 1 ? "a day ago" : `${days} days ago`
}

/** When something happened, for a sentence: "just now", "12m ago", "3d ago", then the day itself, "on Apr 3". */
export function formatAgo(value?: string | number): string {
  const relative = formatRelative(value)
  if (!relative) return ""
  if (relative === "now") return "just now"
  return /^\d/.test(relative) ? `${relative} ago` : `on ${relative}`
}

/** As `copyAge` in the desk's shorter words: "just now", "4 min ago", "1 hour ago", "3 days ago". */
export function minutesAgo(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${plural(hours, "hour")} ago`
  return `${plural(Math.round(hours / 24), "day")} ago`
}

/** A count and its noun, the count grouped as the person's locale writes it: "1 file", "1,204 files", "2 copies". */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/** Words that start a line: "Pro" from "pro". */
export function upperFirst(words: string): string {
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * How long until a time to come: "in 12 min", "in 5 h", "in 89 days", or "expired" once it has passed.
 * `formatRelative` reads only the past; a future time there reads "now".
 */
export function formatUntil(value?: string | number, now = Date.now()) {
  const date = toDate(value)
  if (!date) return ""
  const minutes = (date.getTime() - now) / 60_000
  if (minutes <= 0) return "expired"
  if (minutes < 60) return `in ${Math.max(1, Math.floor(minutes))} min`
  if (minutes < 48 * 60) return `in ${Math.floor(minutes / 60)} h`
  if (minutes < 365 * 24 * 60) return `in ${Math.floor(minutes / (24 * 60))} days`
  return `on ${formatDay(date.getTime())}`
}

function toDate(value?: string | number) {
  if (value == null || value === "") return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(bytes < 100 * 1024 ** 3 ? 1 : 0)} GB`
}

export function workspaceName(cwd?: string) {
  if (!cwd) return "Workspace"
  const path = windowsPath(cwd) ? cwd.replaceAll("\\", "/") : cwd
  return path.split("/").filter(Boolean).at(-1) ?? cwd
}

export function fileName(path: string) {
  return path.split("/").at(-1) ?? path
}

export function fileDir(path: string) {
  const parts = path.split("/")
  parts.pop()
  return parts.join("/")
}

export function textOf(
  blocks: Array<{ type: string; text?: string; thinking?: string }>,
  trim = true
) {
  let out = ""
  for (const block of blocks) {
    if ((block.type === "text" || block.type === "proposed-plan") && block.text)
      out += block.text
    else if (block.type === "thinking" && block.thinking) out += block.thinking
  }
  return trim ? out.trim() : out
}

export function firstLine(value: string, limit = 120) {
  const line = value.replace(/\s+/g, " ").trim()
  return line.length > limit ? `${line.slice(0, limit)}…` : line
}
