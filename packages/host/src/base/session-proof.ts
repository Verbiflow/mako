import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { errorMessage, type FailureBoundary } from "../contracts/error-message.js"
import { hostWarn } from "./host-log.js"

const KEY_BYTES = 32
/** Says what the bytes are for, so a proof is never a MAC of anything else under the key. */
const PURPOSE = "mako-session-proof/1\n"

/** Where a user's hosts keep the key their Sessions' proofs are made under: one key, so any profile's host reads them. */
export function sessionProofKeyFile(userRoot: string): string {
  return join(userRoot, "session-proof.key")
}

/**
 * A Session's proof (`MAKO_SESSION_PROOF`): HMAC-SHA256 of its ID under a key only this user's hosts hold, set on its
 * agent's process beside `MAKO_SESSION_ID`. A command that names a Session and carries its proof was started by that
 * Session's agent; one that names it without is a claim anyone on the socket can make, which the host marks unverified
 * and refuses what only a lead may do (`callers.ts`). The key is a file of the person's (0600): a process running as
 * them at full access can read it, as it can act as the person anyway; below full access it's one more thing an agent
 * would have to reach past its harness's reviewer for, and on a Mac the socket's peer check holds it besides.
 */
export class SessionProofs {
  readonly #file: string
  #key: Buffer | null | undefined

  constructor(file: string) {
    this.#file = file
  }

  /** The proof for `session`; undefined where no key can be kept, and the Session's agent then goes without. */
  prove(session: string): string | undefined {
    const key = this.#read()
    return key ? createHmac("sha256", key).update(PURPOSE).update(session).digest("base64url") : undefined
  }

  /** Whether `proof` is `session`'s, in constant time. */
  verify(session: string, proof: string | undefined): boolean {
    if (!proof) return false
    const expected = this.prove(session)
    if (!expected || expected.length !== proof.length) return false
    return timingSafeEqual(Buffer.from(expected), Buffer.from(proof))
  }

  #read(): Buffer | null {
    if (this.#key !== undefined) return this.#key
    try {
      const kept = readFileSync(this.#file)
      if (kept.length === KEY_BYTES) return (this.#key = kept)
    } catch (error) {
      if (!coded(error, "ENOENT")) return this.#unkept({ error })
    }
    // Made once, and only where none is: a second host racing to make one reads the first's (`wx`).
    const key = randomBytes(KEY_BYTES)
    try {
      writeFileSync(this.#file, key, { flag: "wx", mode: 0o600 })
      return (this.#key = key)
    } catch (error) {
      if (!coded(error, "EEXIST")) return this.#unkept({ error })
    }
    try {
      const kept = readFileSync(this.#file)
      if (kept.length === KEY_BYTES) return (this.#key = kept)
      // A key cut short is no key: replaced whole, so every reader sees one key or the other.
      const staged = `${this.#file}.${process.pid}`
      writeFileSync(staged, key, { mode: 0o600 })
      renameSync(staged, this.#file)
      return (this.#key = key)
    } catch (error) {
      return this.#unkept({ error })
    }
  }

  #unkept(failure: FailureBoundary): null {
    hostWarn("calls", "no key for Sessions' proofs; every command naming a Session is unverified", { error: errorMessage(failure) })
    return (this.#key = null)
  }
}

/** Whether a file call failed with `code`. */
function coded(error: FailureBoundary["error"], code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}
