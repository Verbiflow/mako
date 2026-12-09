import type { CloudCheckpointItem, HandOffChange, HandOffSettings } from "@mako/host/contracts/cloud-threads"

/**
 * The fixture's cloud checkpoints, by `?checkpoints=`: `first`, this Mac's first one kept and its notice not read yet;
 * `list`, three kept, for Settings › Devices & sync › Handing off › In the cloud. A delete removes one, or every one, as the
 * account would.
 */
const scene = () => new URLSearchParams(globalThis.location?.search).get("checkpoints")

let noticed = false
let items: CloudCheckpointItem[] | undefined

/** The hand-off settings' checkpoint parts the scene says, over the fixture's own. */
export function mockCheckpointSettings(settings: HandOffSettings): HandOffSettings {
  if (!settings.checkpoints) return settings
  return scene() === "first" && !noticed ? { ...settings, checkpointsNotice: true } : settings
}

/** A change the scene keeps: the notice answered. */
export function mockCheckpointChange(change: HandOffChange): void {
  if (change.noticed) noticed = true
}

export function mockCloudCheckpoints(): CloudCheckpointItem[] {
  items ??= scene() === "list"
    ? [
        { thread: "0c1b2a39-4d5e-4f60-8a7b-9c8d7e6f5a41", title: "Retry the webhooks", at: Date.now() - 12 * 60_000, bytes: 348_160, changed: 3, unpushed: 2, left: [{ path: "/Users/ada/api/.env.local", why: "secret" }, { path: "/Users/ada/api/node_modules", why: "folder" }] },
        { thread: "1d2c3b4a-5e6f-4071-8b9c-0d1e2f3a4b52", title: "Fix the flaky upload test", at: Date.now() - 3 * 3_600_000, bytes: 41_984, changed: 1, unpushed: 0, left: [] },
        { thread: "2e3d4c5b-6f70-4182-9cad-1e2f3a4b5c63", title: "Move invoices to the new schema", at: Date.now() - 2 * 86_400_000, bytes: 2_621_440, changed: 14, unpushed: 4, left: [{ path: "/Users/ada/api/fixtures/big.parquet", why: "too-large" }] },
      ]
    : []
  return items
}

export function mockDeleteCloudCheckpoints(thread?: string): boolean {
  items = thread ? mockCloudCheckpoints().filter((each) => each.thread !== thread) : []
  return true
}
