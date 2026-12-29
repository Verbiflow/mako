import { createHash } from "node:crypto"

/** The owner and the device holding a copy must agree about every Session and its last work. */
export function activityStamp(stamps: string[]): string {
  return createHash("sha256").update(stamps.sort().join("|")).digest("hex")
}

export function doneProof(thread: string, request: string, at: number, stamp: string): string {
  return createHash("sha256").update(JSON.stringify([thread, request, at, stamp])).digest("hex")
}
