import { z } from "zod"

/** Collapse only a whole list of the same wrong type. Leave bounds, nested issues and mixed mistakes to Zod. */
export function toolListInput<T extends z.ZodArray<z.ZodType>>(schema: T) {
  return z.preprocess((input, context) => {
    if (!Array.isArray(input) || input.length < 2) return input
    if (schema.element.safeParse(input[0]).success) return input
    const result = schema.safeParse(input)
    if (result.success) return input
    const issues = result.error.issues
    const first = issues[0]
    if (first?.code !== "invalid_type" || issues.length !== input.length ||
      !issues.every((issue, index) => issue.code === first.code && issue.message === first.message &&
        issue.path.length === 1 && issue.path[0] === index)) return input
    context.addIssue({ code: "custom", message: `${first.message} at indices 0..${input.length - 1}` })
    return z.NEVER
  }, schema)
}
