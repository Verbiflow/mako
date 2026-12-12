import { sameFolder } from "../base/real-folders.js"
import { liveMemory, type Memory } from "../contracts/memory.js"

/** Saves, proposal review and Forget must agree on which lesson the person reads for a topic. */
export function currentLesson(kept: readonly Memory[], target: Pick<Memory, "scope" | "folder" | "topic">): Memory | undefined {
  const topic = target.topic.trim().toLowerCase()
  return kept.find((memory) => liveMemory(memory) && memory.scope === target.scope && memory.topic.toLowerCase() === topic
    && (target.scope === "you" || memory.folder === target.folder || sameFolder(memory.folder, target.folder)))
}
