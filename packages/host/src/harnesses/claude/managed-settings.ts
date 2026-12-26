/** Where an administrator's settings for Claude Code are, by platform: they win over every other settings file. */
export const MANAGED = { darwin: "/Library/Application Support/ClaudeCode/managed-settings.json", linux: "/etc/claude-code/managed-settings.json", win32: "C:\\ProgramData\\ClaudeCode\\managed-settings.json" } as const
