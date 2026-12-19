import { ProposedPlanSchema, type ProposedPlan } from "@mako/sessions/content"
import { z } from "zod"
import { ProjectDraftSchema, type ProjectDraft } from "./project-draft"
import { SavedAttachmentSchema, attachmentDraftKeys, onDraftsFlush, readDraftStorage, savedAttachment, storageKey, writeDraftStorage } from "@/lib/draft-persistence"
import type { Attachment } from "@/lib/attachments"
import { createHook, createStore } from "@/state/store"

export interface SessionDraft {
  key: string
  text: string
  plans?: ProposedPlan[]
  project?: ProjectDraft
  files?: boolean
  updatedAt: number
}

export interface RejectedDraft {
  project?: ProjectDraft
  id: string
  key: string
  text: string
  attachments: Attachment[]
  plans?: ProposedPlan[]
}

/**
 * A queued message being edited in a composer (`queued-edit.ts`): the composer works on the edit's own draft while its
 * own draft, under `key`, waits as it was. Kept with the drafts, so a reload or another Thread opened meanwhile comes
 * back to the same edit.
 */
export interface QueuedEditRecord {
  /** The composer's own draft key: its words, files and chips wait there, untouched, until the edit ends. */
  key: string
  target: { kind: "live"; id: string } | { kind: "native"; path: string }
  requestId: string
  /** The words the host held when the edit began: a save replaces them only if they still stand. */
  expectedText: string
  /** A device queue can replace the ID on edit. Never attach this draft to the replacement. */
  waiting?: true
  /** Where the caret stood in the draft set aside, in the draft's own offsets. */
  caret?: number
  /** The message's words, files and chips are in the edit's draft; until then the composer puts them there. */
  loaded?: true
}

interface DraftState {
  rejected: RejectedDraft[]
  drafts: SessionDraft[]
  queueEdits: QueuedEditRecord[]
}

/**
 * Where the drafts are kept: each draft under a key of its own (`DRAFT_PREFIX` and its key), and an index of them with
 * the refused sends and queued edits under `INDEX_KEY`. A key writes the one draft it changed (`drafts-writer.ts`),
 * never every draft: with them all in one value, each key stringified and stored every draft the person had. Until
 * December 2026 the drafts were that one value (`LEGACY_KEY`); it's read once, moved over and removed.
 */
const LEGACY_KEY = "mako.session-drafts.v1"
const INDEX_KEY = "mako.session-drafts.v2"
const DRAFT_PREFIX = "mako.session-draft.v2:"

const DraftSchema = z.object({
  key: z.string(),
  text: z.string(),
  plans: z.array(ProposedPlanSchema).optional(),
  project: ProjectDraftSchema.optional(),
  files: z.boolean().optional(),
  updatedAt: z.number(),
})
/** The index (`keys`), or the drafts kept the old way, in one value (`drafts`). */
const StoredSchema = z.object({
  keys: z.array(z.string()).optional(),
  drafts: z.array(DraftSchema).optional(),
  rejected: z.array(
    z.object({
      project: ProjectDraftSchema.optional(),
      id: z.string(),
      key: z.string(),
      text: z.string(),
      attachments: z.array(SavedAttachmentSchema),
      plans: z.array(ProposedPlanSchema).optional(),
    })
  ),
  queueEdits: z
    .array(
      z.object({
        key: z.string(),
        target: z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("live"), id: z.string() }),
          z.object({ kind: z.literal("native"), path: z.string() }),
        ]),
        requestId: z.string(),
        expectedText: z.string(),
        waiting: z.literal(true).optional(),
        caret: z.number().int().nonnegative().optional(),
        loaded: z.literal(true).optional(),
      })
    )
    .optional(),
})

function stored<T>(key: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.parse(JSON.parse(readDraftStorage(key) ?? ""))
  } catch {
    return undefined
  }
}

/** What storage held at start, read from the index: what the writer compares changes against. */
let restoredFromIndex: DraftState | undefined

function restoredDrafts(): DraftState {
  const saved = stored(INDEX_KEY, StoredSchema) ?? stored(LEGACY_KEY, StoredSchema)
  // A draft that can't be read is left out, never the rest with it.
  const drafts = saved?.keys ? saved.keys.flatMap((key) => stored(DRAFT_PREFIX + key, DraftSchema) ?? []) : (saved?.drafts ?? [])
  const state = { drafts, rejected: saved?.rejected ?? [], queueEdits: saved?.queueEdits ?? [] }
  if (saved?.keys) restoredFromIndex = state
  return state
}

export const draftsStore = createStore<DraftState>(restoredDrafts())
export const useDrafts = createHook(draftsStore)

/**
 * The key a live Session listed by this Mac's host keeps its composer's words under: its Thread's path. A Thread viewed,
 * resumed or started here keeps its words under that path, and a restart lists every Session afresh, so a listed one
 * keyed by its own ID came back empty and the words reappeared only when something reopened the Thread by its path.
 * An earlier build kept a listed Session's words under its ID. Words alone move to the path once. Files or a queued
 * edit stay under the ID, the key their chips and edit belong to, until they're sent.
 */
export function listedDraftKey(id: string, threadPath: string | undefined): string {
  if (!threadPath || threadPath === id) return id
  const { drafts, queueEdits } = draftsStore.get()
  const kept = drafts.find((draft) => draft.key === id)
  if (queueEdits.some((edit) => edit.key === id) || attachmentDraftKeys().has(id)) return id
  if (kept) {
    appendRecoveredDraft(threadPath, { id: crypto.randomUUID(), key: threadPath, text: kept.text, attachments: [], plans: kept.plans })
    putDraft(id, "", undefined, undefined, false)
  }
  return threadPath
}

export function projectDraftKey(cwd: string): string {
  return `project:${cwd.replace(/\/+$/, "") || "/"}`
}

export function draftText(key: string): string {
  return draftsStore.get().drafts.find((draft) => draft.key === key)?.text ?? ""
}

export function rememberDraft(key: string, text: string) {
  const plans = draftsStore
    .get()
    .drafts.find((draft) => draft.key === key)?.plans
  putDraft(key, text, plans)
}

// A blank composer needs no disk record until the first word, plan or file.
let currentProject: ProjectDraft | undefined
export function bindProjectDraft(project?: ProjectDraft) {
  currentProject = project
  if (!project) return
  const drafts = draftsStore.get().drafts
  const at = drafts.findIndex(item => item.key === project.key)
  const draft = drafts[at]
  if (draft) draftsStore.set({ drafts: drafts.with(at, { ...draft, project }) })
}

export function markProjectFiles(key: string, files: boolean) {
  const draft = draftsStore.get().drafts.find(item => item.key === key)
  if (Boolean(draft?.files) !== files && (draft?.project || currentProject?.key === key))
    putDraft(key, draft?.text ?? "", draft?.plans, draft?.project, files)
}

function putDraft(key: string, text: string, plans?: ProposedPlan[], route?: ProjectDraft, hasFiles?: boolean) {
  const drafts = draftsStore.get().drafts
  const at = drafts.findIndex((each) => each.key === key)
  const project = route ?? drafts[at]?.project ?? (currentProject?.key === key ? currentProject : undefined)
  const files = hasFiles ?? drafts[at]?.files
  const draft = text || plans?.length || files ? { key, text, plans, ...(project && { project, files }), updatedAt: Date.now() } : undefined
  // Changed where it stands, so the index of drafts is written again only when one comes or goes.
  draftsStore.set({ drafts: at < 0 ? (draft ? [...drafts, draft] : drafts) : draft ? drafts.with(at, draft) : drafts.toSpliced(at, 1) })
}

export function replaceDraftPlans(key: string, plans: ProposedPlan[]): void {
  putDraft(key, draftText(key), plans.length ? plans : undefined)
}

export function rememberDraftPlan(key: string, plan: ProposedPlan): void {
  const draft = draftsStore.get().drafts.find((draft) => draft.key === key)
  const plans = draft?.plans ?? []
  if (
    plans.some(
      (current) => current.id === plan.id && current.text === plan.text
    )
  )
    return
  putDraft(key, draft?.text ?? "", [
    ...plans.filter((current) => current.id !== plan.id),
    plan,
  ])
}

export function removeDraftPlan(key: string, plan: ProposedPlan): void {
  const draft = draftsStore.get().drafts.find((draft) => draft.key === key)
  putDraft(
    key,
    draft?.text ?? "",
    draft?.plans?.filter((current) => current !== plan)
  )
}

/** Clear only the exact draft captured by send; staging may have awaited newer edits. */
export function clearCapturedDraft(
  key: string,
  text: string,
  plans?: ProposedPlan[]
): void {
  const draft = draftsStore.get().drafts.find((draft) => draft.key === key)
  if (draft?.text === text && draft.plans === plans) putDraft(key, "", undefined, undefined, false)
}

export function restoreEmptyDraft(
  key: string,
  text: string,
  plans?: ProposedPlan[],
  project?: ProjectDraft,
  files?: boolean
): boolean {
  const draft = draftsStore.get().drafts.find((draft) => draft.key === key)
  if (draft?.text || draft?.plans?.length || draft?.files) return false
  putDraft(key, text, plans, project, project && files)
  return true
}

export function appendRecoveredDraft(
  key: string,
  recovered: RejectedDraft
): void {
  const draft = draftsStore.get().drafts.find((draft) => draft.key === key)
  const plans = [...(draft?.plans ?? [])]
  for (const plan of recovered.plans ?? [])
    if (
      !plans.some(
        (current) => current.id === plan.id && current.text === plan.text
      )
    )
      plans.push(plan)
  putDraft(
    key,
    [draft?.text, recovered.text].filter(Boolean).join("\n\n"),
    plans
  )
}

/** An accepted send must not erase text entered while it was pending. */
export function clearSubmittedDraft(key: string, submitted: string) {
  if (draftText(key) === submitted) rememberDraft(key, "")
}

export function retainRejectedDraft(
  key: string,
  text: string,
  attachments: Attachment[],
  plans?: ProposedPlan[],
  project?: ProjectDraft
): void {
  draftsStore.set({
    rejected: [
      ...draftsStore.get().rejected,
      { id: crypto.randomUUID(), key, text, attachments, plans, project },
    ],
  })
}

export function takeRejectedDraft(id: string): RejectedDraft | undefined {
  const found = draftsStore.get().rejected.find((draft) => draft.id === id)
  if (found)
    draftsStore.set({
      rejected: draftsStore.get().rejected.filter((draft) => draft.id !== id),
    })
  return found
}

/**
 * The writer, loaded as the desk starts rather than in its first paint: changes made before it's in are written as it
 * starts, and drafts kept the old way move over then.
 */
export const draftsWriter = import("@/state/drafts-writer").then((writer) =>
  writer.startWritingDrafts(draftsStore, restoredFromIndex, [LEGACY_KEY, INDEX_KEY, DRAFT_PREFIX], writeDraftStorage, storageKey, savedAttachment, onDraftsFlush)
)
