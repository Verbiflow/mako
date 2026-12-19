/**
 * What recipe_guide's section takes: each section's name, in order, or "all". Apart from the guide's text
 * (`environment-guide.ts`), which loads at the tool's first call rather than with the host's start.
 */
export const GUIDE_CHOICES = ["thread", "existing", "learn", "collisions", "fixes", "save", "try", "services", "ask", "finish", "all"] as const

export type GuideSection = Exclude<(typeof GUIDE_CHOICES)[number], "all">
