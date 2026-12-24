import type { HarnessRunsAs } from "../sealed-launch.js"

/**
 * OpenCode: `opencode` (`opencode2` the build Mako pins beside it); its folders are the XDG ones and
 * `OPENCODE_CONFIG_DIR`; it signs in to any hosted model provider through that provider's variables, so it takes all of
 * them: Anthropic's, OpenAI's, xAI's, Google's, OpenRouter's, Groq's, AWS's, Azure's and the rest.
 */
export const openCodeRunsAs: HarnessRunsAs = {
  executables: ["opencode", "opencode2"],
  folders: [
    { variable: "OPENCODE_CONFIG_DIR", inHome: [".config", "opencode"] },
    { variable: "XDG_CONFIG_HOME", inHome: [".config"] },
    { variable: "XDG_DATA_HOME", inHome: [".local", "share"] },
  ],
  accountVariables: new RegExp(
    "^(?:OPENCODE_|ANTHROPIC_|OPENAI_|XAI_|GEMINI_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|GENAI_|VERTEX|CLOUD_)|VERTEX|OPENROUTER_|"
      + "GROQ_|MISTRAL_|DEEPSEEK_|TOGETHER_|FIREWORKS_|PERPLEXITY_|COHERE_|HUGGINGFACE|HF_|AWS_|AZURE_)",
    "i",
  ),
}
