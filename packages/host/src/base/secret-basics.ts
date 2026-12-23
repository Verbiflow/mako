import { createHash } from "node:crypto"

/**
 * What a reader of the secret store needs without the store itself (`secrets.ts`): its errors and a data key's public
 * id. Electron's main process opens the data key (`data-key.ts`) and names these errors before its first window; the
 * store, with the grants and leases it seals records to (`@mako/protocol/borrow`), loads in the host.
 */

/**
 * A secret is saved but this host can't open it. `unavailable`: the keychain
 * doesn't answer (locked, or no login keychain). `unreadable`: it answered,
 * but the record was sealed under another key, or was changed.
 */
export class SecretLocked extends Error {
  readonly reason: "unavailable" | "unreadable"
  constructor(reason: "unavailable" | "unreadable") {
    super(
      reason === "unavailable"
        ? "The keychain that opens this secret is unavailable"
        : "This secret can't be opened with this keychain"
    )
    this.name = "SecretLocked"
    this.reason = reason
  }
}

export class SecretUnavailable extends Error {
  constructor() {
    super(
      "Nothing can be kept securely on this host: the keychain is unavailable"
    )
    this.name = "SecretUnavailable"
  }
}

/** A public identifier for a random 256-bit data key, never its value. */
export function keyId(key: Buffer): string {
  return createHash("sha256").update("mako-data-key\0").update(key).digest("base64url")
}

/** A rotation's records couldn't be staged: nothing was published and no record changed. */
export class RotationNotStaged extends Error {
  constructor(cause: unknown) {
    super(`The store's records couldn't be staged for rotation: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
    this.name = "RotationNotStaged"
  }
}
