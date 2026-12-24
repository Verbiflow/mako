import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * Claude Code: `claude`, or its `cli.js` on Node (the Agent SDK's copy too); its folder is `CLAUDE_CONFIG_DIR`; it signs
 * in and finds its model through Anthropic's variables and its own, and Bedrock's, Vertex's and Foundry's credentials.
 */
export const claudeRunsAs: HarnessRunsAs = {
  executables: ["claude"],
  scripts: /[\\/]claude-(?:code|agent-sdk)[\\/]cli\.js$/,
  folders: [{ variable: "CLAUDE_CONFIG_DIR", inHome: [".claude"] }],
  accountVariables: /^(?:ANTHROPIC_|CLAUDE|AWS_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|CLOUD_)|VERTEX|AZURE_)/i,
}
