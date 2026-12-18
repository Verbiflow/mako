import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { DeviceAccessSettingSchema, DeviceAuditEntrySchema, type DeviceAccessSetting, type DeviceAccessView, type DeviceAuditEntry } from "../contracts/device-access.js"

/*
 * Whether Threads elsewhere may use this device, and what they did here (Settings › Devices). The person's switch is
 * this device's own, read on every call: off, every call from a Thread on another device or in the cloud is refused
 * before anything runs. Every call that comes is written down where it was done (`audit.jsonl` in the user root's
 * `devices` folder): when, from where, which Thread and its access, what it asked and how it went, its size and time.
 * What it asked is said without secrets: a command's values that look like keys or tokens are masked, and what crosses
 * (files, a connection's bytes, a command's output) is counted, never written.
 */

/** The audit is cut to its newest half past this size. */
const AUDIT_BYTES = 4 * 1024 * 1024

const SECRET_NAME = /(token|secret|passw(or)?d|pass|key|auth|cookie|session|credential|bearer)/i

/**
 * A command line as the audit keeps it: an environment assignment or flag whose name looks secret has its value
 * masked, as do a URL's user and password, an `Authorization`-like header's value, and any long run of key-like
 * characters. At most 300 characters.
 */
export function maskSecrets(text: string): string {
  return text
    .replace(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, (whole, name: string) => SECRET_NAME.test(name) ? `${name}=***` : whole)
    .replace(/(--?[A-Za-z][\w-]*)([= ])("[^"]*"|'[^']*'|\S+)/g, (whole, flag: string, gap: string) => SECRET_NAME.test(flag) ? `${flag}${gap}***` : whole)
    .replace(/(\w+:\/\/)[^/\s:@]+:[^/\s@]+@/g, "$1***@")
    .replace(/((?:authorization|x-api-key|cookie)\s*:\s*)("[^"]*"|'[^']*'|[^\s'"]+(?:\s+[^\s'"]+)?)/gi, "$1***")
    .replace(/\b[A-Za-z0-9_\-+/]{32,}={0,2}\b/g, "***")
    .slice(0, 300)
}

/**
 * The protection a device has until its person chooses one: `observe`, so every call from elsewhere is checked and
 * written down while device reach keeps working as it did; a later build makes it `enforce`.
 */
export const DEFAULT_PROTECTION = "observe" as const

export class DeviceAccess {
  readonly #settingPath: string
  readonly #auditPath: string
  #setting: DeviceAccessSetting | undefined
  #writing: Promise<void> = Promise.resolve()

  readonly #changed?: () => void

  constructor(userRoot: string, changed?: () => void) {
    this.#changed = changed
    this.#settingPath = join(userRoot, "devices", "access.json")
    this.#auditPath = join(userRoot, "devices", "audit.jsonl")
  }

  async setting(): Promise<DeviceAccessSetting> {
    if (this.#setting) return this.#setting
    const text = await readFile(this.#settingPath, "utf8").catch(() => undefined)
    let read: DeviceAccessSetting | undefined
    try {
      read = text === undefined ? undefined : DeviceAccessSettingSchema.parse(JSON.parse(text))
    } catch {
      // A file this build can't read leaves the default: the person's switch, saved again, writes it whole.
      read = undefined
    }
    this.#setting = read ?? { elsewhere: true }
    return this.#setting
  }

  /** A synchronous check for the release transaction, after setting() has loaded the switch. */
  elsewhere(): boolean {
    return this.#setting?.elsewhere === true
  }

  async protection(): Promise<"off" | "observe" | "enforce"> {
    return (await this.setting()).protection ?? DEFAULT_PROTECTION
  }

  async setProtection(protection: "off" | "observe" | "enforce"): Promise<DeviceAccessSetting> {
    return this.#write({ ...(await this.setting()), protection })
  }

  async set(elsewhere: boolean): Promise<DeviceAccessSetting> {
    const result = await this.#write({ ...(await this.setting()), elsewhere })
    this.#changed?.()
    return result
  }

  /** Whether a Thread elsewhere below full access acts here without asking each call: the person's Always. */
  async actsAlways(): Promise<boolean> {
    return (await this.setting()).actAlways === true
  }

  async setActAlways(actAlways: boolean): Promise<DeviceAccessSetting> {
    return this.#write({ ...(await this.setting()), actAlways })
  }

  async #write(next: DeviceAccessSetting): Promise<DeviceAccessSetting> {
    await mkdir(dirname(this.#settingPath), { recursive: true })
    const part = `${this.#settingPath}.part`
    await writeFile(part, `${JSON.stringify(next, null, 2)}\n`)
    await rename(part, this.#settingPath)
    this.#setting = next
    return next
  }

  /** Writes one call down, in order; a failure to write never fails the call. */
  record(entry: DeviceAuditEntry): void {
    const line = `${JSON.stringify(entry)}\n`
    this.#writing = this.#writing.then(async () => {
      await mkdir(dirname(this.#auditPath), { recursive: true })
      const size = (await stat(this.#auditPath).catch(() => undefined))?.size ?? 0
      if (size > AUDIT_BYTES) {
        const kept = (await readFile(this.#auditPath, "utf8")).slice(-AUDIT_BYTES / 2)
        await writeFile(this.#auditPath, kept.slice(kept.indexOf("\n") + 1))
      }
      await appendFile(this.#auditPath, line)
    }).catch(() => undefined)
  }

  async recent(limit = 50): Promise<DeviceAuditEntry[]> {
    await this.#writing
    const text = await readFile(this.#auditPath, "utf8").catch(() => "")
    const entries: DeviceAuditEntry[] = []
    for (const line of text.split("\n").reverse()) {
      if (entries.length >= limit) break
      if (!line) continue
      try {
        const read = DeviceAuditEntrySchema.safeParse(JSON.parse(line))
        if (read.success) entries.push(read.data)
      } catch {
        // A line cut short by a crash is passed over.
      }
    }
    return entries
  }

  async view(limit?: number): Promise<DeviceAccessView> {
    return { setting: await this.setting(), recent: await this.recent(limit) }
  }
}
