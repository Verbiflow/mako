import type { HarnessRunsAs } from "../sealed-launch.js"

/** Antigravity: `agy`; its folder is `GEMINI_HOME`; it signs in through its own variables and Google's (Gemini, Vertex). */
export const antigravityRunsAs: HarnessRunsAs = {
  executables: ["agy", "antigravity"],
  folders: [{ variable: "GEMINI_HOME", inHome: [".gemini"] }],
  accountVariables: /^(?:AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|GENAI_|VERTEX|CLOUD_)|VERTEX)/i,
}
