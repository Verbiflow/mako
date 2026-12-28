import { z } from "zod"
import { localWords } from "@mako/protocol/computer-words"

/**
 * `mako:place-harnesses`: one device's harnesses as a new Thread started there from another of the person's devices
 * is offered them (docs/device-network.md): which are installed there and signed in, the models each lists there and
 * the accounts it runs on there. Read from that device's host, never this one's, so a chip that offers a model
 * offers one the device runs.
 */
const PlaceHarnessSchema = z.lazy(() => z.object({
  harness: z.string(),
  /** Its CLI is on that device. */
  installed: z.boolean(),
  /** Mako can install it there (`mako:harnesses-act` install), as Settings › Harnesses does. */
  installable: z.boolean(),
  /** An install under way there. */
  installing: z.boolean(),
  /** Installed and not refused there for sign-in: a Thread can start on it there. */
  ready: z.boolean(),
  /** Why it isn't ready, in the harness's words, when it's installed and isn't. */
  why: z.string().optional(),
  /**
   * Its own sign-in runs there at another device's ask (`mako:place-sign-in`): the page and any code come back to the
   * device that asked. Absent from a device before it, which then offers no sign-in from elsewhere.
   */
  signIn: z.boolean().optional(),
  /**
   * It resumes a session in a folder other than the one it was written in (`live.resume.elsewhere`): what a Thread moved
   * here needs, since its worktree here isn't at the folder it had. Absent from a device before moves weighed it.
   */
  elsewhere: z.boolean().optional(),
  models: z.array(z.object({ id: z.string(), label: z.string() })),
  defaultModel: z.string().optional(),
  /** Its accounts there; `active` is the one a new Thread starts on. */
  accounts: z.array(z.object({
    name: z.string(),
    portableIdentity: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    label: z.string(),
    active: z.boolean(),
    /** Its login is gone or expired there: it runs nothing until it's signed in again. Absent from a device before it. */
    signedOut: z.literal(true).optional(),
  })),
}))
export type PlaceHarness = z.infer<typeof PlaceHarnessSchema>

export const PlaceHarnessesSchema = z.lazy(() => z.object({ harnesses: z.array(PlaceHarnessSchema) }))
export type PlaceHarnesses = z.infer<typeof PlaceHarnessesSchema>

/**
 * What keeps a new Thread on `harness` from starting on a device, said before the send with the one action that fixes
 * it: installing it there, signing it in there from here (its own sign-in, run there, its page opened here), or else
 * switching to the nearest harness in the person's order that's ready there, or else starting it on this Mac.
 */
export type PlaceHarnessBlock =
  | { kind: "defaults"; choice: "model" | "account"; harness: string; line: string }
  | { kind: "install"; harness: string; line: string }
  | { kind: "sign-in"; harness: string; line: string }
  | { kind: "switch"; harness: string; line: string; instead: string }
  | { kind: "here"; harness: string; line: string }

/** The nearest harness to `harness` in `order` that's ready on the device, or undefined when none is. */
function nearestPlaceHarness(catalog: PlaceHarnesses, order: readonly string[], harness: string): string | undefined {
  const ready = new Set(catalog.harnesses.filter((each) => each.ready).map((each) => each.harness))
  return [...order, ...catalog.harnesses.map((each) => each.harness)].find((each) => each !== harness && ready.has(each))
}

/** The block for `harness` on the device named `device`, or undefined while it can start there. */
export function placeHarnessBlock(catalog: PlaceHarnesses, harness: string, order: readonly string[], label: (harness: string) => string, device: string, chosen?: { model?: string; account?: string }): PlaceHarnessBlock | undefined {
  const there = catalog.harnesses.find((each) => each.harness === harness)
  if (there?.ready) {
    if (chosen?.model !== undefined && !there.models.some((model) => model.id === chosen.model))
      return { kind: "defaults", choice: "model", harness, line: `Choose another model on ${device}` }
    if (chosen?.account !== undefined && !there.accounts.some((account) => account.name === chosen.account && !account.signedOut))
      return { kind: "defaults", choice: "account", harness, line: `Choose another account on ${device}` }
    return undefined
  }
  const installed = there?.installed === true
  const line = installed ? `${label(harness)} isn't signed in on ${device}` : `${label(harness)} isn't installed on ${device}`
  if (!installed && there && (there.installable || there.installing)) return { kind: "install", harness, line }
  if (installed && there?.signIn === true) return { kind: "sign-in", harness, line }
  const instead = nearestPlaceHarness(catalog, order, harness)
  return instead ? { kind: "switch", harness, line, instead } : { kind: "here", harness, line }
}

/** The words a send held for a device's harness leaves, and its one action's label. */
interface PlaceHarnessWords {
  line: string
  action: string
}

/** The words a send held for a device's harness leaves, beside its one action. */
export function placeHarnessWords(block: PlaceHarnessBlock, label: (harness: string) => string, device: string): PlaceHarnessWords {
  if (block.kind === "defaults") return { line: `${block.line}.`, action: `Use default ${block.choice}` }
  const action = block.kind === "install" ? `Install on ${device}` : block.kind === "sign-in" ? `Sign in on ${device}` : block.kind === "switch" ? `Use ${label(block.instead)}` : localWords("Run on this Mac")
  return { line: `${block.line}.`, action }
}

/** What a device said of an install there (`mako:harnesses-act`'s answer), as much as an install asked from here reads. */
export const PlaceInstallAnswerSchema = z.lazy(() => z.object({ outcome: z.string().optional(), refused: z.string().optional(), why: z.string().optional() }).loose())

/** `mako:device-harness-install`: under way there, done, or refused with the device's why. */
export type PlaceInstall = { kind: "installing" } | { kind: "installed" } | { kind: "failed"; why: string }
