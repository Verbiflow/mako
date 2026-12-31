import type { ProjectMailRequest, StagingRequest } from "@mako/host/contracts/project-coordination"
import { getMako } from "@/lib/bridge"

export const readProject = async (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = async (folder: string) => getMako().ruleLayers(folder)

export const projectMail = (request: ProjectMailRequest) => getMako().projectMail(request)
export const canManageLocalProject = () => globalThis.window?.mako?.localWindow === true
export const projectStaging = async (request: StagingRequest) => getMako().projectStaging(request)
export const projectApexRelease = (folder: string, account: string | undefined, choice?: string) =>
  getMako().projectApexRelease(folder, account ?? null, choice)
