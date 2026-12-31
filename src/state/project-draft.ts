import { z } from "zod"

/** This is a saved choice, never proof that a device still has the project. */
export const ProjectDraftSchema = z.object({
  key: z.string().regex(/^(project-draft:|listed:)/),
  account: z.string().nullable(),
  folder: z.string().min(1),
  local: z.string().optional(),
  device: z.string().optional(),
  cloud: z.boolean(),
  owner: z.object({
    name: z.string(),
    source: z.object({
      account: z.string(), device: z.string(), thread: z.string(), session: z.string(),
      conversation: z.string(), generation: z.number(),
    }),
    folder: z.string(),
    offline: z.boolean(),
  }).optional(),
})

export type ProjectDraft = z.infer<typeof ProjectDraftSchema>

const LegacyProject = z.tuple([z.string(), z.string(), z.string()])

/** The former picker kept only the account, device and normalized folder. It cannot authorize a start. */
export function legacyProjectDraft(key: string): ProjectDraft | undefined {
  if (!key.startsWith("listed:")) return
  try {
    const [account, , folder] = LegacyProject.parse(JSON.parse(key.slice(7)))
    return { key, account, folder, cloud: false }
  } catch { return }
}

export function newDraftKey() {
  return "project-draft:" + crypto.randomUUID()
}

const PROJECT_APEX = "project-draft:apex:"

export function projectApexDraft(conversation: string) {
  return PROJECT_APEX + conversation
}

export function projectApexId(key: string) {
  return key.startsWith(PROJECT_APEX) ? key.slice(PROJECT_APEX.length) : undefined
}
