/*
 * The one place a repository inside a build cache is the build's own: a Cargo build script's output folder,
 * `<target>/[<triple>/]<profile>/build/<package>/out`, where `-sys` crates often clone the sources they build
 * (`release/build/manifold3d-sys-<hash>/out/manifold-src/.git`). Cargo makes that folder again on the next build, so a
 * clone there is rebuildable output like the rest of the target. Anywhere else in the cache a `.git` still keeps it.
 */

/**
 * Whether `relative`, a folder's path inside a tagged cache, is a build script's output folder or below one. Either
 * separator and any case match: Windows paths use `\`, and its disks and macOS's ignore case. A path through a `.git`
 * on the way down, or one leaving the cache, never matches.
 */
export function inBuildScriptOutput(relative: string): boolean {
  const parts = relative.split(/[\\/]+/).filter(Boolean).map((part) => part.toLowerCase())
  if (parts.some((part) => part === "." || part === "..")) return false
  // `<profile>/build/<package>/out`, or the same under a target triple's folder.
  return [1, 2].some((build) => {
    const out = build + 2
    return parts.length > out && parts[build] === "build" && parts[out] === "out" && !parts.slice(0, out + 1).includes(".git")
  })
}

/** The folder a `.git` file names as its repository (`gitdir: <path>`), as written; undefined when it names none. */
export function gitFileTarget(text: string): string | undefined {
  const first = text.split(/\r?\n/, 1)[0] ?? ""
  if (!first.startsWith("gitdir: ")) return undefined
  const target = first.slice("gitdir: ".length).trim()
  return target || undefined
}
