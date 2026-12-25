import type { HarnessVersions } from "../../contracts/harness-versions.js"

/**
 * The Grok CLIs Mako runs. Its sessions run the `grok` a person installed,
 * so installs and Update go to `tested`: its installer takes the version
 * (`bash -s <tested>`) and npm `@xai-official/grok@<tested>`. Grok's own
 * `update` goes to the vendor's newest, so Mako's Update runs the pinned
 * installer instead. Where Grok's ACP handshake advertises a capability,
 * that answers instead of a version, so no feature names one.
 */
export const GROK_VERSIONS: HarnessVersions = {
  oldest: "0.2.97",
  tested: "1.0.116",
  interchangeable: {
    from: "0.2.97",
    through: "1.0.112",
    how: "scripts/measure-cross-version.ts on 2026-12-13: a session with a shell call, written by one build in a home of its own against the scripted model, captured by Mako's record store, restored with the fork rule into another build's store and resumed natively, the resumed request carrying the prompt's codeword, the answer's and the shell's output; then a new session starts in that store. 1.0.112 into 1.0.106 and 0.2.97, and 0.2.97 and 1.0.106 into 1.0.112; on 2026-12-08, 1.0.106 into 1.0.104 and 0.2.97, and 0.2.97 and 1.0.104 into 1.0.106; on 2026-12-06, 1.0.104 into 1.0.100 and 0.2.97, and 0.2.97 and 1.0.100 into 1.0.104; on 2026-12-03, 1.0.100 into 1.0.98 and 0.2.97, and 0.2.97 and 1.0.98 into 1.0.100; on 2026-12-02, 1.0.98 into 1.0.88, 1.0.70 and 0.2.97, and 0.2.97 and 1.0.88 into 1.0.98",
  },
  feed: { npm: "@xai-official/grok" },
  releases: { npm: "@xai-official/grok" },
  checked: {
    on: "2026-12-25",
    how: "1.0.116 recorded 31 scripted session pairs, its tools in every Mako mode are 1.0.112's, its self-report finds all 21 names, and its model list is the same four models with Grok 4.7 first. 1.0.112 still reads a home 1.0.116 ran in. harness:decode-pairs against the scripted model with --native builds: 0.2.97, 1.0.0, 1.0.10, 1.0.20 and 1.0.24 run every scenario, and 0.2.97's pairs are kept. Before 1.0.25 Grok echoes each prompt back, which the ACP decoder takes as the prompt it sent (`AcpUpdateDecoder.sent`); through 1.0.20 it saves a steered message in its own wrapper, which history reads as the steer (`grokWrappedSteer`); through 1.0.10 it writes a failed turn's prompt after the failure, which history reads in the order of their times; and it reports a watch's end otherwise, the one difference left. 0.2.96 and older report no spend for a turn, and 0.2.85 and older name no tool their calls ran or break plan mode. 1.0.116 is the version every record names, and npm and both of its download hosts still serve every build back to 0.2.97",
  },
}
