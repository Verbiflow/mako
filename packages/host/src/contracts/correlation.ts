/** The wire accepts older callers' labels too. Only opaque UUIDs can be copied to logs or another hop. */
export function safeCorrelation(value: string | undefined): string | undefined {
  return value?.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value) ? value : undefined
}

/** Live updates use a separate sampled trace, the prefix and first 13 characters of a random UUID. */
export function sampledTrace(value: string | undefined): string | undefined {
  return value?.length === 16 && /^st-[0-9a-f]{8}-[0-9a-f]{4}$/.test(value) ? value : undefined
}
