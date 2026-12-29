import type { StagingRequest } from "@mako/host/contracts/project-coordination"
import { getMako } from "@/lib/bridge"

export const readProject = async (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = async (folder: string) => getMako().ruleLayers(folder)

export const canManageStaging = () => globalThis.window?.mako?.localWindow === true
export const projectStaging = async (request: StagingRequest) => getMako().projectStaging(request)
