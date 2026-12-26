import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Claude Code: `claude` (a version's file, as its installer keeps them), or its `cli.js` on Node (the Agent SDK's copy too); its folder is `CLAUDE_CONFIG_DIR`; it signs
 * in and finds its model through Anthropic's variables and its own, and Bedrock's, Vertex's and Foundry's credentials.
 */
export const claudeRunsAs: HarnessRunsAs = {
  executables: ["claude"],
  // The native installer's real file: `~/.local/share/claude/versions/2.1.354`, which `~/.local/bin/claude` links to.
  installs: /[\\/]claude[\\/]versions[\\/][^\\/]+$/,
  scripts: /[\\/]claude-(?:code|agent-sdk)[\\/]cli\.js$/,
  folders: [{ variable: "CLAUDE_CONFIG_DIR", inHome: [".claude"] }, { variable: "CLOUDSDK_CONFIG", inHome: [".config", "gcloud"] }, { variable: "AZURE_CONFIG_DIR", inHome: [".azure"] }],
  noAccount: [
    // Its sign-in's scope, which is its CLAUDE_CONFIG_DIR's when that is set (claude/accounts.ts, credentialScope).
    { variable: "CLAUDE_SECURESTORAGE_CONFIG_DIR", kind: "home", from: "CLAUDE_CONFIG_DIR", inHome: [".claude"] },
    { variable: "AWS_CONFIG_FILE", kind: "file" },
    { variable: "AWS_SHARED_CREDENTIALS_FILE", kind: "file" },
    { variable: "GOOGLE_APPLICATION_CREDENTIALS", kind: "file" },
    { variable: "AWS_EC2_METADATA_DISABLED", kind: "value", value: "true" },
  ],
  accountVariables: /^(?:ANTHROPIC_|CLAUDE|AWS_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|CLOUD_)|VERTEX|AZURE_)/i,
}
