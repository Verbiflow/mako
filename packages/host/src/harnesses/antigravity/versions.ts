import type { HarnessVersions } from "../../contracts/harness-versions.js"
import { antigravityTarget } from "./install.js"

const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{target}.json"

/**
 * The agy builds Mako runs. Installs and Update put Google's build of `tested` in place from the files and SHA-512
 * digests `builds.ts` keeps (`antigravityInstall`), so `tested` is always the version those files are: the harness
 * definitions check holds the two to each other. Cloud machines' images install exactly `tested`.
 */
export const ANTIGRAVITY_VERSIONS: HarnessVersions = {
  tested: "1.6.4",
  oldest: "1.5.15",
  interchangeable: {
    from: "1.5.19",
    through: "1.5.26",
    how: "scripts/measure-cross-version.ts on 2026-12-08, 1.5.26 into 1.5.25 and 1.5.25 into 1.5.26; on 2026-12-06, 1.5.25 into 1.5.24 and 1.5.24 into 1.5.25; on 2026-12-04, 1.5.24 into 1.5.22 and 1.5.22 into 1.5.24; and on 2026-12-02: a session with a shell call (`run_command`), written by one build over ACP with a Gemini key in a home of its own against a scripted Gemini endpoint, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively (`session/load`), the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store. 1.5.22 into 1.5.19 and 1.5.19 into 1.5.22. Google publishes each build under an id of its own, so only the build builds.ts keeps and one already installed could be measured",
  },
  // This machine's own manifest, named when it's first read: which build a Linux machine runs is a file it has.
  get feed() {
    return { manifest: MANIFESTS.replace("{target}", antigravityTarget() ?? "darwin_arm64") }
  },
  digests: {
    manifests: MANIFESTS,
    // Every build Google publishes. Its musl Linux builds stopped with 1.6.2 (`antigravityTarget`).
    targets: ["darwin_arm64", "darwin_amd64", "linux_amd64", "linux_arm64", "windows_amd64", "windows_arm64"],
    file: "builds.ts",
  },
  checked: { on: "2026-12-25", how: "agy 1.6.4 reported its tools and concepts and ran 27 scripted session pairs on macOS, in a home of its own; 1.5.32 then resumed sessions 1.6.4 wrote. Google publishes 1.6.4 for six targets: its musl Linux builds stopped with 1.6.2. Its conversation_summaries.db adds five columns, has_waiting_steps and spawner_conversation_id among them, which Mako doesn't read. Its model list wasn't read: discovery needs a signed-in account. Before that, agy 1.5.32 reported its tools and concepts and ran 27 scripted session pairs on Linux and macOS, and in a shared home on macOS 1.5.32 resumed a session from 1.5.31, then 1.5.31 resumed both sessions and started another." },
}
