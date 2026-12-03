/** A span of time for a sentence, rounded as a person says it: "40 s", "3 min", "1 h 12 min", "26 h". */
export function formatSpan(milliseconds: number): string {
  const seconds = Math.max(1, Math.round(milliseconds / 1000))
  if (seconds < 60) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${hours} h`
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`
}
