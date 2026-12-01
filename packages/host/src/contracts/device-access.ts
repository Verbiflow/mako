import { z } from "zod"

/**
 * Whether Threads on the person's other devices and in the cloud may use this device, and the audit of what they did
 * here (`control/device-access.ts`), as Settings › Devices reads them.
 */
export const DeviceAccessSettingSchema = z.lazy(() => z.object({
  /** Threads on the person's other devices and in the cloud may use this device (at full access). */
  elsewhere: z.boolean(),
}).loose())
export type DeviceAccessSetting = z.infer<typeof DeviceAccessSettingSchema>

/** One call another place's Thread made here, as the audit keeps it. */
export const DeviceAuditEntrySchema = z.lazy(() => z.object({
  at: z.string(),
  /** Where the call came from: another device (`device`, its ID) or a cloud Thread (`cloud`, its cloud Thread's ID). */
  from: z.enum(["device", "cloud"]),
  via: z.string(),
  thread: z.string(),
  label: z.string(),
  tier: z.string(),
  action: z.string(),
  /** What it asked, secrets masked: a command line, a path, a host and port. */
  what: z.string().optional(),
  outcome: z.enum(["done", "refused", "failed"]),
  why: z.string().optional(),
  ms: z.number(),
  bytes: z.number().optional(),
}))
export type DeviceAuditEntry = z.infer<typeof DeviceAuditEntrySchema>

/** What Settings › Devices reads: the switch and the newest calls, newest first. */
export type DeviceAccessView = { setting: DeviceAccessSetting; recent: DeviceAuditEntry[] }

