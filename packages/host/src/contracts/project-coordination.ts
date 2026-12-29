import type { ProjectChange } from "@mako/protocol/project-coordination"

export type { ProjectChange, ProjectCoordination, ProjectMember, ProjectState } from "@mako/protocol/project-coordination"

export interface ProjectRead {
  threadId: string
}

export interface ProjectEdit extends ProjectRead {
  change: ProjectChange
}
