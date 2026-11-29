/** One run of words in a word diff: kept, removed or added. */
export interface WordRun {
  mark: "same" | "add" | "remove"
  text: string
}

/**
 * The words of `after` against `before`, by their longest common run, each run kept, removed or added; spacing and
 * line breaks stay with the word before them. Descriptions are short (at most 741 characters), so the plain table
 * is small.
 */
export function wordDiff(before: string, after: string): WordRun[] {
  const a = before.match(/\S+\s*/g) ?? []
  const b = after.match(/\S+\s*/g) ?? []
  const same = (x: string, y: string) => x.trim() === y.trim()
  const table: number[][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => 0))
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) table[i]![j] = same(a[i]!, b[j]!) ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  const runs: WordRun[] = []
  const push = (mark: WordRun["mark"], text: string) => {
    const last = runs.at(-1)
    if (last?.mark === mark) last.text += text
    else runs.push({ mark, text })
  }
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (same(a[i]!, b[j]!)) {
      push("same", b[j]!)
      i++
      j++
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) push("remove", a[i++]!)
    else push("add", b[j++]!)
  }
  while (i < a.length) push("remove", a[i++]!)
  while (j < b.length) push("add", b[j++]!)
  return runs
}

/** "+2 words, −1": how much a word diff changes, in the card's few words. */
export function wordChange(runs: readonly WordRun[]): string {
  const count = (mark: WordRun["mark"]) => runs.filter((run) => run.mark === mark).reduce((sum, run) => sum + run.text.trim().split(/\s+/).filter(Boolean).length, 0)
  const added = count("add")
  const removed = count("remove")
  return [added ? `+${added} ${added === 1 ? "word" : "words"}` : undefined, removed ? `−${removed}` : undefined].filter(Boolean).join(", ") || "reworded"
}
