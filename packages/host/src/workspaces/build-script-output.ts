/*
 * The one place a repository inside a build cache is the build's own: a Cargo build script's output folder,
 * `<target>/[<triple>/]<profile>/build/<package>-<hash>/out`, where `-sys` crates often clone the sources they build
 * (`release/build/manifold3d-sys-<hash>/out/manifold-src/.git`). Cargo makes that folder again on the next build, so a
 * clone there is rebuildable output like the rest of the target. Anywhere else in the cache a `.git` still keeps it.
 */

/** Cargo names a build script's run folder for its package and a 16-digit hash of its unit's metadata. */
const RUN_FOLDER = /^.+-[0-9a-f]{16}$/i

/**
 * When `relative`, a folder's path inside a tagged cache split at `separator` (the disk's own, so a POSIX name holding
 * `\` stays one name), is a build script's output folder or below one: the path of that output folder,
 * `[<triple>/]<profile>/build/<package>-<hash>/out`, as the disk spells it. `build` and `out` match in any case, since
 * Windows's and macOS's disks ignore it; on a disk that doesn't, `OUT` beside Cargo's `out` is another folder, so the
 * caller checks the one matched is the folder Cargo's spelling names, and that its run folder holds Cargo's files. A
 * path through a `.git` on the way down, or one leaving the cache, never matches.
 */
export function buildScriptRun(relative: string, separator: string): string[] | undefined {
  const parts = relative.split(separator)
  if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined
  // `<profile>/build/<package>-<hash>/out`, or the same under a target triple's folder.
  for (const build of [1, 2]) {
    const run = build + 1, out = build + 2
    if (parts.length <= out || parts[build]!.toLowerCase() !== "build" || parts[out]!.toLowerCase() !== "out") continue
    if (!RUN_FOLDER.test(parts[run]!) || parts.slice(0, out + 1).some((part) => part.toLowerCase() === ".git")) continue
    return parts.slice(0, out + 1)
  }
  return undefined
}
