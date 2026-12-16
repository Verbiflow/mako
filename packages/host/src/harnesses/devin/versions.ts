import type { HarnessUpdateCommand } from "../../contracts/harness-updates.js"
import type { HarnessVersions } from "../../contracts/harness-versions.js"
import { scriptInstall } from "../update-source.js"

/**
 * The Devin CLIs Mako runs. A standalone install goes to `tested` through
 * Devin's versioned setup script (`static.devin.ai/cli/<version>/setup.sh`,
 * which answered for 3000.10.23 on October 12, 3000.11.205 on October 25,
 * 3000.11.234 on October 30, 3000.12.28 on November 7, 3000.12.43 on November 11, 3000.12.57 on November 16 (gone the next day), 3000.13.4 on November 17, 3000.14.30821 on November 18 and 3000.16.11 on December 2; 3000.12.17 answered that morning
 * and was withdrawn by evening, as was 3000.12.20); the copies in Devin.app and Zed update
 * with those apps. No oldest: Devin's pairs ran on its own model, which
 * spent usage, until they were sealed against a stand-in for its API server
 * (`scripts/scripted-windsurf.ts`), so only the builds tested were recorded
 * (3000.10.23, 3000.11.205, 3000.11.234, 3000.12.28, 3000.12.43, 3000.12.57, 3000.13.4, 3000.14.30821, then 3000.16.11).
 * Where Devin's ACP handshake advertises a capability, that answers instead
 * of a version.
 */
export const DEVIN_VERSIONS: HarnessVersions = {
  tested: "3000.17.20",
  interchangeable: {
    from: "3000.13.4",
    through: "3000.17.16",
    how: "scripts/measure-cross-version.ts on 2026-12-10: 3000.17.16 into 3000.16.16 and 3000.16.16 into 3000.17.16 each restored as a fork and resumed natively with the prompt's and the answer's codewords in the resumed request, and a new session started in that store after; the shell's output reached neither, nor 3000.17.16 resuming its own session. On 2026-12-04: 3000.16.16 into 3000.16.11 and 3000.16.11 into 3000.16.16 each restored as a fork and resumed natively with the prompt's and the answer's codewords in the resumed request, and a new session started in that store after; the shell's output reached neither, nor either build resuming its own session, so that part of the history is the same as within one build. On 2026-12-02: a session with a shell call, written by one build in a home of its own against the scripted model, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively, the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store (Devin's stand-in API server). 3000.16.11 into 3000.13.4, and 3000.13.4 into 3000.16.11, each as a fork beside the reader's own sessions. 3000.10.23's store has no tool_call_state.source_node_ids, and 3000.16.11 drops the answer of a session 3000.10.23 wrote; 3000.12.57 back to 3000.10.23 can no longer be downloaded",
  },
  feed: { manifest: "https://static.devin.ai/cli/current/manifest.json" },
  checked: {
    on: "2026-12-16",
    how: "Devin 3000.17.20 reported its tools in five modes and its concepts. On macOS, 31 scripted captures were compared with the CLI store and the journal written by the Devin.app message store. 3000.17.16 reopened a shared home after 3000.17.20.",
  },
  // Its setup script's layout: the build under `_versions`, `current` and `~/.local/bin/devin` linked to it, and the
  // marker its updater reads for where it came from.
  kept: {
    targets: ["x86_64-unknown-linux", "aarch64-unknown-linux", "aarch64-apple-darwin", "x86_64-apple-darwin"],
    unpack: ".local/share/devin/cli/_versions/{version}",
    links: {
      ".local/share/devin/cli/_versions/current": "{version}",
      ".local/bin/devin": "~/.local/share/devin/cli/_versions/current/bin/devin",
    },
    files: { ".local/share/devin/cli/_versions/{version}/distribution": "curl-bash\n" },
  },
}

/** Devin's setup script for one version; the build system pins `PINNED_VERSION` in each. */
export function devinSetup(version: string): HarnessUpdateCommand {
  return scriptInstall(`https://static.devin.ai/cli/${version}/setup.sh`)
}

/** Devin's unversioned setup script, which installs its newest build (`PINNED_VERSION` empty). */
export function devinNewest(): HarnessUpdateCommand {
  return scriptInstall("https://static.devin.ai/cli/setup.sh")
}
