# Optional desktop application guidance

The caller supplies the current target's platform and exact bundle identifier from trusted host observations made together. Discovery can omit `bundle_id` (see `control/discovery.ts`). A title, visible label, process name, or user-supplied identifier cannot fill that gap. Skip the lookup for stale, conflicting or ambiguous observations. A partial list cannot prove a unique match. A bundle ID selects text only and does not authenticate an app, confer permission or predict the outcome of any action.

Only `darwin` is covered. No aliases, web origins, alternate editions, executable names or other platforms are inferred. No lookup results are persisted here. Bump `guidanceVersion` when text or membership changes.

## Evidence

Each row pairs an identity source with the specific distinction that makes a hint useful. These sources describe the product. They cannot establish what a particular window exposes.

| Mac app | Identity evidence | When the distinction matters |
| --- | --- | --- |
| Slack | [Slack's desktop support page](https://slack.com/help/articles/29407960918291-Troubleshoot-huddles-screen-sharing-bug-on-the-Slack-Mac-desktop-app) names `com.tinyspeck.slackmacgap`. | For replies, [thread and main conversation delivery](https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions) can differ. |
| VS Code | [Microsoft's stable Mac package](https://vscode.download.prss.microsoft.com/dbazure/download/stable/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/VSCode-darwin-arm64.zip) version 1.151.1 declares `com.microsoft.VSCode` in the main app's Info.plist. | For same-named files, [multi-root workspaces](https://code.visualstudio.com/docs/editing/workspaces/multi-root-workspaces) allow custom folder labels. |
| Excel | [Apple's Mac listing](https://itunes.apple.com/lookup?id=462058435) returns `com.microsoft.Excel` in the bundleId field. | For copied formulas, [relative and fixed references](https://support.microsoft.com/en-us/excel/switch-between-relative-and-absolute-references) can produce different dependencies. |
| Word | [Apple's Mac listing](https://itunes.apple.com/lookup?id=462054704) returns `com.microsoft.Word` in the bundleId field. | For review, [hiding markup and resolving changes](https://support.microsoft.com/en-us/word/training/track-changes-in-word) have different effects. |

Run `npm run build && node --test src/computer/applications/catalog.test.mjs` from packages/control. The test checks the compiled lookup and every catalog entry.
