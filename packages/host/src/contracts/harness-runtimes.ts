import { z } from "zod"
import type { HarnessVersions } from "./harness-versions.js"
import { compareVersions, parseVersion } from "./runtime-version.js"

/**
 * Which build of a harness a Thread runs on a cloud machine, chosen once as it arrives and kept for its life there:
 * never upgraded behind it. A device's records go only into the version that wrote them, a newer one, or one its
 * harness proved interchangeable with it (`HarnessVersions.interchangeable`), and they come back on the same rule. So
 * the machine runs the device's own version, not the image's `tested`, wherever the two aren't interchangeable, and a
 * Thread moves both ways without anyone's installs changing.
 *
 * - `image`: the image's `tested`, the device's own version or interchangeable with it (or the device named none).
 * - `pinned`: the device's version, installed beside the image's (`RuntimePins`).
 * - `fallback`: the device's version can't run here (older than Mako speaks, or no build of it can be installed), so
 *   the image's runs; the device says so before it lets the Thread go, with the update that brings it back.
 */
export const RuntimeChoiceSchema = z.lazy(() => z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), harness: z.string(), version: z.string(), why: z.enum(["same", "interchangeable", "unnamed"]) }),
  z.object({ kind: z.literal("pinned"), harness: z.string(), version: z.string() }),
  z.object({ kind: z.literal("fallback"), harness: z.string(), version: z.string(), wanted: z.string(), why: z.string() }),
]))
export type RuntimeChoice = z.infer<typeof RuntimeChoiceSchema>

/** Each harness's choice, as a machine's `mako:move-ready` answers them. */
export const RuntimeChoicesSchema = z.lazy(() => z.record(z.string(), RuntimeChoiceSchema))

/** The versions a device runs, by harness, as it asks a machine to get ready: null where it couldn't read its own. */
export const WantedRuntimesSchema = z.lazy(() => z.record(z.string().min(1).max(64), z.string().min(1).max(64).nullable()))
export type WantedRuntimes = z.infer<typeof WantedRuntimesSchema>

/**
 * The build a machine whose image runs `versions.tested` runs for a device on `wanted`: the image's where the two read
 * each other's records, else the device's where one can be installed here (`installs`) and Mako speaks it.
 */
export function chooseRuntime(harness: string, wanted: string | null, versions: HarnessVersions | undefined, installs: boolean): RuntimeChoice {
  if (!versions) return { kind: "image", harness, version: "", why: "unnamed" }
  const tested = versions.tested
  const version = wanted === null ? undefined : parseVersion(wanted)
  if (!version) return { kind: "image", harness, version: tested, why: "unnamed" }
  if (compareVersions(version, tested) === 0) return { kind: "image", harness, version: tested, why: "same" }
  const span = versions.interchangeable
  const within = (each: string) => span !== undefined && compareVersions(each, span.from) >= 0 && compareVersions(each, span.through) <= 0
  if (within(version) && within(tested)) return { kind: "image", harness, version: tested, why: "interchangeable" }
  if (versions.oldest !== undefined && compareVersions(version, versions.oldest) < 0)
    return { kind: "fallback", harness, version: tested, wanted: version, why: `older than the oldest version Mako runs (${versions.oldest})` }
  if (!installs) return { kind: "fallback", harness, version: tested, wanted: version, why: "Mako can't install another build of it in the cloud" }
  return { kind: "pinned", harness, version }
}
