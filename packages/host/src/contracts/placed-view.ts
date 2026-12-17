/** A desktop selector is never a journal ID. The owner recomputes the placement digest before dispatch. */
export const VIEW_PREFIX = "peer-view:"

export function placedView(id: string) {
  if (!id.startsWith(VIEW_PREFIX)) return
  const [, session, digest, conversation] = /^peer-view:([\da-f-]{36}):([\da-f]{64}):(.+)$/i.exec(id) ?? []
  return session && digest && conversation ? { session, conversation } : undefined
}

export function journalId(id: string): string {
  return placedView(id)?.conversation ?? id
}
