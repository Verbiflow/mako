import type { InstructionBlock } from "../contracts/mako-layer.js"
import type { ProjectNotice } from "./project-peers.js"
import type { Resident } from "./live-runtime.js"
import { noteLineMark } from "../base/control-launch.js"
import type { ConversationControl, NoteHeard } from "../contracts/conversation-control.js"

/**
 * The lines of Mako's note on a prompt (`controlNote`). `standing` holds what
 * stays true for the binding's process, each line under a name of its own, so
 * a changed line replaces the one before it; a line that doesn't apply is
 * left out or undefined. `notices` are events, each said once, on the prompt
 * after it happened.
 */
export interface ControlInstructions {
  standing: Readonly<Record<string, string | undefined>>
  notices: readonly string[]
  projectNotice?: ProjectNotice
  /** Exact blocks supplied by the native slot of a fresh launch. */
  opening?: ReadonlyMap<string, string>
  /** A driver with a per-turn native channel owns the cadence of these blocks. */
  turnInstructions?: readonly InstructionBlock[]
}

/**
 * The standing lines a binding's process last heard, under the start of that process (`Resident.bindingGenerations`),
 * each by its fingerprint (`noteLineMark`).
 */
export interface ControlSaid {
  bindingId: string
  generation: number
  /** The native session it went into, when the binding had named one. */
  nativeId?: string
  scope?: string
  lines: ReadonlyMap<string, string>
  /** Only this process remembers recent reminders. A resumed transcript gets fresh detail even when it retains the rules. */
  reminders?: ReadonlySet<string>
}

/** The last prompt's reminder marks and the ones being prepared. Neither set enters the journal. */
export interface ReminderCadence {
  heard?: ReadonlySet<string>
  next: Set<string>
}

/** The standing lines a prompt carries, and what its process will have heard once it does. */
interface StandingNote {
  lines: string[]
  said: ControlSaid
}

/** Ahead of standing lines that changed since the process last heard them. */
export const CHANGED_LINE = "Changed since Mako's earlier note in this session:"
/** Ahead of the whole note again when a line it heard no longer applies. */
export const REPLACED_LINE = "This replaces Mako's earlier notes in this session; what they said and this doesn't no longer applies."

/**
 * What a prompt carries of the standing lines: all of them for a transcript
 * that holds none, but for those its harness holds beside it (`opening`), then only the lines that changed, nothing when none did,
 * and all of them again when a line goes, except for a skills list we can explicitly clear. `said` is what
 * the transcript holds (`heardBy`), or nothing.
 */
export function standingLines(
  said: ControlSaid | undefined,
  at: Omit<ControlSaid, "lines">,
  standing: ControlInstructions["standing"],
  opening?: ControlInstructions["opening"]
): StandingNote {
  // Keep the stable instruction prefix together. Endpoints and ports change even across otherwise identical sessions.
  const { control, environment, ...instructions } = standing
  const now = new Map(Object.entries({ ...instructions, control, environment }).filter((entry): entry is [string, string] => entry[1] !== undefined))
  const marks = new Map<string, string>()
  const changed: string[] = []
  const heard = said?.lines
  for (const [key, line] of now) {
    const mark = noteLineMark(line)
    marks.set(key, mark)
    if ((heard ?? opening)?.get(key) !== mark) changed.push(line)
  }
  const next: ControlSaid = { ...at, lines: marks }
  for (const key of (heard ?? opening)?.keys() ?? []) {
    if (now.has(key)) continue
    if (key !== "skills") return { lines: [REPLACED_LINE, ...now.values()], said: next }
    const cleared = "Mako's earlier list of additional skills no longer applies."
    changed.push(now.has("delivery") ? cleared : cleared + " Use skill list for the current skills.")
  }
  return { lines: heard && changed.length ? [CHANGED_LINE, ...changed] : changed, said: next }
}

/** Where a prompt goes: the binding, the start of its process, its native session and the folder it works in. */
interface NoteTarget {
  bindingId: string
  generation: number
  nativeId: string | undefined
  cwd: string
  scope?: string
}

/** Process generations fence writes. A relaunch can read the journal only within the same execution context. */
export function noteTarget(resident: Resident, control: ConversationControl, owner: number | undefined): NoteTarget {
  const bindingId = control.activeBindingId
  const binding = control.bindings.find(item => item.id === bindingId)
  const { id, harness, cwd, nativeId, executionContext } = resident.snapshot.session
  const account = executionContext?.account
  const store = executionContext?.store
  const identity = executionContext?.identity
  const scope = noteLineMark(JSON.stringify([
    "note-v2", id, harness, cwd, owner,
    account?.kind === "configured" ? account.name : binding?.account,
    store?.kind === "located" ? store.path : undefined,
    identity?.kind === "reported" ? [identity.backend, identity.principal] : undefined,
  ]))
  return { bindingId, generation: resident.bindingGenerations.get(bindingId) ?? 0, nativeId: binding?.nativeId ?? nativeId, cwd, scope }
}

/**
 * What the transcript a prompt goes into already holds of Mako's note. The
 * process's own record while the same start of the same binding runs; else
 * what the journal keeps (`ConversationControl.noteHeard`) for the same
 * binding, native session and folder, once the model answered a prompt that
 * carried it. A new native session, another binding (a harness switch), a
 * moved folder, or a compaction or rewind since (which clears it) holds none.
 */
export function heardBy(said: ControlSaid | undefined, kept: ConversationControl["noteHeard"], at: NoteTarget): ControlSaid | undefined {
  const sameSession = said?.nativeId === at.nativeId
  if (said?.bindingId === at.bindingId && said.generation === at.generation && said.scope === at.scope && sameSession) return said
  if (!kept || kept.slot || !keptFor(kept, at)) return undefined
  return { ...at, lines: new Map(Object.entries(kept.lines)) }
}

/** Whether what the journal keeps is of this very binding, native session, folder and execution context. */
function keptFor(kept: NoteHeard, at: NoteTarget): boolean {
  return kept.scope === at.scope && at.nativeId !== undefined && kept.bindingId === at.bindingId && kept.nativeId === at.nativeId && kept.cwd === at.cwd
}

/** What a compacted session still holds in its harness's own slot (`NoteHeard.slot`), or nothing known. */
export function slotHeld(kept: ConversationControl["noteHeard"], at: NoteTarget): ReadonlyMap<string, string> | undefined {
  return kept?.slot && keptFor(kept, at) ? new Map(Object.entries(kept.lines)) : undefined
}

/** What the journal keeps once the model answered a prompt that carried `said`. */
export function noteHeard(said: ControlSaid, nativeId: string, cwd: string): NoteHeard {
  return { bindingId: said.bindingId, nativeId, cwd, scope: said.scope, lines: Object.fromEntries(said.lines) }
}

/** Whether the journal already keeps exactly this. */
export function sameNoteHeard(a: NoteHeard | undefined, b: NoteHeard): boolean {
  if (!a || a.slot !== b.slot || a.scope !== b.scope || a.bindingId !== b.bindingId || a.nativeId !== b.nativeId || a.cwd !== b.cwd) return false
  const keys = Object.keys(b.lines)
  return keys.length === Object.keys(a.lines).length && keys.every((key) => a.lines[key] === b.lines[key])
}
