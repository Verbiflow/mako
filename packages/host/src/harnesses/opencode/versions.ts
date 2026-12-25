import type { HarnessVersions } from "../../contracts/harness-versions.js"

/**
 * The OpenCode servers Mako runs. `oldest` is the first OpenCode 2 release,
 * whose sessions Mako runs as it runs `tested`'s: a server without
 * `/api/info` (before 2.0.6) is named by its executable (`native-api.ts`),
 * and one before 2.0.4 is spoken to in its own API (`legacy-api.ts`). No
 * feature needs a later release, so none declares a floor.
 * `tested` is the version of the `@opencode/client` Mako speaks it with,
 * published with that server (`scripts/test-opencode-updates.ts` holds the
 * two equal). Installs and Update go to `tested`; a newer release someone
 * runs is kept and run.
 */
export const OPENCODE_VERSIONS = {
  oldest: "2.0.0",
  tested: "2.6.7",
  interchangeable: {
    from: "2.2.2",
    through: "2.5.1",
    how: "scripts/measure-cross-version.ts on 2026-12-02, 2026-12-06, 2026-12-08 and 2026-12-10: a session with a shell call, written by one build in a home of its own against the scripted model, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively, the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store. 2.4.3 into 2.4.0, 2.3.2, 2.2.3 and 2.2.2, and 2.2.2 into 2.4.3; 2.4.4 into 2.4.3 and 2.2.2, and 2.4.3 and 2.2.2 into 2.4.4; on 2026-12-06, 2.4.5 into 2.4.4 and 2.2.2, and 2.4.4 and 2.2.2 into 2.4.5; on 2026-12-08, 2.4.6 into 2.4.5 and 2.2.2, and 2.4.5 and 2.2.2 into 2.4.6; on 2026-12-10, 2.5.1 into 2.4.6 and 2.2.2, and 2.4.6 and 2.2.2 into 2.5.1 (2.5.1's store adds only an env_secret table, which no session row touches). On 2026-12-25, 2.5.1 and 2.2.2 into 2.6.7 resume natively, but 2.6.7 into 2.5.1 and 2.2.2 is refused: 2.6.7's session row holds session_v2.doorbell, which their stores lack, so the span stays through 2.5.1 and a 2.6.7 session goes on from Mako's transcript on an older build. 2.2.1 and older have no session_v2.time_busy, which 2.4.3's (and 2.2.7's) session row holds, so the restore refuses it, and OpenCode keeps a session only in its database",
  },
  feed: { npm: "@opencode/cli" },
  client: { package: "@opencode/client" },
  checked: {
    on: "2026-12-25",
    how: "tested: @opencode/client 2.6.7, which the vocabulary, native-tools/opencode-2.6.7.json, the decode pairs and opencode-concepts.json name, and harness:decode-pairs against the scripted model passes on 2.6.7, whose store keeps an assistant message's parts in session_part. 2.6.7's events are 2.5.1's less env_secret.updated, plus session.asset.added, updated and removed (a session's media index), which no pair emits, an image prompt and an image read included, and the live decoder reads as unknown if one comes. oldest: harness:decode-pairs on each release from 2.0.0 to 2.0.6 draws what it draws on 2.0.27 (21 scenarios the same, 7 skipped, and the one store-only note on stopped-shell), differing only in OpenCode's own shell output wording; the requests Mako sends that it doesn't (adding an MCP server, a slash command, both forks, a form's state and its cancel) answer on 2.0.0, 2.0.1 and 2.0.3 as on 2.0.27. Prereleases run from dev build 19656, the first with 2.0.4's API",
  },
} as const satisfies HarnessVersions
