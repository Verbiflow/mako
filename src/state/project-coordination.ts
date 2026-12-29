import type { ProjectMailRequest } from "@mako/host/contracts/project-coordination"
import { getMako } from "@/lib/bridge"

export const readProject = async (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = async (folder: string) => getMako().ruleLayers(folder)

export const projectMail = (request: ProjectMailRequest) => getMako().projectMail(request)
export const canManageProjectMail = () => globalThis.window?.mako?.localWindow === true
