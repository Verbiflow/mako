import type { ListedProjectSource } from "./live-conversations.js"

/** The identity shown when the person chose a listed project. A folder alone never selects a device. */
export interface ProjectRequest {
  source: ListedProjectSource
  folder: string
}

/** A new Thread uses the project's repositories. Only a Thread move carries work in progress. */
export interface ProjectPreview {
  device: string
  repositories: Array<{ path: string; remote: string }>
  github: boolean
}

export type ProjectHere = { preview: ProjectPreview } | { folder: string }
