import { hostCommand } from "./host-command.js"

/** A process's parent and its group, as `ps` lists them. */
export interface ProcessRow {
  ppid: number
  pgid: number
}

/** This user's processes, with their parent and their group. */
export async function processTable(signal?: AbortSignal): Promise<Map<number, ProcessRow>> {
  const { stdout } = await hostCommand("/bin/ps", ["-x", "-o", "pid=,ppid=,pgid="], { maxBuffer: 16 * 1024 * 1024, timeout: 5_000, ...(signal && { signal }) })
  const table = new Map<number, ProcessRow>()
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)/.exec(line)
    if (match) table.set(Number(match[1]), { ppid: Number(match[2]), pgid: Number(match[3]) })
  }
  return table
}

/** `pid`, its ancestors and their process groups' leaders, each once. */
export function lineageOf(pid: number, table: ReadonlyMap<number, ProcessRow>): number[] {
  const lineage: number[] = []
  const visit = (start: number) => {
    for (let at: number | undefined = start; at && at > 1 && !lineage.includes(at); at = table.get(at)?.ppid) {
      lineage.push(at)
      const row = table.get(at)
      if (!row) return
      if (row.pgid !== at && row.pgid > 1) visit(row.pgid)
    }
  }
  visit(pid)
  return lineage
}
