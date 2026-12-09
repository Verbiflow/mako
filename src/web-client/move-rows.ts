import { continueTitle } from "@mako/host/contracts/cloud-continues"
import type { DeviceMoveCheck } from "@mako/host/contracts/device-move-check"
import type { PlaceHarnessBlock } from "@mako/host/contracts/place-harnesses"
import { choosable, placeLine, type Place } from "@mako/host/contracts/run-places"
import { harnessLabel } from "@/lib/harness-label"
import { comingBackWords, MOVE_WORDS, moveAway, stillOnWords } from "@/lib/move-words"
import type { PlaceRowFix } from "@/lib/place-fixes"
import type { ShownMove } from "./move-card"
import type { DevicePlace } from "./places"

/** What this page knows of a move to one device, asked of the Thread's own device as Move to… opens. */
export type DeviceCheck = { kind: "installing"; harness: string } | { kind: "said"; check: DeviceMoveCheck } | { kind: "unasked" }

/**
 * One device's row in Move to… (`MoveSheet`): the line under its name, whether it can be chosen, the check it's at
 * (`data-move-check`), and its one fix: the picker's own (`placeRowFix`) for a device that can't take a Thread now or
 * whose Mako takes no such move, Install <harness> for one it lacks, Sign in for one signed out, or Use <harness> for
 * the one ready there when the Thread's can't go on there. Undefined `check`: not yet answered, "Checking…".
 */
export interface MovePlaceRow {
  line: string | undefined
  ready: boolean
  check: string | undefined
  stopped: PlaceRowFix | undefined
  install: string | undefined
  signIn: string | undefined
  instead: string | undefined
}

export function movePlaceRow(place: DevicePlace, check: DeviceCheck | undefined, now: number, fixes: (place: Place, now: number) => PlaceRowFix): MovePlaceRow {
  const open = choosable(place)
  const block = check?.kind === "said" && check.check.kind === "harness" ? check.check.block : undefined
  const stopped = !open ? fixes(place, now) : check?.kind === "said" && check.check.kind === "update" ? fixes({ ...place, stop: { kind: "update" } }, now) : undefined
  const line = !open ? (stopped?.line ?? placeLine(place, now))
    : check === undefined ? "Checking…"
    : check.kind === "installing" ? `Installing ${harnessLabel(check.harness)} there…`
    : check.kind === "said" && check.check.kind !== "ready" ? (check.check.kind === "harness" ? harnessLine(check.check.block) : check.check.reason)
    : "Online"
  return {
    line,
    ready: open && (check?.kind === "unasked" || (check?.kind === "said" && check.check.kind === "ready")),
    check: !open ? undefined : check === undefined ? "checking" : check.kind === "said" ? check.check.kind : check.kind,
    stopped,
    install: block?.kind === "install" ? block.harness : undefined,
    signIn: block?.kind === "sign-in" ? block.harness : undefined,
    // Ready there on another harness: the Thread's next message goes on on it here, then it moves.
    instead: block?.kind === "switch" ? block.instead : undefined,
  }
}

/** A harness that keeps the Thread from a device, said on its row: "Codex isn't installed on Study." */
function harnessLine(block: PlaceHarnessBlock): string {
  return block.kind === "switch" ? `${block.line}. ${harnessLabel(block.instead)} is ready there.` : `${block.line}.`
}

/**
 * A move's strip, in a word (`MoveStrip`): where it goes, a Mac's other device by name ("Moving to build-box", "Moved
 * to build-box"), or the cloud; at its end, moved, or still on its Mac; a continue's own words while its Mac is off.
 */
export function moveStripTitle(move: ShownMove): string {
  const end = move.end
  const done = end?.kind === "done"
  const up = move.way === "cloud"
  const there = move.to?.name
  return move.continued
    ? continueTitle(end?.kind === "failed" ? "failed" : done ? "continued" : undefined)
    : end?.kind === "failed"
    ? up ? stillOnWords(moveAway(move.mac.name)) : "It stayed in the cloud"
    : end?.kind === "unsettled" ? MOVE_WORDS.cloudAnswer
    : end?.kind === "unconfirmed" ? MOVE_WORDS.unconfirmed
    : done ? (up ? (there ? `Moved to ${there}` : "Moved to the cloud") : `Back on ${move.mac.name}`)
    : up ? (there ? `${move.handOff ? "Handing off" : "Moving"} to ${there}` : move.handOff ? MOVE_WORDS.handingOff : MOVE_WORDS.moving) : comingBackWords(moveAway(move.mac.name))
}
