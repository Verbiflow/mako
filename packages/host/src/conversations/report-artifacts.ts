import type { Artifact } from "../contracts/agents.js"

/** The report states the hash. It says nothing about access to a copy on this host. */
export function reportedArtifacts(artifacts: readonly Artifact[]): string[] {
  const lines = artifacts.map(({ kind, ref, label, sha256 }) =>
    `${kind}: ${ref}${label ? ` (${label})` : ""}${sha256 ? ` · reported SHA-256 ${sha256}` : ""}`)
  if (artifacts.some(item => item.sha256))
    lines.unshift("Paths refer to the reporting host. Verify the bytes before use.")
  return lines
}

/** Keep a reported hash whole even when saved evidence takes the head or a regular read takes the tail. */
export function readWithArtifacts(body: string, artifacts: readonly Artifact[], limit: number, saved: boolean) {
  const lines = reportedArtifacts(artifacts)
  const full = [body, ...lines].join("\n")
  if (full.length <= limit) return { text: full, truncated: false }
  const clip = (text: string, room: number) => saved ? text.slice(0, room) : text.slice(-room)
  if (!artifacts.length) return { text: clip(full, limit), truncated: true }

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
  return { text: `${clip(body, limit - evidence.length - 1)}\n${evidence}`, truncated: true }
}
