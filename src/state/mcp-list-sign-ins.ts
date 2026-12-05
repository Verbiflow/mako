import { getMako, hasBridge } from "@/lib/bridge"
import { mend } from "@/lib/mend"
import { mcp, mcpStore } from "@/state/mcp"

/**
 * The person's Sign in and Sign out on a server of Mako's list that signs in with OAuth (Settings › Integrations ›
 * MCP servers): their default browser opens on its page, and the list is read again once it's done. Its own module,
 * loaded with the Settings page that uses it, never before a window's first paint.
 */
export async function signInServer(server: string): Promise<boolean> {
  if (!hasBridge()) return false
  const result = await getMako().signInMcpServer(server).catch((error: Error) => ({ signedIn: false, why: error.message }))
  await mcp.loadServers()
  if (!result.signedIn) mcpStore.set({ failure: mend(`${server} isn't signed in`, new Error(result.why ?? "The sign-in didn't finish."), "Try again", () => void signInServer(server)) })
  return result.signedIn
}

/** Sign out: the token is forgotten here, then revoked where it was issued. */
export async function signOutServer(server: string): Promise<void> {
  if (!hasBridge()) return
  await getMako().signOutMcpServer(server).catch((error: Error) => mcpStore.set({ failure: mend(`${server} wasn't signed out`, error, "Try again", () => void signOutServer(server)) }))
  await mcp.loadServers()
}
