import type { HarnessVersions } from "../../contracts/harness-versions.js"

/**
 * Claude Code sessions run the build the Agent SDK in Mako's lockfile ships
 * (`claudeRuntime`), so `tested` is that build, the SDK's
 * `claudeCodeVersion`, and nothing is pinned: the `claude` in a terminal
 * stays on Anthropic's own updates.
 */
export const CLAUDE_VERSIONS: HarnessVersions = {
  tested: "2.1.358",
  interchangeable: {
    from: "2.1.200",
    through: "2.1.337",
    how: "scripts/measure-cross-version.ts on 2026-12-06: a session with a shell call, written by one build in a home of its own against the scripted model, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively, the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store. 2.1.337 into 2.1.336 and 2.1.200, and 2.1.336 and 2.1.200 into 2.1.337; on 2026-12-04, 2.1.336 into 2.1.335 and 2.1.200, and 2.1.335 and 2.1.200 into 2.1.336; on 2026-12-03, 2.1.335 into 2.1.334 and 2.1.200, and 2.1.334 and 2.1.200 into 2.1.335; on 2026-12-02, 2.1.334 into 2.1.200, 2.1.283 and 2.1.300, and 2.1.200 and 2.1.283 into 2.1.334: the transcript's lines read alike",
  },
  bundled: { package: "@anthropic-ai/claude-agent-sdk", version: "0.3.358" },
  feed: { npm: "@anthropic-ai/claude-agent-sdk" },
  checked: {
    on: "2026-12-25",
    how: "SDK 0.3.358 bundles Claude Code 2.1.358. Checked its types, init, self-report, tools in six modes, 26 scripted session pairs and the model catalog it discovers. Against 0.3.356 the declaration files are byte-identical, the tools and init match, and the catalog lists the same 14 models with Opus 5.6 first; fast mode is still offered on Opus 5.5 and Fable 5.2, not Opus 5.6.",
  },
}
