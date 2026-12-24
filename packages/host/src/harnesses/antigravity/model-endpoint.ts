import { onThisComputer, text, placed, type ModelEndpoint, type ModelPlace, type SealedLaunch } from "../sealed-launch.js"

/** Antigravity's model: Gemini's API, Vertex or a gateway, unless each it would use points at this computer. */
export const antigravityModelEndpoint: ModelEndpoint = {
  via: "`GOOGLE_GEMINI_BASE_URL`, or Vertex's when `GOOGLE_GENAI_USE_VERTEXAI` is on, and any `AGY_LLM_GATEWAY_*URL`.",
  read(launch: SealedLaunch): ModelPlace {
    const gateways = Object.entries(launch.env).filter(([name, value]) => /^AGY_LLM_GATEWAY_.*URL$/i.test(name) && value).map(([, value]) => text(value)).filter((url) => url !== undefined)
    const vertex = launch.env.GOOGLE_GENAI_USE_VERTEXAI && launch.env.GOOGLE_GENAI_USE_VERTEXAI !== "false" && launch.env.GOOGLE_GENAI_USE_VERTEXAI !== "0"
    const model = vertex ? text(launch.env.GOOGLE_VERTEX_BASE_URL) ?? "Vertex AI" : text(launch.env.GOOGLE_GEMINI_BASE_URL) ?? "https://generativelanguage.googleapis.com"
    return placed([model, ...gateways].find((url) => !onThisComputer(url)) ?? model)
  },
}
