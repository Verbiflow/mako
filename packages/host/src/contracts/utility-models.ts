import type { UtilityWorkSettings } from "./utility-work.js"

export type UtilityProvider =
  "google" | "openai" | "anthropic" | "openai-compatible"

export interface UtilityConnection {
  provider: UtilityProvider
  /** The model's id, as requests send it. */
  model: string
  /**
   * The model's name as its catalog or provider lists it ("Gemini 3.8 Flash"),
   * saved with the key. Missing for a custom id no list names.
   */
  name?: string
  baseUrl?: string
  contextTokens: number
}

export interface UtilityConnectionInput extends UtilityConnection {
  apiKey?: string
}

export interface UtilityProviderInfo {
  id: UtilityProvider
  name: string
  description: string
}

export interface UtilityCredentialInput {
  provider: UtilityProvider
  baseUrl?: string
  apiKey?: string
}

export type UtilityCatalogInput =
  | { source: "catalog"; provider: UtilityProvider; refresh?: boolean }
  | ({ source: "provider" } & UtilityCredentialInput)

export interface UtilityModel {
  id: string
  name: string
  contextTokens?: number
  releaseDate?: string
}

export interface UtilityCatalog {
  source: "catalog" | "provider"
  models: UtilityModel[]
  fetchedAt: number
  stale: boolean
  notice?: string
}

export interface UtilityModelSettings {
  providers: UtilityProviderInfo[]
  connections: UtilityConnection[]
  issues: Array<{ provider: UtilityProvider; message: string }>
  secureStorage: boolean
  /** Which model does each small task, and what could. */
  work?: UtilityWorkSettings
}

export type CommitAnalysisMode = "fast" | "deep"

export interface CommitGenerationInput {
  mode?: CommitAnalysisMode
  requestId: string
  cwd: string
  prompt?: string
  /** `auto`, or a model id from `UtilityWorkSettings`; without one, the saved choice. */
  model?: string
}

/**
 * A cloud folder's changes asked of its machine for a commit draft this Mac writes with its own model
 * (`mako:git-draft-evidence`): at most `limit` bytes of evidence, kept there under `requestId` until the message comes.
 */
export interface CommitEvidenceRequest {
  requestId: string
  cwd: string
  limit: number
}

/** What a machine answers: the changes' evidence, each patch base64, in `files` order. */
export interface CommitEvidenceAnswer {
  scope: "staged" | "working-tree"
  files: { path: string; change: string; bytes: number; withheld?: string }[]
  patches: string[]
  inputBytes: number
  warnings: string[]
}

/** The message written for a machine's evidence (`mako:git-draft-keep`): kept there, so Commit commits what it describes. */
export interface CommitDraftKept {
  requestId: string
  cwd: string
  message: string
  calls: number
}

export interface CommitGenerationResult {
  message: string
  model: string
  /** The model and who ran it, as a person reads them. */
  modelLabel: string
  scope: "staged" | "working-tree"
  files: number
  warnings: string[]
  requests: number
}

