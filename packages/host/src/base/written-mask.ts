import { hostStopping } from "./host-scope.js"

/*
 * What a host writes beside its records with the person's variables masked (`HeldRedaction.maskText`, each value the
 * same length in bytes as its mask): a launch's native stream (`~/.mako/records/streams`), the native records no
 * decoder reads, and the host log. The record store masks a stream again as it captures it, but the loose file stays on
 * disk until it's pruned, and an agent that echoes a value it was given would otherwise leave it there in plain text.
 * Each host names its own held values (`HostStopping.masked`), so work it owns masks with them; outside any host, or in
 * one that holds none, text is written as it was given.
 */

/** `text` with every value the owning host holds masked, the same length in bytes; `text` itself when nothing is found. */
export function maskWritten(text: string): string {
  const masked = hostStopping()?.masked
  return masked ? masked(text) : text
}

export type WrittenMask = object | "unmasked"

/** A custom mask without a version cannot certify an older projection. */
export function writtenMaskVersion(): WrittenMask | undefined {
  const host = hostStopping()
  return host?.masked ? host.maskVersion?.() : "unmasked"
}
