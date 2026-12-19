import { PREFERENCE_VALUE_BYTES } from "@mako/protocol/preferences"

/** The scope follows the account. Each window supplies its own current folder. */
export const RAIL_SCOPES = ["workspace", "all"] as const
export type RailScope = (typeof RAIL_SCOPES)[number]
export const RAIL_SORTS = ["recent", "created", "name"] as const
export type RailSortBy = (typeof RAIL_SORTS)[number]

/**
 * How the rail organises Threads: Apexes on top and every other Thread below (the default); the same with each Apex's
 * Fins all shown; by project; every Thread newest first; or the archive.
 */
export const RAIL_GROUPINGS = ["apexes", "apex-fins", "project", "recent", "archived"] as const
export type RailGrouping = (typeof RAIL_GROUPINGS)[number]

/** How much an Apex's row says: its name, its project and its Fins on two lines (the default), or its name alone. */
export const RAIL_DENSITIES = ["detailed", "compact"] as const
export type RailDensity = (typeof RAIL_DENSITIES)[number]

/** A place, pin or hide names up to this many independent Threads. One may move or age out. */
export const PROJECT_THREADS = 5

/** The list contains only UUIDs joined by dots and open places, so one JSON character is one byte. */
export function projectListFits(list: readonly string[]): boolean {
  return list.length <= 400 && JSON.stringify(list).length <= PREFERENCE_VALUE_BYTES
}

/**
 * A project's name on every device: its repository's address without the scheme, user, port or `.git`, lower-cased
 * (`github.com/acme/shop`), the same whatever folder it was cloned into. None for a remote only this device reaches (a
 * path on its disk, or a loopback address), which would name another project, or nothing, elsewhere.
 */
export function portableProjectName(remote: string): string | undefined {
  const text = remote.trim()
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)([^\s]+)$/.exec(text)
  let host: string
  let path: string
  if (scp && !/^[a-zA-Z]$/.test(scp[1]!)) {
    host = scp[1]!
    path = scp[2]!
  } else {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return undefined
    }
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol)) return undefined
    host = url.hostname
    path = url.pathname
  }
  host = host.toLowerCase().replace(/^\[|\]$/g, "")
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.startsWith("127.") || host === "::1" || host === "0.0.0.0") return undefined
  const parts = path.replace(/\.git\/?$/i, "").split("/").filter(Boolean)
  if (!parts.length || parts.some((part) => part === "." || part === "..")) return undefined
  return `${host}/${parts.join("/")}`.toLowerCase()
}

/**
 * What the account keeps for a project known by its portable name (`portableProjectName`) in `rail.projectPins`,
 * `rail.hiddenProjects` and `rail.projectSlots`: two UUIDs made from the name's SHA-256, joined as a project's Threads
 * are (`PROJECT_THREADS`). Every device that has a clone of the repository makes the same two, so the choice follows
 * the person; a build from before reads them as Threads it doesn't have, and keeps them as it found them when it edits
 * the list. The name itself never goes to the account.
 */
export async function projectNameToken(name: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`mako-project\u0000${name}`)))
  const uuid = (offset: number) => {
    const part = bytes.slice(offset, offset + 16)
    // A version 8 (made by the application) UUID with RFC 9562's variant, which every reader of these lists accepts.
    part[6] = (part[6]! & 0x0f) | 0x80
    part[8] = (part[8]! & 0x3f) | 0x80
    const hex = [...part].map((byte) => byte.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `${uuid(0)}.${uuid(16)}`
}
