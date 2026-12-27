import { existsSync } from "node:fs"
import { basename, relative } from "node:path"
import { agyConversationPath } from "@mako/sessions"
import { fileResumeEvidence, nativeCheckpoint } from "../native-continuation.js"
import { probeOpenFiles } from "../open-files-probe.js"
import { moveAgyConversation } from "./move-conversation.js"
import type { AcpResume } from "../acp-source.js"
import type { ProviderProcessProbe } from "../../threads/index.js"

export const antigravityProbe: ProviderProcessProbe = {
  provider: "antigravity",
  async probe(signal, target) {
    const result = await probeOpenFiles({
      processNames: ["agy", "antigravity"], signal,
      sourcePath: target?.path,
      accept: (path) => target ? relative(path, target.path) === "" : /[\\/]conversations[\\/][a-f0-9-]{36}\.db$/i.test(path),
    })
    if (result.kind === "unavailable") return result
    return { kind: "available", sessions: result.paths.map((path) => ({ nativeId: basename(path, ".db"), path, status: "open" })) }
  },
}

/**
 * An agy session goes on in another folder once Mako has put that folder in place of the one it was made in
 * (`moveAgyConversation`), so a Thread that moves keeps its session.
 *
 * Opening a conversation whose agy died while a turn or background work ran (a crash, a kill) makes agy run its model
 * by itself at once, checked 2026-12-02 on agy 1.5.22 against a scripted Gemini endpoint in a scratch home: it tells
 * the model "All your background tasks have been stopped due to server restart ... Please resume your work and
 * restart tasks as needed", with each dead task's exit, and asks it twice. It's set off as an agy process starts, in
 * the app data dir whose summaries say the conversation was running (2026-12-05: `initialize` alone did it, and a
 * process in another folder that loaded it didn't), so Mako reopens it in the folder it ran in (`claimAgyRunDirectory`);
 * `agy acp` has no flag that stops it, and a `session/cancel` right after the load stopped the second request but not
 * the first. agy announces none of it over
 * ACP and reports no end, but its store does: the first run, inside the load, is history saved history draws as a
 * turn of agy's own; the second, after it, is one live (`antigravityOwnTurns`). The message that opens the session is
 * sent at once, and agy folds it into what it started: the model request in flight is dropped, and the person's turn
 * carries the notice and ends with their prompt's reply.
 *
 * agy 1.5.32 runs nothing as it loads (2026-12-20, same setup): it keeps the notice, now "All your subagents and
 * background tasks have been stopped …", for the next message, whose run tells the model before it answers. That run
 * is the person's turn, live and in saved history (`scripts/prove-antigravity-own-turns-live.ts restart`).
 */
export const antigravityResume: AcpResume = {
  kind: "native", via: "ACP session/load reopens the conversation by its ID.",
  elsewhere: {
    via: "Before `session/load` in another folder, Mako puts that folder in place of the first in agy's own metadata of the conversation, its subagents and its workflows' agents (`moveAgyConversation`); when it can't, the session isn't loaded. Without it, 1.6.4 runs commands in the new folder but still lists the first as a workspace to write files in, and builds up to 1.5.32 run them in the first, or fail once it's gone.",
    verified: "agy 1.6.4, 1.5.32 and 1.5.28, `scripts/test-antigravity-relocate-live.ts` against a scripted Gemini endpoint, 2026-12-27",
    fromWindows: "agy 1.6.4, `scripts/prove-windows-records.ts` against a scripted Gemini endpoint, 2026-12-27",
  },
  async beforeLoad({ nativeId, cwd, env }) {
    const path = agyConversationPath(env, nativeId)
    if (path && existsSync(path)) await moveAgyConversation(path, cwd)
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
