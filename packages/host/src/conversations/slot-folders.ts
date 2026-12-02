import type { MoveDepartureInput, MoveFollowInput } from "./move-departure.js"
import type { MoveArrivalInput, MoveReadyInput, MoveStageInput } from "./move-arrival.js"

/**
 * A Thread moved to a slot on a person's own Linux machine (`DeviceSlots`) lives in the slot's own clone, never at
 * the folder it has on the computer it came from: a slot can't make `/Users/<name>/…` (no root), and the person's
 * folders there are their own. Its agent says both (`workspace`, `folder`): the folder a move names, and where the
 * clone is. Each move call that names the device's folder is read here as the slot's (`here`), and each session opens
 * there, resumed in a folder other than its own as its harness does (`resume.elsewhere`); one whose harness doesn't
 * resume elsewhere refuses the move before the device lets the Thread go.
 *
 * Not yet: a project of several repositories, and a carry (files outside the folder, by the device's paths).
 */
/** The slot's folder as its agent said it: where the clone is, and the folder moves name for it. */
export type SlotFolder = { asked: string; path: string }

/** On a slot's host alone: each move call's folders read as the slot's own, once its agent made the clone. */
export class SlotFolders {
  readonly #current: () => SlotFolder | undefined
  readonly #settled: () => Promise<SlotFolder | undefined>
  readonly #resumesElsewhere: (harness: string) => boolean

  /**
   * `current`: the slot's folder as its agent last said; `settled`: once its agent made the clone, which a move's
   * first call waits for, undefined when it couldn't (the move then says why).
   */
  constructor(current: () => SlotFolder | undefined, settled: () => Promise<SlotFolder | undefined>, resumesElsewhere: (harness: string) => boolean) {
    this.#current = current
    this.#settled = settled
    this.#resumesElsewhere = resumesElsewhere
  }

  /** Whether this slot takes a move's carry: never while its folder isn't the device's (the carry names the device's paths). */
  takesCarry(): boolean {
    return mapping(this.#current()) === undefined
  }

  /** A folder a call names, as this slot has it: the slot's clone for the device's folder, and the same below it. */
  here(path: string): string {
    return mapping(this.#current())?.(path) ?? path
  }

  async ready(input: MoveReadyInput): Promise<MoveReadyInput> {
    const here = mapping(await this.#settled())
    if (!here) return input
    if (input.repositories?.length) throw new Error("A project of several repositories doesn't move to a machine's slot yet.")
    return { ...input, folder: here(input.folder) }
  }

  // Each call after the ready reads the folder as it stands: the ready waited for it.
  async stage(input: MoveStageInput): Promise<MoveStageInput> {
    const here = mapping(this.#current())
    return here ? { ...input, folder: here(input.folder) } : input
  }

  async arrive(input: MoveArrivalInput): Promise<MoveArrivalInput> {
    const here = mapping(this.#current())
    if (!here) return input
    if (input.others?.length) throw new Error("A project of several repositories doesn't move to a machine's slot yet.")
    if (input.carry) throw new Error("This slot takes no carry: its device sends the checkout alone.")
    const stays = input.sessions.find((session) => !this.#resumesElsewhere(session.harness))
    if (stays) throw new Error(`${stays.harness} can't resume a session in another folder, so it doesn't move to a machine's slot.`)
    return {
      ...input,
      folder: here(input.folder),
      sessions: input.sessions.map((session) => (session.open?.cwd ? { ...session, open: { ...session.open, cwd: here(session.open.cwd) } } : session)),
    }
  }

  /** The way back: the slot's checkout and records, never a carry (nothing came with it). */
  async depart(input: MoveDepartureInput): Promise<MoveDepartureInput> {
    const here = mapping(this.#current())
    if (!here) return input
    const back: MoveDepartureInput = { ...input, folder: here(input.folder) }
    delete back.carry
    return back
  }

  async follow(input: MoveFollowInput): Promise<MoveFollowInput> {
    const here = mapping(this.#current())
    return here ? { ...input, folder: here(input.folder) } : input
  }

}

/** The folder here for one a move names: the slot's clone for the device's folder, and the same below it. */
function mapping(folder: SlotFolder | undefined): ((path: string) => string) | undefined {
  if (!folder || folder.asked === folder.path) return undefined
  return (path) => {
    if (path === folder.asked) return folder.path
    return path.startsWith(`${folder.asked}/`) ? `${folder.path}${path.slice(folder.asked.length)}` : path
  }
}

/**
 * A slot's clone as the slot after it has the same: `…/slots/<id>/work/<owner>/<repository>` with this slot's own id,
 * from a lost machine's save, which named the clone of the slot that ran it. Any other folder, as it is.
 */
export function sameClone(saved: string, current: string | undefined): string {
  if (current === undefined) return saved
  const slot = /^(.*\/slots\/)s-[0-9a-f]{16}(\/work\/.+)$/
  const was = slot.exec(saved)
  const now = slot.exec(current)
  if (!was || !now || was[1] !== now[1]) return saved
  return `${current.slice(0, current.length - (now[2] ?? "").length)}${was[2] ?? ""}`
}
