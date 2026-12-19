import { isIP } from "node:net"
import { posix, win32 } from "node:path"

/**
 * Whether an MCP server's definition belongs to the device it was written on, so it never travels with the account:
 * one at this device's own address (`localhost`, a loopback or unspecified IP), which on another device is that
 * device's address and some other program or none; or one whose command is an absolute path outside this device's
 * home, which names a program installed on one disk (another device's home, a system folder laid out per machine). A
 * path inside the home can travel: the person's other devices of the same kind keep their tools where this one does,
 * and a device whose home is elsewhere reads it as outside its own and leaves it.
 *
 * Answers why, in a few words, or undefined for a definition that can travel.
 */
export function deviceLocal(server: { transport: string; command?: string; url?: string }, home: string): string | undefined {
  if (server.transport === "stdio") {
    const command = server.command ?? ""
    const path = win32.isAbsolute(command) && /^(?:[A-Za-z]:|\\\\)/.test(command) ? win32 : posix.isAbsolute(command) ? posix : undefined
    if (!path) return undefined
    return inside(path, home, command) ? undefined : "its command is a path outside this device's home"
  }
  return loopback(server.url) ? "it's at this device's own address" : undefined
}

/**
 * Whether a server on Mako's list follows the account from the device at `home`: everyone's, or a project's named by
 * its repository (a local folder's path isn't), and none only that device can reach.
 */
export function followsAccount(server: { project?: string; transport: string; command?: string; url?: string }, home: string | undefined): boolean {
  return (server.project === undefined || server.project.startsWith("github.com/")) && (home === undefined || !deviceLocal(server, home))
}

/** Whether `url` names the device it's read on. */
export function loopback(url: string | undefined): boolean {
  if (!url) return false
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "")
  } catch {
    return false
  }
  if (host === "localhost" || host.endsWith(".localhost")) return true
  if (isIP(host) === 4) return host.startsWith("127.") || host === "0.0.0.0"
  if (isIP(host) === 6) return host === "::1" || host === "::" || host.startsWith("::ffff:127.")
  return false
}

/** `command` is in `home`, spelled the way that platform spells paths (Windows ignoring case and the `\\?\` prefix). */
function inside(path: typeof posix | typeof win32, home: string, command: string): boolean {
  if (path === win32) {
    const plain = (each: string) => win32.normalize(each.replace(/^\\\\\?\\/, "")).toLowerCase()
    const relative = win32.relative(plain(home), plain(command))
    return Boolean(relative) && !relative.startsWith("..") && !win32.isAbsolute(relative)
  }
  // A home spelled the Windows way names no POSIX path, and the other way round.
  if (!posix.isAbsolute(home)) return false
  const relative = posix.relative(home, command)
  return Boolean(relative) && !relative.startsWith("..") && !posix.isAbsolute(relative)
}
