/**
 * What the right rail's tabs say (`SideTab`, `side-readings.tsx`): Changes' and Control's readings (Agents' is
 * `agentsRowWords`), the words for a tab's accessible name, and where an arrow key takes focus along the bar.
 */

/** A tab's reading: its words (said in the tab's name), the count it shows (none: a dot), and whether it's the attention hue. */
export interface TabReadingWords {
  words: string
  count?: string
  attention?: boolean
  /** Something running now: the dot in the positive hue. */
  live?: boolean
}

/** A tab's accessible name: its label, then what its reading stands for ("Overview, 2 need you"). */
export function tabName(label: string, words: string | undefined): string {
  return words ? `${label}, ${words}` : label
}

/** Changes: how many files the working tree has changed, quietly; none, no reading. */
export function changesReading(files: number): TabReadingWords | undefined {
  return files ? { words: `${files} ${files === 1 ? "file" : "files"} changed`, count: String(files) } : undefined
}

/** Control: a dot while the conversation on screen drives a browser tab or a window. */
export function controlReading(active: boolean): TabReadingWords | undefined {
  return active ? { words: "Live", live: true } : undefined
}

/** Where `key` takes focus from the tab at `index` of `count` (the ARIA tabs pattern): ←/→ wrapping, Home and End. */
export function tabAfter(key: string, index: number, count: number): number | undefined {
  if (count === 0) return undefined
  switch (key) {
    case "Home":
      return 0
    case "End":
      return count - 1
    case "ArrowRight":
      return (index + 1) % count
    case "ArrowLeft":
      return (index - 1 + count) % count
    default:
      return undefined
  }
}
