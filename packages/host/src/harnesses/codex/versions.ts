import type { HarnessVersions } from "../../contracts/harness-versions.js"

/**
 * The Codex CLIs Mako runs. Its sessions run the `codex` a person installed,
 * so installs and Update go to `tested` (`@openai/codex@<tested>` from npm;
 * Homebrew can't pin, so a brew install stays on brew's version and runs if
 * it is at least `oldest`). `scripts/bump-harness-versions.ts` moves
 * `tested`; `test-harness-definitions.ts` holds the vocabulary, native-tools,
 * decoder and concepts records to it.
 */
export const CODEX_VERSIONS: HarnessVersions = {
  oldest: "0.142.0",
  tested: "0.180.0",
  interchangeable: {
    from: "0.165.0",
    through: "0.174.0",
    how: "scripts/measure-cross-version.ts on 2026-12-04: a session with a shell call, written by one build in a home of its own against the scripted model, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively, the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store. 0.174.0 into 0.173.0 and 0.165.0, and 0.173.0 and 0.165.0 into 0.174.0; on 2026-12-02, 0.173.0 into 0.170.0 and 0.165.0, and 0.165.0 into 0.173.0. Below it, 0.164.0 back to 0.142.0 resume 0.173.0's rollout file natively, but their state database's threads table lacks a column 0.173.0's row holds (attached_thread_parent_id from 0.164.0 down, more below 0.160.0), so the restore refuses it",
  },
  feed: { npm: "@openai/codex" },
  checked: {
    on: "2026-12-25",
    how: "0.180.0 recorded 28 scripted live and store flows. Its 23 tools across 36 configurations are 0.178.0's, its self-report finds all 14 names, and its generated inputs add only optional fields Mako doesn't need. Its model list adds gpt-6.3-astra, gpt-6.2-astra, gpt-6.2-sol and gpt-6.1-terra to the recorded catalog, drops gpt-5.6-sol, gpt-5.6-terra and gpt-daybreak-blue-latest, and still offers Mako's default, gpt-6.1-sol. 0.178.0 ran 28 scripted live and store flows on Linux and macOS. Its self-report, generated inputs and 23 tools across 36 configurations agree with the recorded vocabulary. 0.177.4 reopened the shared home after 0.178.0. 0.177.4: 28 live/store flows against the scripted model (recorded on Linux), 23 native tools across 36 model/plan/Apex configurations, 85 officially generated input types and every rollout record shape the pairs write, each the same as 0.177.3's; 0.177.3 still reads a home 0.177.4 ran in (scripts/measure-shared-home.ts on macOS), and both builds' binaries carry the same store migrations. 0.177.3: 28 live/store flows against the scripted model (recorded on Linux, verified sealed on macOS), 85 officially generated input types and every rollout record shape the pairs write, each the same as 0.177.1's, and 23 native tools across 36 model/plan/Apex configurations: the 33 of 0.177.1 unchanged, and gpt-6.3-astra's three with gpt-6.2-astra's tools. 0.177.1: 28 live/store flows against the scripted model (recorded on Linux, verified sealed on macOS), 23 native tools across 33 model/plan/Apex configurations, 85 officially generated input types and every rollout record shape the pairs write, each the same as 0.177.0's. 0.177.0: 28 live/store flows against the scripted model (recorded on Linux, verified sealed on macOS), 23 native tools across 33 model/plan/Apex configurations and 85 officially generated input types, each the same as 0.176.0's. 0.176.0: 23 native tools (request_user_input and the goal tools deferred to namespaces a model finds through exec or tool_search, list_agent_models added), self-report and 85 officially generated input types (thread/fork's useSearchMcp added, not read by Mako). Oldest retained from sealed --native checks: 0.142.0 through 0.145.0 run all 21 scenarios with the known differences (0.142.0's kept as pairs), and every called method is in 0.142.0's protocol; 0.141.0 and older keep no item ids in rollouts, so a streamed reply has no record to join and draws twice live",
  },
}
