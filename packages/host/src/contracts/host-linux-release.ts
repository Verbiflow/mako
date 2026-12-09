import { z } from "zod"
import { HarnessBuildsSchema } from "./harness-builds.js"

/**
 * Mako's host for Linux as main last built it: the rolling `host-linux` prerelease of this repository, one tag whose
 * assets each push to main that changes the host replaces (`.github/workflows/host-linux-release.yml`,
 * `scripts/linux-host/release.mjs`). A prerelease, never `latest`, so neither the Mac app's updater nor install-macos.sh
 * reads it. A Linux machine joined by hand, and the device container, follow it (`application/linux-host-updates.ts`);
 * a machine set up from a Mac follows that Mac's build instead (docs/linux-device.md).
 *
 * `manifest.json` names the build and each asset by its sha256, which a machine checks before it unpacks anything.
 */

/** Where the manifest is; `MAKO_HOST_RELEASE_URL` names another (a test's, or a scratch release). */
export const HOST_LINUX_RELEASE_URL = "https://github.com/Verbiflow/mako/releases/download/host-linux/manifest.json"

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/)

/** One download: its file, relative to the manifest (an asset beside it), or a whole URL; its bytes, by sha256. */
export const HostLinuxDownloadSchema = z.lazy(() => z.object({
  url: z.string().min(1).max(2000),
  sha256: Sha256Schema,
  /** Its length, where the manifest knows it (Node's builds are named by their sha256 alone). */
  size: z.number().int().positive().optional(),
}))
export type HostLinuxDownload = z.infer<typeof HostLinuxDownloadSchema>

export const HostLinuxArchSchema = z.enum(["x64", "arm64"])
export type HostLinuxArch = z.infer<typeof HostLinuxArchSchema>

export const HostLinuxManifestSchema = z.lazy(() => z.object({
  format: z.literal(1),
  /** The build's stamp (`makoBuild` in its package.json): equal ids are the same build. */
  id: z.string().regex(/^[a-f0-9]{12,64}$/),
  /** Mako's commit it was built from. */
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  /** What the person reads: the revision's first seven. */
  version: z.string().min(1).max(100),
  builtAt: z.iso.datetime(),
  /** The host's production install for each machine, a gzipped tar of the install's root, as the device image's. */
  assets: z.partialRecord(HostLinuxArchSchema, HostLinuxDownloadSchema),
  /**
   * The Node it runs on. `arm64-pointer-compression` (with the glibc it needs) is run where the machine's glibc runs
   * it, as machine setup chooses (`machineNodeBuild`).
   */
  node: z.object({
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    x64: HostLinuxDownloadSchema.optional(),
    arm64: HostLinuxDownloadSchema.optional(),
    "arm64-pointer-compression": HostLinuxDownloadSchema.and(z.object({ glibc: z.string().regex(/^\d+\.\d+$/) })).optional(),
  }),
  /** The harness builds this host pins: fetched beside the running ones before it installs, so both switch together. */
  harnessBuilds: HarnessBuildsSchema,
}))
export type HostLinuxManifest = z.infer<typeof HostLinuxManifestSchema>
