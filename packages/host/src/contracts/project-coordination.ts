import type { ProjectChange } from "@mako/protocol/project-coordination"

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
