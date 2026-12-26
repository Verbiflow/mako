export interface OpenCodeStandIn {
  $schema: string
  enabled_providers: string[]
  provider: Record<string, { options: { baseURL: string; apiKey: string } }>
  small_model?: string
}
export function openCodeStandIn(baseURL: string, apiKey: string, provider?: string): OpenCodeStandIn
/** What points a harness's model somewhere: variables for its environment, and arguments that go before its own. */
export interface Pointed {
  env: Record<string, string>
  args: string[]
}
export const NOWHERE: "http://127.0.0.1:9"
export function pointNowhere(harness: string): Pointed
export function pointHomeNowhere(home: string): Record<string, string>
