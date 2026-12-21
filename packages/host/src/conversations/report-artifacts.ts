import type { Artifact } from "../contracts/agents.js"

/** The report states the hash. It says nothing about access to a copy on this host. */
export function reportedArtifacts(artifacts: readonly Artifact[]): string[] {
  const lines = artifacts.map(({ kind, ref, label, sha256 }) =>
    `${kind}: ${ref}${label ? ` (${label})` : ""}${sha256 ? ` · reported SHA-256 ${sha256}` : ""}`)
  if (artifacts.some(item => item.sha256))
    lines.unshift("Paths refer to the reporting host. Verify the bytes before use.")
  return lines
}

/** Says what a cut left out and how to read it: a lead that takes a cut text for the whole one misses what matters. */
const cutNote = (left: number) => `[${left} characters cut here. A larger maxChars, up to 64000, reads them.]`

/**
 * `text` within `room`, cut at a line where one is near, and said to be cut. A report opens with its result, so its
 * `start` is kept; a transcript's last words are the newest, so its `end` is.
 */
function clip(text: string, room: number, keep: "start" | "end"): string {
  if (text.length <= room) return text
  const kept = room - cutNote(text.length).length - 1
  if (kept < room / 2) return keep === "start" ? text.slice(0, room) : text.slice(-room)
  if (keep === "start") {
    const line = text.lastIndexOf("\n", kept)
    const at = line > kept * 0.8 ? line : kept
    return `${text.slice(0, at)}\n${cutNote(text.length - at)}`
  }
  const from = text.length - kept
  const line = text.indexOf("\n", from) + 1
  const at = line && line - from < kept * 0.2 ? line : from
  return `${cutNote(at)}\n${text.slice(at)}`
}

/** Keeps a reported hash whole, whichever part of a long report or transcript is kept beside it. */
export function readWithArtifacts(body: string, artifacts: readonly Artifact[], limit: number, keep: "start" | "end") {
  const lines = reportedArtifacts(artifacts)
  const full = [body, ...lines].join("\n")
  if (full.length <= limit) return { text: full, truncated: false }
  if (!artifacts.length) return { text: clip(full, limit, keep), truncated: true }

  // Leave room for the report itself. Never join a clipped path or label to a different file's hash.
  const budget = limit - Math.min(512, Math.floor(limit / 3))
  let evidence = lines.join("\n")
  if (evidence.length > budget) {
    const hashes = artifacts.flatMap(({ sha256 }, index) => sha256 ? [`#${index + 1} reported SHA-256 ${sha256}`] : [])
    evidence = limit < 64_000 ? "Refs omitted. Increase maxChars." : "Refs exceed the read limit."
    for (const hash of hashes) {
      if (evidence.length + 1 + hash.length > budget) break
      evidence += `\n${hash}`
    }
  }
  return { text: `${clip(body, limit - evidence.length - 1, keep)}\n${evidence}`, truncated: true }
}
