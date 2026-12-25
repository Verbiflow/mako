// What CI's workflows start Node on without npm, and the inline Node they run.
export interface InlineNode {
  file: string
  line: string
  block: string
}
export function workflowEntries(): { entries: Map<string, string[]>; inline: InlineNode[] }
export const NOT_TESTS: Map<string, string>
export function firstImportsGuard(path: string): boolean
export function startsAProcess(block: string): boolean
