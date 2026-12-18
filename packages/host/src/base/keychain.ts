import { hostCommand, hostSpawn } from "./host-command.js"
import type * as Keyring from "@napi-rs/keyring"
import { z } from "zod"
import { endChildInput } from "@mako/sessions/child-input"

/**
 * One generic password in the login keychain. A read without an account
 * finds the service's first item, as `security find-generic-password` does.
 */
export interface KeychainItem {
  service: string
  account: string
}

export type KeychainRead =
  | { kind: "found"; value: string }
  | { kind: "missing" }
  /** Refused, or `unavailable` (locked, a dialog open). Never the value. */
  | { kind: "failed"; reason: string; unavailable?: true }

/**
 * The macOS login keychain, through one of two doors. macOS keeps an access
 * list on every item and asks the person before a binary not on it reads the
 * value; "Always Allow" adds that binary. The door decides which binary asks:
 *
 * - {@link processKeychain} asks as this process: Mako, or Mako Helper for a
 *   host in Node mode. Mako's own items go through it, so the prompt names
 *   Mako and "Always Allow" trusts Mako only.
 * - {@link securityKeychain} asks as `/usr/bin/security`, found on `PATH`.
 *   Items made with `security` (Claude Code's sign-in, and the scoped Claude
 *   items Mako writes for the harness) trust `security`, so harness items go
 *   through it; read in-process, they'd be asked for on every new build.
 */
export interface Keychain {
  read(item: Omit<KeychainItem, "account"> & { account?: string }): Promise<KeychainRead>
  /** Adds the item, or replaces its value. A failure never carries the value. */
  write(item: KeychainItem, value: string): Promise<void>
  /** False when there was no item. */
  delete(item: KeychainItem): Promise<boolean>
}

/** What the addon read: it says no item as null, or undefined for a store without one. */
export function passwordRead(password: string | null | undefined): KeychainRead {
  return password === null || password === undefined ? { kind: "missing" } : { kind: "found", value: password }
}

/**
 * The keychain asked from this process, through `@napi-rs/keyring`, off the
 * event loop. A prompt from macOS keeps the read waiting until the person
 * answers, without holding up anything else. The host hands in
 * `heavy.keyring`, so the addon loads with the first keychain call.
 *
 * `persistent` pins Linux to the Secret Service: left to itself the addon
 * falls back to the kernel's keyring, which forgets everything at a reboot.
 * A key that must outlive the machine's uptime (a wrapping key) can't be
 * kept there; without a Secret Service it is unavailable instead.
 */
export function processKeychain(keyring: () => Promise<typeof Keyring>, { persistent = false }: { persistent?: boolean } = {}): Keychain {
  const options: Keyring.EntryOptions | undefined = persistent ? { linux: { store: "secret-service" } } : undefined
  return {
    async read(item) {
      try {
        const { AsyncEntry, findCredentialsAsync } = await keyring()
        if (item.account === undefined) {
          const [first] = await findCredentialsAsync(item.service)
          return passwordRead(first?.password)
        }
        return passwordRead(await new AsyncEntry(item.service, item.account, options).getPassword())
      } catch (error) {
        return { kind: "failed", reason: error instanceof Error ? error.message : String(error) }
      }
    },
    async write(item, value) {
      const { AsyncEntry } = await keyring()
      try {
        await new AsyncEntry(item.service, item.account, options).setPassword(value)
      } catch (error) {
        throw new Error(`Couldn't save "${item.service}" to the keychain`, { cause: error })
      }
    },
    async delete(item) {
      const { AsyncEntry } = await keyring()
      return new AsyncEntry(item.service, item.account, options).deleteCredential()
    },
  }
}

const SECURITY = "security"
/** `errSecItemNotFound`, as `security`'s exit status. */
const NOT_FOUND = 44
const ExitSchema = z.lazy(() => z.object({ code: z.number() }))
/** What a failed `security` said: its status, or that its timeout killed it. Never its output, which can hold the value. */
export const SecurityFailureSchema = z.lazy(() => z.object({ code: z.number().optional().catch(undefined), killed: z.boolean().optional().catch(undefined) }).catch({}))
export type SecurityFailure = z.infer<typeof SecurityFailureSchema>
const run = hostCommand
/**
 * How long a secret's read may take. `-g` asks the person when the item doesn't trust `security`, and an unanswered
 * ask (or a locked keychain) kept `security` waiting forever: the background read of Claude's limits it was under
 * stayed open, the job never ran again, and every later hold of the host's thread named it. Two minutes is long
 * enough to answer the ask; past it the read is unavailable.
 */
export const SECRET_READ_TIMEOUT_MS = 120_000

/**
 * The value in `security find-generic-password -g`'s report: `password:
 * "…"` for plain printable text, `password: 0x<hex>  "…"` for anything else.
 * `-w` prints the second kind as bare hex, which can't be told from a value
 * that is hex.
 */
export function securityValue(report: string): string | null {
  const hex = /^password: 0x([0-9A-Fa-f]*)/m.exec(report)
  if (hex) return Buffer.from(hex[1], "hex").toString("utf8")
  const plain = /^password: "(.*)"$/m.exec(report)
  return plain ? plain[1] : null
}

/** A word in a `security -i` command, quoted as its reader splits them. */
function securityWord(text: string): string {
  if (/[\n\r\0]/.test(text)) throw new Error("A keychain service or account name is one line")
  return `"${text.replace(/[\\"]/g, (character) => `\\${character}`)}"`
}

/**
 * Runs one `security -i` command given on stdin, so the value never sits in
 * an argument list another process can read. Its output and errors are
 * dropped: `security` echoes a failed command, value and all.
 */
function securityCommand(command: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = hostSpawn(SECURITY, ["-i"], { stdio: ["pipe", "ignore", "ignore"] })
    child.once("error", reject)
    child.once("close", (code) => resolve(code ?? 1))
    // A `security` that exits before reading closes the pipe; its status says what happened.
    endChildInput(child, `${command}\n`)
  })
}

/**
 * The longest command `security -i` reads whole. Past it, it saves the line cut short and exits 1: measured
 * 2026-10-19, a 2,050-byte value (4,100 hex characters) was stored as 4,028 characters of garbage, and Claude Code's
 * sign-in written that way read as signed out. Claude Code's own writer uses the same limit.
 */
const INTERACTIVE_LIMIT = 4032

/** `security` run with `args`, its output dropped, for its exit status alone. */
function securityStatus(args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = hostSpawn(SECURITY, args, { stdio: ["ignore", "ignore", "ignore"] })
    child.once("error", reject)
    child.once("close", (code) => resolve(code ?? 1))
  })
}

/** A failed read: 36 is a locked keychain no dialog may unlock. */
export function securityReadFailure({ code, killed }: SecurityFailure): KeychainRead {
  if (code === NOT_FOUND) return { kind: "missing" }
  const unavailable = code === undefined ? killed === true : code === 36
  return { kind: "failed", reason: code !== undefined ? `security exited ${code}` : unavailable ? "it timed out" : "security didn't run", ...unavailable && { unavailable } }
}

/** The keychain asked as `security`, for items a harness made that way. */
export function securityKeychain(): Keychain {
  const keychain: Keychain = {
    async read(item) {
      try {
        const { stderr } = await run(SECURITY, [
          "find-generic-password",
          "-s",
          item.service,
          ...(item.account === undefined ? [] : ["-a", item.account]),
          "-g",
        ], { timeout: SECRET_READ_TIMEOUT_MS })
        const value = securityValue(stderr)
        return value === null ? { kind: "failed", reason: "security's report had no password" } : { kind: "found", value }
      } catch (error) {
        return securityReadFailure(SecurityFailureSchema.parse(error))
      }
    },
    async write(item, value) {
      const hex = Buffer.from(value, "utf8").toString("hex")
      const command = `add-generic-password -U -s ${securityWord(item.service)} -a ${securityWord(item.account)} -X ${hex}`
      // Past what `security -i` reads whole, the value goes as an argument, as Claude Code writes its own: on this
      // Mac's process list for the moment `security` runs, rather than saved cut short.
      const status = await (command.length <= INTERACTIVE_LIMIT
        ? securityCommand(command)
        : securityStatus(["add-generic-password", "-U", "-s", item.service, "-a", item.account, "-X", hex])
      ).catch(() => -1)
      if (status !== 0) throw new Error(`Couldn't save "${item.service}" to the keychain (security exited ${status})`)
      // What a harness reads next is what was saved; a write is done only once it reads back whole.
      const saved = await keychain.read(item)
      if (saved.kind !== "found" || saved.value !== value)
        throw new Error(`"${item.service}" didn't read back from the keychain as it was saved`)
    },
    async delete(item) {
      try {
        await run(SECURITY, ["delete-generic-password", "-s", item.service, "-a", item.account])
        return true
      } catch (error) {
        const exit = ExitSchema.safeParse(error)
        if (exit.success && exit.data.code === NOT_FOUND) return false
        throw new Error(`Couldn't remove "${item.service}" from the keychain${exit.success ? ` (security exited ${exit.data.code})` : ""}`, { cause: error })
      }
    },
  }
  return keychain
}
