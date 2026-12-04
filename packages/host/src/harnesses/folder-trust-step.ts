import type { AcpAsk, AcpFolderTrust } from "./acp-source.js"
import type { ProjectTrust } from "./host.js"

/** What a new session's folder trust comes to before it opens: nothing to do, a grant without asking, or the person's card. */
export type FolderTrustStep =
  | { kind: "none" }
  | { kind: "grant"; folders: readonly string[]; from: "project" | "account" }
  | { kind: "ask"; folders: readonly string[]; ask: AcpAsk }

/**
 * Before a session opens in a folder whose files the agent reads only once the person trusts it (`AcpFolderTrust`):
 * nothing where it's trusted or holds nothing the agent would skip; a grant where the person trusts the project this
 * folder is Mako's copy of, or trusted its repository for this harness on any device (`ProjectTrust`); else their card.
 * On a cloud machine the card is answered from their devices; a host with nobody to answer and no account asks nothing.
 */
export async function folderTrustStep(trust: AcpFolderTrust | undefined, input: { cwd: string; env: NodeJS.ProcessEnv; harness: string; unattended: boolean; kept?: ProjectTrust }): Promise<FolderTrustStep> {
  const { cwd, env, harness, unattended, kept } = input
  if (!trust || (unattended && !kept?.cloud)) return { kind: "none" }
  const standing = trust.standing(cwd, env, kept?.cloud ? "cloud" : undefined)
  if (standing.kind === "trusted") return { kind: "none" }
  if (standing.kind === "inherited") return { kind: "grant", folders: standing.folders, from: "project" }
  if (await kept?.trusted(cwd, harness)) return { kind: "grant", folders: standing.folders, from: "account" }
  return { kind: "ask", folders: standing.folders, ask: standing.ask }
}
