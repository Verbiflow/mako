import type { HarnessRunsAs } from "../sealed-launch.js"

/** Antigravity: `agy`; its folder is `GEMINI_HOME`; it signs in through its own variables and Google's (Gemini, Vertex). */
export const antigravityRunsAs: HarnessRunsAs = {
  executables: ["agy", "antigravity"],
  folders: [{ variable: "GEMINI_HOME", inHome: [".gemini"] }, { variable: "CLOUDSDK_CONFIG", inHome: [".config", "gcloud"] }],
  noAccount: [
    // Its sign-in in a file under GEMINI_HOME rather than the system's keychain, and no instance's Google sign-in.
    { variable: "AGY_CLI_FORCE_FILE_TOKEN_STORAGE", kind: "value", value: "1" },
    { variable: "GCE_METADATA_HOST", kind: "value", value: "127.0.0.1:9" },
    { variable: "GOOGLE_APPLICATION_CREDENTIALS", kind: "file" },
  ],
  // MAKO_AGY_DATA_DIRECTORY names which of its data folders under GEMINI_HOME it signs in from (antigravity/accounts.ts).
  accountVariables: /^(?:AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|GENAI_|VERTEX|CLOUD_)|VERTEX|MAKO_AGY_DATA_DIRECTORY$)/i,
}
