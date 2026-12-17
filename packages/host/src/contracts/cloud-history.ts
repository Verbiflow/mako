/** A window can follow only handles issued by its own search. */
export type CloudHistoryRequest =
  | { kind: "start"; folder?: string }
  | { kind: "more"; cursor: string }
  | { kind: "fins"; id: string }
  | { kind: "open"; id: string; cached?: string }
  | { kind: "earlier"; id: string; cursor: string }
  | { kind: "close" }

export interface HistoryRow {
  id: string
  session: string
  activity: number
  harness: string
  owner: string
  title?: string
  project?: string
}

export type HistoryLine = { type: "user" | "text"; text: string }
export type CloudHistoryAnswer =
  | { kind: "list"; rows: HistoryRow[]; partial: boolean; next?: string }
  | { kind: "page"; lines: HistoryLine[]; version: string; earlier: boolean }
  | { kind: "current" }
  | { kind: "unavailable" | "changed" | "unknown-project" }
