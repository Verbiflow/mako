import type { ProjectQueue } from "@mako/protocol/project-coordination"

type Attempt = ProjectQueue["attempts"][number]

/** A split explains a failure only if the same base and all its changes were tested again. */
export function projectBatches(attempts: readonly Attempt[]) {
  const batches = new Map<string, Attempt[]>()
  for (const attempt of attempts) {
    const previous = batches.get(attempt.batch)
    if (previous) previous.push(attempt)
    else batches.set(attempt.batch, [attempt])
  }
  return [...batches.values()].reverse().map(([first, ...retests]) => {
    const interaction = first.result === "fail" && first.ids.length > 1 && first.ids.every(id =>
      retests.some(row => row.base === first.base && row.ids.length === 1 && row.ids[0] === id && row.result === "pass"))
    return { first, retests, interaction }
  })
}
