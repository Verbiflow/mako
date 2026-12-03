import type { HarnessVersions } from "../../contracts/harness-versions.js"
import { antigravityTarget } from "./install.js"

const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{target}.json"

/**
 * The agy builds Mako runs. Installs and Update put Google's build of `tested` in place from the files and SHA-512
 * digests `builds.ts` keeps (`antigravityInstall`), so `tested` is always the version those files are: the harness
 * definitions check holds the two to each other. Cloud machines' images install exactly `tested`.
 */
export const ANTIGRAVITY_VERSIONS: HarnessVersions = {
  tested: "1.5.22",
  oldest: "1.5.15",
  // This machine's own manifest, named when it's first read: which build a Linux machine runs is a file it has.
  get feed() {
    return { manifest: MANIFESTS.replace("{target}", antigravityTarget() ?? "darwin_arm64") }
  },
  digests: {
    manifests: MANIFESTS,
    targets: ["darwin_arm64", "darwin_amd64", "linux_amd64", "linux_arm64", "linux_amd64_musl", "linux_arm64_musl", "windows_amd64", "windows_arm64"],
    file: "builds.ts",
  },
  checked: { on: "2026-12-02", how: "agy 1.5.22: its Gemini function declarations through harness:native-tools, harness:self-report, and its 23 decode pairs (`harness-decode-pairs.ts`), each a session against a scripted Gemini endpoint in a sealed home. Oldest stays 1.5.15, the build the handshake, model discovery and HTTP MCP were first checked on." },
}
