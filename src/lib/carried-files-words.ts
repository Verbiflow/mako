import type { CarriedFilesView, CarriedFileView } from "@mako/host/contracts/cloud-carried-files"
import { localWords } from "@mako/protocol/computer-words"

/**
 * A project's carried files in Mako Cloud, in the words Settings › Projects & Git and a Thread's first move say them
 * (`project-app.tsx`, `run-place-choice.tsx`): whether they're copied, where each one stands, and the question asked
 * once per project. Apart from the components, so `test-carried-files-words.ts` checks them without a window.
 */

const plural = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`

/** "a, b and c". */
export function listed(entries: readonly string[], joiner = "and"): string {
  if (entries.length <= 1) return entries.join("")
  return `${entries.slice(0, -1).join(", ")} ${joiner} ${entries.at(-1)}`
}

/** How long ago `at` was, from `now`: "just now", "5 min ago", "3 hours ago", "2 days ago". */
export function ago(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${plural(hours, "hour")} ago`
  return `${plural(Math.round(hours / 24), "day")} ago`
}

/** Where one copied file stands: kept here by the person, waiting for the next move, changed since, or in the cloud. */
export function carriedFileState(file: CarriedFileView, now = Date.now()): string {
  if (file.kept) return localWords("Kept on this Mac")
  if (!file.cloud) return "Goes with the next move"
  if (!file.cloud.current) return "Changed here · goes with the next move"
  return `In the cloud · ${ago(Date.parse(file.cloud.savedAt), now)}`
}

/** A part's or a question's words: what it says first, then why. */
export interface CarriedWords {
  title: string
  detail: string
}

/** The move's question: its words and its two answers. */
export interface CarriedQuestion extends CarriedWords {
  decline: string
  accept: string
}

/** A project whose files aren't copied: not asked yet or kept here, and what copying them would mean. */
export function carriedOffWords(view: CarriedFilesView): CarriedWords {
  const paths = view.files.map((file) => file.path)
  const them = paths.length === 1 ? "it" : "them"
  return {
    title: view.decision === "declined" ? localWords("Kept on this Mac") : "Not copied yet",
    detail: paths.length
      ? `Git leaves out ${listed(paths)}, so a Thread moved to the cloud starts without ${them}. Mako can keep an encrypted copy in your account and give ${them} to each cloud Thread of this project as it starts. Agents never see the values.`
      : "The main folder has none of the files the recipe carries yet.",
  }
}

/** The project a Thread's move asks about: once, while the person hasn't said, for a project the cloud runs with files to carry. */
export function carriedFilesToAsk(view: CarriedFilesView | undefined): CarriedFilesView | undefined {
  return view && view.decision === "unasked" && view.repository !== null && view.files.length > 0 ? view : undefined
}

/** The move's question, naming the files Git leaves out. */
export function carriedQuestionWords(paths: readonly string[]): CarriedQuestion {
  const named = paths.length > 3 ? `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more` : paths.length > 1 ? `${paths.slice(0, -1).join(", ")} and ${paths.at(-1)}` : (paths[0] ?? "")
  const one = paths.length === 1
  return {
    title: `Copy ${one ? "this file" : "these files"} to the cloud too?`,
    detail: `Git leaves out ${named}, so ${one ? "it doesn’t" : "they don’t"} go with the worktree. Mako can keep an encrypted copy in your account and give ${one ? "it" : "them"} to this project’s cloud Threads. Agents never see the values. Asked once; change it in Settings › Projects & Git.`,
    decline: `Move without ${one ? "it" : "them"}`,
    accept: "Copy and move",
  }
}
