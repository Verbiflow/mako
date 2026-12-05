import { z } from "zod"
import { CloudRepositorySchema } from "./cloud-threads.js"

const Commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
/** A path inside a checkout or a project folder, `/`-separated, never leaving it. */
const Inside = z.string().min(1).max(1024).refine(value => value.split("/").every(part => part.length > 0 && part !== "." && part !== "..") && !/[\\\0]/.test(value))

/** Two paths of one project folder that are the same, or one inside the other. */
const overlapping = (left: string, right: string) => left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`)

/**
 * A project folder of several repositories, as a Fin starts from it (`captureFinSource`): the folder's first repository
 * (the manifest's `repository` and `commit`) at `path` in it, and each other one at its own place, each a committed,
 * pushed tip. Its paths are relative to the project folder; `cwd` is too. No local path crosses.
 */
export const FinProjectSchema = z.lazy(() => z.object({
  path: Inside,
  others: z.array(z.object({ path: Inside, repository: CloudRepositorySchema, commit: Commit }).strict()).max(31),
}).strict().superRefine((project, context) => {
  const paths = [project.path, ...project.others.map(other => other.path)]
  if (paths.some((path, index) => paths.some((other, at) => at !== index && overlapping(path, other)))) context.addIssue({ code: "custom", message: "a project's repositories are apart" })
  const urls = project.others.map(other => other.repository.url.toLowerCase())
  if (new Set(urls).size !== urls.length) context.addIssue({ code: "custom", message: "a project holds each repository once" })
}))
export type FinProject = z.infer<typeof FinProjectSchema>

/** Committed input for a Fin, independent of the branch it will write on. No local paths or credentials cross. */
export const CommittedFinSourceSchema = z.lazy(() => z.object({
  version: z.literal(1),
  repository: CloudRepositorySchema,
  commit: Commit,
  cwd: z.string().min(1).max(1024).refine(value => value === "." || Inside.safeParse(value).success),
  /** A project folder of several repositories (`FinProjectSchema`): `cwd` is then within the project folder. */
  project: FinProjectSchema.optional(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict().superRefine((source, context) => {
  if (source.project?.others.some(other => other.repository.url.toLowerCase() === source.repository.url.toLowerCase()))
    context.addIssue({ code: "custom", message: "a project holds each repository once" })
}))
export type CommittedFinSource = z.infer<typeof CommittedFinSourceSchema>

/**
 * Where a project source's repositories go on the machine its Fin is placed on, from the folder its first repository
 * was prepared at there: the project folder, and each other repository's folder with what it clones. Undefined for a
 * source of one repository, or a folder that isn't at the place the project names for its first.
 */
export function finProjectFolders(folder: string, source: Pick<CommittedFinSource, "project">): { root: string; others: { path: string; url: string; branch?: string }[] } | undefined {
  const project = source.project
  if (!project || !folder.endsWith(`/${project.path}`)) return undefined
  const root = folder.slice(0, folder.length - project.path.length - 1)
  if (!root.startsWith("/")) return undefined
  return { root, others: project.others.map(other => ({ path: `${root}/${other.path}`, url: other.repository.url, ...(other.repository.branch && { branch: other.repository.branch }) })) }
}
