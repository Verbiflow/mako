import { getMako } from "@/lib/bridge"

export const readProject = async (threadId: string) => getMako().projectCoordination({ threadId })
export const readRules = async (folder: string) => getMako().ruleLayers(folder)
