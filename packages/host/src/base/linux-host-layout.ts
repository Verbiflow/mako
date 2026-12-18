import { existsSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"

/**
 * Where a Linux machine keeps Mako's host builds, which its launcher runs and its updater adds to
 * (docs/linux-device.md, "How it stays current"): `~/.mako-host` on a machine, `/data/mako-host` in the device
 * container. Read by the launcher (`linux-launch.ts`), which must load nothing heavy, and the updater
 * (`application/linux-host-updates.ts`):
 *
 *   builds/<id>/   each build: the host's production install, as the device image's /opt/mako, and `.mako-node`, the
 *                  Node version it runs on
 *   current        the build that runs (a link)
 *   staged         a build laid out and checked, waiting to run once no turn runs (a link)
 *   previous       what ran before the last swap, to go back to if the new one doesn't start (a link)
 *   retry          a pending restart while no host can answer stop
 *   trial.json     a swap not yet proven: the new build, the one before, and how often it has been started
 *   follows        `release` (the rolling host-linux release) or `mac` (the Mac that set it up over SSH)
 *   node/v<ver>/   Node builds a build named
 *   downloads/     downloads under way
 */

/** Set by the launcher on the host it starts: the host's restart and install exit to it, which starts the next. */
export const HOST_LAUNCHER_ENV = "MAKO_HOST_LAUNCHER"
/** The layout's root, set where a launcher runs the host from one. */
export const HOST_ROOT_ENV = "MAKO_HOST_ROOT"
/** The device image's own build, which a newer build in the layout takes over from (`/opt/mako`). */
export const HOST_IMAGE_BUILD_ENV = "MAKO_HOST_IMAGE_BUILD"
/** What a machine follows where it has no `follows` file (the device image says `release`). */
export const HOST_FOLLOWS_ENV = "MAKO_HOST_FOLLOWS"
/** A host's exit that asks its launcher to start it again, on whatever `current` is then (EX_TEMPFAIL). */
export const HOST_RELAUNCH_CODE = 75

export type HostFollows = "release" | "mac"

/** A swap the launcher hasn't seen start yet. */
const HostTrialSchema = z.lazy(() => z.object({ build: z.string().min(1), previous: z.string().min(1), attempts: z.number().int().min(0) }))
export type HostTrial = z.infer<typeof HostTrialSchema>

/** What a build was stamped with (`makoBuild` in its package.json); a build from a checkout has no stamp. */
const HostBuildStampSchema = z.lazy(() => z.object({ id: z.string().min(1), builtAt: z.string().min(1), revision: z.string().nullable().catch(null), dirty: z.boolean().catch(false) }))
export type HostBuildStamp = z.infer<typeof HostBuildStampSchema>
const StampedManifestSchema = z.lazy(() => z.object({ makoBuild: HostBuildStampSchema }))

/** A JSON file as `schema` reads it; undefined where it's missing or isn't that. */
function readParsed<T>(file: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(readFileSync(file, "utf8"))).data
  } catch {
    return undefined
  }
}

type BuildLink = "current" | "staged" | "previous" | "retry"

export function layoutPath(root: string, name: BuildLink | "trial.json" | "follows" | "builds" | "node" | "downloads"): string {
  return join(root, name)
}

/** What `follows` says, else `MAKO_HOST_FOLLOWS`; undefined where neither names one. */
export function readFollows(root: string, env: NodeJS.ProcessEnv = process.env): HostFollows | undefined {
  let said: string | undefined
  try {
    said = readFileSync(layoutPath(root, "follows"), "utf8").trim()
  } catch {
    said = env[HOST_FOLLOWS_ENV]
  }
  return said === "release" || said === "mac" ? said : undefined
}

/** The folder a link of the layout names, resolved; undefined where it's missing or names nothing there. */
export function linked(root: string, name: BuildLink): string | undefined {
  try {
    return realpathSync(layoutPath(root, name))
  } catch {
    return undefined
  }
}

/** `name` names `target` from now on, in one rename, so nothing reads it half-made. */
export function pointLink(root: string, name: BuildLink, target: string): void {
  const part = `${layoutPath(root, name)}.${process.pid}.part`
  rmSync(part, { force: true })
  symlinkSync(target, part)
  renameSync(part, layoutPath(root, name))
}

/** Only one caller can remove a link. During backoff, either the launcher retries or stop cancels it. */
export function dropLink(root: string, name: BuildLink): boolean {
  try {
    unlinkSync(layoutPath(root, name))
    return true
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false
    throw error
  }
}

export function readTrial(root: string): HostTrial | undefined {
  return readParsed(layoutPath(root, "trial.json"), HostTrialSchema)
}

export function writeTrial(root: string, trial: HostTrial): void {
  const file = layoutPath(root, "trial.json")
  writeFileSync(`${file}.part`, `${JSON.stringify(trial)}\n`)
  renameSync(`${file}.part`, file)
}

export function dropTrial(root: string): void {
  rmSync(layoutPath(root, "trial.json"), { force: true })
}

export function readStamp(build: string): HostBuildStamp | undefined {
  return readParsed(join(build, "package.json"), StampedManifestSchema)?.makoBuild
}

/** The Node version a build runs on (`.mako-node`), where it names one. */
export function buildNodeVersion(build: string): string | undefined {
  try {
    const version = readFileSync(join(build, ".mako-node"), "utf8").trim()
    return /^\d+\.\d+\.\d+$/.test(version) ? version : undefined
  } catch {
    return undefined
  }
}

/** The Node a build runs on: the layout's copy of the version it names, else the one running this. */
export function nodeFor(root: string, build: string, fallback: string = process.execPath): string {
  const version = buildNodeVersion(build)
  const node = version && join(layoutPath(root, "node"), `v${version}`, "bin", "node")
  return node && existsSync(node) ? node : fallback
}

/**
 * The build the launcher runs: `current`, unless the image's own build is newer (a container of a newer image whose
 * volume holds an older download). Undefined where there's neither.
 */
export function chosenBuild(root: string, image: string | undefined): string | undefined {
  const current = linked(root, "current")
  if (!image || !existsSync(join(image, "package.json"))) return current
  if (!current) return image
  const ours = readStamp(current)?.builtAt
  const theirs = readStamp(image)?.builtAt
  return ours && (!theirs || Date.parse(ours) > Date.parse(theirs)) ? current : image
}

/**
 * What the person reads of a build: its revision's first seven, with its id's first six when built from changes. A
 * build a Mac set up is named by its files' hash (`packedBuild`, its folder's name): its package.json carries whatever
 * stamp the Mac's checkout had, not its own.
 */
export function buildLabel(build: string, follows?: HostFollows): string {
  const name = build.split("/").at(-1) ?? build
  if (follows === "mac" && /^[a-f0-9]{7,}$/.test(name)) return name.slice(0, 7)
  const stamp = readStamp(build)
  if (stamp?.revision) return stamp.dirty ? `${stamp.revision.slice(0, 7)}-${stamp.id.slice(0, 6)}` : stamp.revision.slice(0, 7)
  if (stamp) return stamp.id.slice(0, 7)
  return name
}
