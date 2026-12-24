/**
 * The variables that sign a harness or model provider in, or say where its model is: every harness's own settings, the
 * cloud credentials a provider reads (Google's for Antigravity and Vertex, AWS's for Bedrock, OpenRouter's and the
 * other hosted providers' for OpenCode), and any API key, token, secret or password. A run kept off the person's
 * accounts (a sealed home, a scratch home, a packaged app with a home of its own) takes none of them from this shell:
 * one left in would sign its harness or host in as the person. The one list, so a provider added here is left behind
 * by all of them.
 */
export const ACCOUNT_VARIABLE = new RegExp(
  "^(?:ANTHROPIC_|CLAUDE|CODEX_|OPENAI_|XAI_|GROK_|GEMINI_|GOOGLE_(?:API_KEY|APPLICATION_CREDENTIALS|GENAI_|VERTEX|CLOUD_)|"
    + "VERTEX|OPENCODE_|DEVIN_|WINDSURF_|CURSOR_|AGY_|ANTIGRAVITY_|OPENROUTER_|GROQ_|MISTRAL_|DEEPSEEK_|TOGETHER_|"
    + "FIREWORKS_|PERPLEXITY_|COHERE_|HUGGINGFACE|HF_|AWS_|AZURE_)|(?:API_KEY|_TOKEN|_SECRET|PASSWORD|CREDENTIALS)$",
  "i",
)

/** `env` without any of them. */
export function withoutAccounts(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !ACCOUNT_VARIABLE.test(name)))
}
