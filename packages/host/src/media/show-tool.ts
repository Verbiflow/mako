import { basename, isAbsolute, resolve } from "node:path"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { MEDIA_META, SHOW_NAME_CHARS, type MediaReport } from "@mako/sessions/turn-media"
import type { TurnMedia } from "./turn-media.js"

/** The most files one `show` puts in front of the person. */
const MAX_SHOWN = 12

const DESCRIPTION = [
  "Put images, videos, audio, HTML pages or PDFs you made in front of the person, in your reply where you call it, each captioned: screenshots, recordings, pages they asked for or that show your work.",
  "Paths are absolute or relative to your working folder; Mako keeps a copy of each. Other types are refused.",
  "A page can wear their theme, live: var(--mako-bg|surface|text|muted|border|accent|font|mono).",
].join("\n")

const Input = z.object({
  files: z.array(z.object({
    path: z.string().trim().min(1).max(4_096).describe("The file, absolute or relative to your working folder."),
    caption: z.string().trim().min(1).max(500).optional().describe("What it shows, in a few words."),
  }).strict()).min(1).max(MAX_SHOWN),
  title: z.string().trim().min(1).max(200).optional().describe("A heading over them, when they belong together."),
  name: z.string().trim().min(1).max(SHOW_NAME_CHARS).optional().describe("What this is: showing a page or report again as it changes, give it the same name each time, and each is its next version, the earlier ones linking the newest."),
}).strict()

export interface ShowToolDeps {
  media: Pick<TurnMedia, "show" | "version">
  /** The folder the calling conversation works in, for relative paths. */
  cwd(conversationId: string): string | undefined
  /** The Thread a conversation is of, whose shows of one name are its versions; the conversation's own without one. */
  thread(conversationId: string): string | undefined
}

/**
 * `show` on a conversation's `mako` server. Its result states what it
 * showed under `_meta[MEDIA_META]`, which the transcript draws where the
 * call stands whatever the call is named or wrapped in; its text says the
 * same to the agent.
 */
export function registerShowTool(server: McpServer, deps: ShowToolDeps, conversationId: () => string): void {
  server.registerTool(
    "show",
    {
      description: DESCRIPTION,
      inputSchema: Input,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      try {
        const id = conversationId()
        const folder = deps.cwd(id)
        const shown: MediaReport["files"] = []
        for (const file of input.files) {
          if (!isAbsolute(file.path) && !folder) throw new Error(`${file.path} is relative and Mako doesn't know this session's folder. Pass an absolute path.`)
          const path = isAbsolute(file.path) ? resolve(file.path) : resolve(folder!, file.path)
          const kept = await deps.media.show(path, { conversation: id, ...(file.caption && { caption: file.caption }) })
          shown.push({ path, ...file.caption && { caption: file.caption }, ...kept.digest && { digest: kept.digest }, ...kept.pageDigest && { pageDigest: kept.pageDigest } })
        }
        const report: MediaReport = { via: "show", files: shown, ...input.title && { title: input.title } }
        if (input.name) Object.assign(report, { name: input.name, version: deps.media.version(deps.thread(id) ?? id, input.name, shown.map((file) => file.pageDigest ?? file.digest ?? file.path)) })
        const names = shown.map((file) => basename(file.path)).join(", ")
        const as = report.version ? ` as ${input.name} v${report.version}` : ""
        return {
          content: [{ type: "text" as const, text: `Shown to the person in your reply${as}: ${names}. Don't embed these again.` }],
          _meta: { [MEDIA_META]: report },
        }
      } catch (error) {
        return { isError: true, content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }] }
      }
    }
  )
}
