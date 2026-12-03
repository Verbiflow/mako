import { existsSync } from "node:fs"
import { basename } from "node:path"
import { agyConversationPath } from "@mako/sessions"
import { fileResumeEvidence, nativeCheckpoint } from "../native-continuation.js"
import { probeOpenFiles } from "../open-files-probe.js"
import type { AcpResume } from "../acp-source.js"
import type { ProviderProcessProbe } from "../../threads/index.js"

export const antigravityProbe: ProviderProcessProbe = {
  provider: "antigravity",
  async probe(signal, target) {
    const result = await probeOpenFiles({
      processNames: ["agy", "antigravity"], signal,
      sourcePath: target?.path,
      accept: (path) => target ? path === target.path : /\/conversations\/[a-f0-9-]{36}\.db$/.test(path),
    })
    if (result.kind === "unavailable") return result
    return { kind: "available", sessions: result.paths.map((path) => ({ nativeId: basename(path, ".db"), path, status: "open" })) }
  },
}

/** An agy session doesn't go on in another folder (`staysPut`), so a move forks the conversation with its history. */
export const antigravityResume: AcpResume = {
  kind: "native", via: "ACP session/load reopens the conversation by its ID.",
  staysPut: {
    reason: "`session/load` with another `cwd` reopens the session with its turns, but agy keeps the folder it was made in: the next request lists both as workspaces and names the first its Command Working Directory, and its commands run there, or fail once that folder is gone.",
    verified: "agy 1.5.15, 1.5.19 and 1.5.22, `scripts/test-antigravity-relocate-live.ts` against a scripted Gemini endpoint, 2026-12-02",
  },
  wake: "The next message opens the saved Antigravity session.",
  ...fileResumeEvidence(antigravityProbe, async (path) => {
    const db = await nativeCheckpoint(path)
    return db && `${db}:${await nativeCheckpoint(path + "-wal") ?? ""}`
  }),
  locate({ nativeId, env }) {
    const path = agyConversationPath(env, nativeId)
    return path && existsSync(path) ? path : undefined
  },
}
