import type { AuthoringChange, AuthoringEntry } from "../contracts/native-authoring.js"
import { hookDocument, parseHookEntryId, parseMcpEntryId, readHooks, type AuthoringReading, type HookDialect, type ReadSource } from "../tools/index.js"

/** The file `sourceId` names among those `harness` reads here; refused when the list changed since the person read it. */
function namedSource(sources: readonly ReadSource[], sourceId: string, harness: string): ReadSource {
  const source = sources.find((entry) => entry.spec.id === sourceId)
  if (!source) throw new Error(`That file is no longer one ${harness} reads here. Reload and try again.`)
  return source
}

/** The file a hook change writes: the one a new hook goes in, or the one declaring the hook it changes. */
export function hookChangeSource(sources: readonly ReadSource[], change: AuthoringChange, harness: string): ReadSource {
  return namedSource(sources, change.kind === "create" ? change.sourceId : parseHookEntryId(change.entryId).sourceId, harness)
}

/** An MCP change, which turns a server off and on or removes it, with the server's name and the file declaring it. */
export interface McpChangeSource {
  server: Extract<AuthoringChange, { kind: "enable" | "remove" }>
  name: string
  source: ReadSource
}

export function mcpChangeSource(sources: readonly ReadSource[], change: AuthoringChange, harness: string): McpChangeSource {
  if (change.kind !== "enable" && change.kind !== "remove") throw new Error(`${harness}'s servers can be turned off and on, or removed, here.`)
  const { sourceId, name } = parseMcpEntryId(change.entryId)
  return { server: change, name, source: namedSource(sources, sourceId, harness) }
}

/** Every hook in files a harness runs whole, each in its file's dialect; a file that can't be read is named, not fatal. */
export function readHookFiles(sources: readonly ReadSource[], dialect: (source: ReadSource) => HookDialect): AuthoringReading {
  const problems: { sourceId: string; problem: string }[] = []
  const entries = sources.flatMap((source): AuthoringEntry[] => {
    try { return readHooks(dialect(source), source, hookDocument(source), () => true) }
    catch (error) { problems.push({ sourceId: source.spec.id, problem: error instanceof Error ? error.message : "Unreadable" }); return [] }
  })
  return { entries, off: [], problems }
}
