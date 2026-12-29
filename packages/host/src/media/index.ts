export { AutomationOutputs } from "./automation-outputs.js"
import type { MethodTable } from "../base/methods.js"
import type { MediaChecks, MediaConfirmation, PageBundleAction, PageBundleResult, Digest } from "../contracts/turn-media.js"
import type { TurnMedia } from "./turn-media.js"
import type { ConversationMedia } from "./conversation-media.js"
import type { RunArtifacts } from "./run-artifacts.js"

export { evidenceStat, localEvidencePath } from "./evidence-file.js"
export { TurnMedia } from "./turn-media.js"
export { ConversationMedia, NOT_THIS_CONVERSATIONS, answerMedia, type ConversationHistory, type ServedAnswer } from "./conversation-media.js"
export { registerShowTool, type ShowToolDeps } from "./show-tool.js"
export { RunArtifacts, ARTIFACTS_WORK, turnOf, type ArtifactAccount, type RunArtifactSources } from "./run-artifacts.js"
export { machineArtifactAccount, deviceArtifactAccount } from "./artifact-accounts.js"
export { branchDiff } from "./branch-diff.js"
export { turnChanges, turnWrites, unsavedPaths } from "./artifact-files.js"
export { MachineArtifacts, machineArtifactPlaces, ARTIFACTS_JOB, type ArtifactEntry, type ArtifactPlace } from "./machine-artifacts.js"

/**
 * A conversation's turn media as another device asks for it (`mako:live-turn-media`, a conversation call routed to its
 * host): only the files its records name, with the records' evidence (`ConversationMedia`).
 */
export function declareConversationMediaMethods(methods: MethodTable, media: ConversationMedia): void {
  methods.handle("mako:live-turn-media", (conversation: string, checks: MediaChecks): Promise<MediaConfirmation[]> => media.confirm(conversation, checks))
}

/** What windows ask of a turn's media: each file its records name, confirmed and kept, in one call per turn. */
export function declareMediaMethods(methods: MethodTable, media: TurnMedia): void {
  methods.handle("mako:resolve-turn-media", (checks: MediaChecks): Promise<MediaConfirmation[]> => media.confirm(checks))
}

/**
 * A conversation shared (`mako:live-keep-made`, a conversation call routed to its host): what its earlier turns made is
 * copied to the account now too, while their files are where they left them (`RunArtifacts.keepEarlier`).
 */
export function declareRunArtifactMethods(methods: MethodTable, artifacts: RunArtifacts): void {
  methods.handle("mako:live-page-bundle", (conversation: string, version: Digest, action: PageBundleAction): Promise<PageBundleResult> => artifacts.pageBundle(conversation, version, action))
  methods.handle("mako:live-keep-made", (conversation: string): void => artifacts.keepEarlier(conversation))
}
