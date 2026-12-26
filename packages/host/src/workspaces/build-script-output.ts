/*
 * The one place a repository inside a build cache is the build's own: a Cargo build script's output folder, where
 * `-sys` crates often clone the sources they build. Cargo makes that folder again on the next build, so a clone there
 * is rebuildable output like the rest of the target. Anywhere else in the cache a `.git` still keeps it.
 *
 * Cargo has two layouts for it, and both are in use: stable Cargo writes
 * `<target>/[<triple>/]<profile>/build/<package>-<hash>/out` with the files it writes when it runs the script beside
 * `out` (`release/build/manifold3d-sys-<hash>/out/manifold-src/.git`), and its newer build-dir layout writes
 * `<target>/[<triple>/]<profile>/build/<package>/<hash>/out` with those files in a `run` folder beside `out`
 * (`release/build/manifold3d-sys/<hash>/out/manifold-src/.git`, `.../<hash>/run/root-output`).
 */

/**
 * A name Cargo could give a package: ASCII letters, digits, `_` and `-`, not starting with `-`. A folder renamed to a
 * name Cargo never gives (`my crate.backup`) isn't Cargo's, so a repository in it keeps the cache.
 */
const PACKAGE = "[a-z0-9_][a-z0-9_-]*"
/** Stable Cargo names a build script's run folder for its package and a 16-digit hash of its unit's metadata. */
const RUN_FOLDER = new RegExp(`^${PACKAGE}-[0-9a-f]{16}$`, "i")
/** The newer layout puts that hash in a folder of its own, under one named for the package. */
const PACKAGE_FOLDER = new RegExp(`^${PACKAGE}$`, "i")
const HASH_FOLDER = /^[0-9a-f]{16}$/i

/** A build script's output folder a path is in, and where Cargo's own files for that run must be. */
export interface BuildScriptRun {
  /** The output folder, as the path spells it. */
  out: string[]
  /** The same folder as Cargo spells it: on a case-sensitive disk the caller checks the two are one folder. */
  cargoOut: string[]
  /** The folder Cargo writes the run's files in, as Cargo spells it. */
  runFolder: string[]
  /** The files Cargo writes there each time it runs the script. */
  runFiles: readonly string[]
}

/** Stable Cargo's files beside `out`: the script's output, and the `out` folder it was given. */
const STABLE_RUN_FILES = ["output", "root-output"] as const
/** The newer layout's files in `run`: the same two, the script's output now named `stdout`. */
const RUN_DIR_FILES = ["root-output", "stdout"] as const

/**
 * When `relative`, a folder's path inside a tagged cache split at `separator` (the disk's own, so a POSIX name holding
 * `\` stays one name), is a build script's output folder or below one, in either of Cargo's layouts: that output
 * folder as the disk spells it, and where Cargo's spelling puts it and the run's files. `build` and `out` match in any
 * case, since Windows's and macOS's disks ignore it; on a disk that doesn't, `OUT` beside Cargo's `out` is another
 * folder, so the caller checks the one matched is the folder Cargo's spelling names, and that the run folder holds
 * Cargo's files. A path through a `.git` on the way down, or one leaving the cache, never matches.
 */
export function buildScriptRun(relative: string, separator: string): BuildScriptRun | undefined {
  const parts = relative.split(separator)
  if (parts.some((part) => part === "" || part === "." || part === "..")) return undefined
  // `<profile>/build/...`, or the same under a target triple's folder.
  for (const build of [1, 2]) {
    if (parts[build]?.toLowerCase() !== "build") continue
    const prefix = parts.slice(0, build)
    const run = cargoRun(parts.slice(build + 1))
    if (!run) continue
    const out = parts.slice(0, build + 1 + run.depth)
    if (out.some((part) => part.toLowerCase() === ".git")) continue
    const cargo = (names: readonly string[]) => [...prefix, "build", ...names]
    return { out, cargoOut: cargo(run.out), runFolder: cargo(run.folder), runFiles: run.files }
  }
  return undefined
}

/**
 * Below `build`, which of Cargo's layouts `parts` starts with: how many names down its `out` is, and, from `build`,
 * Cargo's spelling of `out` and of the folder holding the run's files.
 */
function cargoRun(parts: readonly string[]): { depth: number; out: string[]; folder: string[]; files: readonly string[] } | undefined {
  const [first, second, third] = parts
  // Stable: `<package>-<hash>/out`, the run's files beside `out`.
  if (first !== undefined && second?.toLowerCase() === "out" && RUN_FOLDER.test(first)) {
    return { depth: 2, out: [first, "out"], folder: [first], files: STABLE_RUN_FILES }
  }
  // The newer build-dir layout: `<package>/<hash>/out`, the run's files in `run` beside `out`.
  if (first !== undefined && second !== undefined && third?.toLowerCase() === "out" && PACKAGE_FOLDER.test(first) && HASH_FOLDER.test(second)) {
    return { depth: 3, out: [first, second, "out"], folder: [first, second, "run"], files: RUN_DIR_FILES }
  }
  return undefined
}
