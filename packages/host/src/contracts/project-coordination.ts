import type { ProjectChange, ProjectQueue } from "@mako/protocol/project-coordination"

export type { ProjectChange, ProjectCoordination, ProjectMember, ProjectState } from "@mako/protocol/project-coordination"

export interface ProjectRead {
  threadId: string
}

export interface ProjectEdit extends ProjectRead {
  change: ProjectChange
}

export type ProjectMailRequest = ProjectRead & (
  | { action: "read" }
  | { action: "allow"; revision: string; from: string; to: string }
  | { action: "revoke"; revision: string }
)

export interface ProjectMailView {
  revision: string
  choices: { id: string; session: string; title: string; device?: string }[]
  grants: { from: string; to: string }[]
  disconnected: boolean
}

export type StagingRequest =
  | { threadId: string; action: "inspect" }
  | { threadId: string; action: "enable" | "submit"; context: string; commit: string }
  | { threadId: string; action: "disable" | "resume"; context: string }

export interface StagingView {
  context: string
  phase: "new" | "running" | "paused" | "disabled"
  base?: string
  policy?: string
  queue?: ProjectQueue
  original?: boolean
}
