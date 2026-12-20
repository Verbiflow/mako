/**
 * Lineage that builds before 2026-10-18 recorded for continued sessions, read so their rows keep the title they had
 * before the handoff preamble. Nothing writes the file any more: live conversations keep their provider bindings in
 * their journals.
 */

import { readFile } from "node:fs/promises"
import type { ThreadOrigin, ThreadRef } from "@mako/sessions"
import type { JsonValue } from "../contracts/json.js"
import { objectValue, stringValue } from "../base/json-values.js"

interface LineageFile {
  version: 1
  byPath: Record<string, ThreadOrigin[]>
}

export class Lineage {
  private state: LineageFile = { version: 1, byPath: {} }
  private loaded = false
  private readonly file: string

  constructor(file: string) { this.file = file }

  async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const parsed = parseLineageFile(await readFile(this.file, "utf8"))
      if (parsed) this.state = parsed
    } catch {
      // First run, or an unreadable file: lineage starts empty.
    }
  }

  /** Decorate a ref with its lineage, inheriting the title where it should. */
  annotate(ref: ThreadRef): ThreadRef {
    const chain = this.state.byPath[ref.path]
    if (!chain || chain.length === 0) return ref
    const inherited = [...chain].reverse().find((origin) => origin.title)?.title
    // The conversation's name travels with it. The native store's own title is
    // the handoff preamble ("You are continuing a conversation…"), which is
    // provenance, not a name — the title it had before is the one that means
    // anything to the person who started it.
    const preamble =
      ref.title?.startsWith("You are continuing a conversation") ||
      ref.title?.startsWith("# Continuing a conversation") ||
      ref.title?.startsWith("Continuing a conversation")
    const title = inherited && (!ref.title || preamble) ? inherited : ref.title
    return { ...ref, lineage: chain, title }
  }
}

function parseLineageFile(raw: string): LineageFile | null {
  const value: JsonValue = JSON.parse(raw)
  const root = objectValue(value)
  const byPathValue = objectValue(root?.byPath)
  if (root?.version !== 1 || !byPathValue)
    return null

  const byPath: Record<string, ThreadOrigin[]> = {}
  for (const [path, chainValue] of Object.entries(byPathValue)) {
    const chain = parseOriginList(chainValue)
    if (!chain) return null
    byPath[path] = chain
  }

  return { version: 1, byPath }
}

function parseOriginList(value: JsonValue | undefined): ThreadOrigin[] | null {
  if (!Array.isArray(value)) return null
  const origins: ThreadOrigin[] = []
  for (const originValue of value) {
    const root = objectValue(originValue)
    const harness = stringValue(root?.harness)
    if (!root || harness === undefined) return null
    const origin: ThreadOrigin = { harness }
    const title = stringValue(root.title)
    if (title !== undefined) origin.title = title
    origins.push(origin)
  }
  return origins
}
