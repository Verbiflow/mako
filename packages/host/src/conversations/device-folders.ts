import { join } from "node:path"
import { PROJECT_CHECKOUT_FILE } from "../contracts/thread-worktrees.js"

const drive = /^[a-z]:[\\/]/i
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i

function invalid(): never {
  throw new Error("Use separate repository folders inside the Thread's project, with names both devices can use.")
}

// Parse before joining anything. A receiver's path.relative cannot interpret the other device's drive,
// and normalizing first would hide traversal or a second root. A backslash on POSIX is ambiguous here.
function source(path: string) {
  const windows = drive.test(path)
  if (!windows && !path.startsWith("/")) invalid()
  const parts = windows ? path.slice(3).split(/[\\/]/) : path.slice(1).split("/")
  if (parts.some(part => !part || part === "." || part === ".." || /[\\:\p{Cc}]/u.test(part))) invalid()
  return { root: windows ? path.slice(0, 2).toLowerCase() : "/", parts }
}

export function deviceName(name: string): string {
  if (!name || /[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) || reserved.test(name) || /~[0-9]+(?:\.|$)/.test(name) ||
      [".git", ".mako", PROJECT_CHECKOUT_FILE].includes(name.toLowerCase())) invalid()
  return name
}

export function deviceLeaf(path: string): string {
  return deviceName(source(path).parts.at(-1)!)
}

/** A device carry has slash-rooted names even for drive paths. Only the receiver's prepared paths go to disk. */
export function deviceCarryPath(path: string): string {
  return drive.test(path) ? "/" + path.replaceAll("\\", "/") : path
}

function below(project: string, path: string): string[] {
  const parent = source(project)
  const child = source(path)
  if (parent.root !== child.root || parent.parts.some((part, i) =>
    parent.root === "/" ? part !== child.parts[i] : part.toLowerCase() !== child.parts[i]?.toLowerCase())) invalid()
  return child.parts.slice(parent.parts.length).map(deviceName)
}

export function deviceFolder(asked: string, here: string, path: string, localJoin = join): string {
  return localJoin(here, ...below(asked, path))
}

/** Compare every prefix too. Two distinct source folders must never collapse into one here. */
export function deviceMembers(project: string, members: readonly { path: string; remote: string }[]) {
  const prefixes = new Map<string, string>()
  const repositories = new Set<string>()
  return members.map(({ path, remote }) => {
    const parts = below(project, path)
    if (!parts.length) invalid()
    let prefix = ""
    for (const [index, part] of parts.entries()) {
      prefix += "/" + part
      const key = prefix.normalize().toUpperCase()
      const previous = prefixes.get(key)
      if (repositories.has(key) || (previous && (previous !== prefix || index === parts.length - 1))) invalid()
      prefixes.set(key, prefix)
      if (index === parts.length - 1) repositories.add(key)
    }
    return { path: join(...parts), remote, source: deviceCarryPath(path) }
  })
}

/** All names must agree with ready, including their order. An incoming path is never joined to a local root. */
export function verifyDeviceCarry(
  project: string,
  members: readonly { source?: string; remote?: string }[],
  carry: { folder: string; repositories: readonly { path: string; url?: string }[] },
): void {
  if (carry.folder !== deviceCarryPath(project) || carry.repositories.length !== members.length ||
      carry.repositories.some(({ path, url }, i) => path !== members[i]?.source || url !== (i === 0 ? undefined : members[i]?.remote)))
    throw new Error("The carry doesn't match the project prepared on this device.")
}
