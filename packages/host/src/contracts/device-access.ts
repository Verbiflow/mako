import { z } from "zod"

/**
 * Whether Threads on the person's other devices and in the cloud may use this device, and the audit of what they did
 * here (`control/device-access.ts`), as Settings › Devices reads them.
 */
export const DeviceAccessSettingSchema = z.lazy(() => z.object({
  /** Threads on the person's other devices and in the cloud may use this device. */
  elsewhere: z.boolean(),
  /**
   * A Thread elsewhere below full access acts here without asking each call (`DeviceTrustHost.approve`): the person's
   * Always on a call's card. Unset is off: each call that acts asks.
   */
  actAlways: z.boolean().optional(),
  /**
   * How a call's grant is checked (`@mako/protocol/device-trust`): `off`, not at all; `observe`, checked and written
   * down, never refused; `enforce`, refused without one. Unset: this build's default (`DEFAULT_PROTECTION`).
   */
  protection: z.enum(["off", "observe", "enforce"]).optional(),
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
  /**
   * How its grant stood (`device-trust.ts`): `granted` under one, `issued` by the person just then, `free` (it needed
   * none), `would-refuse` (observe: it ran, and enforce would have refused it for `refusal`), `refused`, `unchecked` (off),
   * `per-call` (no grant, and the person answered the call itself: `approval`).
   */
  trust: z.enum(["granted", "issued", "free", "would-refuse", "refused", "unchecked", "per-call"]).optional(),
  /**
   * A call of a Thread below full access that acted here: the person allowed it then (`once`), its Thread earlier
   * (`thread`), every call from elsewhere (`always`), or refused it (`denied`); `waiting` when nobody answered in time.
   */
  approval: z.enum(["once", "thread", "always", "denied", "waiting"]).optional(),
  refusal: z.string().optional(),
  /** The grant it ran under: its ID and whom it's for. */
  grant: z.string().optional(),
  scope: z.string().optional(),
  ms: z.number(),
  bytes: z.number().optional(),
}))
export type DeviceAuditEntry = z.infer<typeof DeviceAuditEntrySchema>

/** What Settings › Devices reads: the switch and the newest calls, newest first. */
export type DeviceAccessView = { setting: DeviceAccessSetting; recent: DeviceAuditEntry[] }

