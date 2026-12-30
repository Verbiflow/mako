/** Only repeated names need a folder. Walk up together until each remaining suffix is unique. */
export function reviewFolders(files: readonly { path: string }[]): Map<string, string> {
  const folders = new Map<string, string>()
  let pending = files.map(({ path }) => ({ path, start: path.lastIndexOf("/") + 1 }))
  while (pending.length) {
    const seen = new Set<string>()
    const repeated = new Set<string>()
    for (const { path, start } of pending) {
      const suffix = path.slice(start)
      if (seen.has(suffix)) repeated.add(suffix)
      seen.add(suffix)
    }
    pending = pending.filter((item) => {
      const { path, start } = item
      if (!repeated.has(path.slice(start))) return false
      const end = path.lastIndexOf("/")
      if (!start) {
        folders.set(path, end < 0 ? "." : `./${path.slice(0, end)}`)
        return false
      }
      item.start = path.lastIndexOf("/", start - 2) + 1
      folders.set(path, path.slice(item.start, end))
      return true
    })
  }
  return folders
}
