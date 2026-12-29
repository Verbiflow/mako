import { z } from "zod"

/** One desktop-only account resource. Its address discloses neither the path nor the automation name. */
export const NotebookKeySchema = z.string().regex(/^[a-f0-9]{64}$/)
export const NOTEBOOK_BYTES = 65536
const encoder = new TextEncoder()
export const NotebookTextSchema = z.string().max(NOTEBOOK_BYTES).refine(text => {
  const bytes = encoder.encode(text)
  return bytes.length <= NOTEBOOK_BYTES && new TextDecoder("utf8", { ignoreBOM: true }).decode(bytes) === text
})

const revision = z.number().int().nonnegative()
const edit = { base: revision, op: z.uuid() }
export const NotebookChangeSchema = z.lazy(() => z.discriminatedUnion("action", [
  z.strictObject({ ...edit, action: z.literal("write"), generation: z.uuid(), text: NotebookTextSchema }),
  z.strictObject({ ...edit, action: z.literal("forget"), generation: z.uuid() }),
  // If the original hasn't arrived yet, advance the revision so it can never land.
  z.strictObject({ ...edit, action: z.literal("settle") }),
]))
export const NotebookAnswerSchema = z.lazy(() => z.strictObject({
  revision,
  book: z.strictObject({ generation: z.uuid(), text: NotebookTextSchema }).nullable(),
  applied: z.boolean().optional(),
}))
export type NotebookChange = z.infer<typeof NotebookChangeSchema>
export type NotebookAnswer = z.infer<typeof NotebookAnswerSchema>

export function notebookPath(account: string, key: string) {
  return `/v1/accounts/${encodeURIComponent(account)}/automation-notebooks/${NotebookKeySchema.parse(key)}`
}
