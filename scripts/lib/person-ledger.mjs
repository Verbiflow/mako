import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

/**
 * What a run left in the person's session ledger (`~/.mako/session-memory.sqlite`): the rows naming a host on `root`,
 * or on `socket`, which no test, proof or packaging run may leave there. Read-only: the person's own host has it open.
 * Packaging checks' hosts once left 424 of its 652 rows, and every host's start walked their dead roots.
 */
export function personLedgerTraces({ root, socket, home = homedir() }) {
  const path = join(home, ".mako", "session-memory.sqlite")
  if (!existsSync(path)) return []
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const hosts = db.prepare("SELECT socket, launch FROM runtime_hosts WHERE socket = ? OR instr(launch, ?) > 0").all(socket, root)
    const journals = db.prepare("SELECT conversation_id FROM conversation_journals WHERE socket = ?").all(socket)
    return [...hosts.map((row) => `runtime host ${row.socket}`), ...journals.map((row) => `conversation ${row.conversation_id}`)]
  } finally {
    db.close()
  }
}
