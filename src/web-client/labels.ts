import { defaultHarness, harnessOrder } from "@mako/host/contracts/harness-defaults"
import { harnessFaces } from "@/dev/harness-faces"
import { webPreference } from "./account-preferences"

/** A harness's name as Mako shows it everywhere ("Claude Code"), from the harness definitions. */
export function webHarnessLabel(harness: string): string {
  return harnessFaces.find((face) => face.provider === harness)?.displayName ?? harness
}

/** Every harness, in Mako's order. */
export const WEB_HARNESSES: readonly string[] = harnessFaces.map((face) => face.provider)

/**
 * The harness to start on when nobody named one: the first `available` in the person's harness order, or the first in
 * that order where it isn't known which are signed in.
 */
export function webDefaultHarness(available?: readonly string[]): string {
  return defaultHarness(harnessOrder(webPreference("harnessOrder") ?? [], WEB_HARNESSES), available) ?? WEB_HARNESSES[0]!
}
