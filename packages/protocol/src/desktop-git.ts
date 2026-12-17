import { z } from "zod"
import { KeyRecordSchema, newNonce, seal, sealed, TrustSig, type KeyRecord, type TrustSigner } from "./device-trust.js"

/** An optional HTTP operation. Older gateways answer 404 and the desktop can still copy from its peer. */
export const DESKTOP_GIT_READ = "/github-access/desktop-read"
export const DESKTOP_PROJECT_READ = "/github-access/project-read"
export const DESKTOP_GIT_GRANT_MS = 60_000
const PURPOSE = "desktop-git-clone"
const name = z.string().min(1).max(200)
const binding = {
  v: z.literal(1),
  account: name,
  device: name,
  githubId: z.string().regex(/^[1-9][0-9]{0,19}$/),
  repository: z.string().regex(/^[a-z0-9-]{1,39}\/[a-z0-9_.-]{1,100}$/).refine((value) => ![".", ".."].includes(value.split("/")[1]!)),
  nonce: z.string().regex(/^[\w-]{22}$/),
}

/** Signed by the destination desktop for one explicitly requested clone. No wildcard or write operation. */
export const DesktopGitGrantSchema = z.lazy(() => z.strictObject({
  ...binding, env: name, key: name, at: z.number().int().positive(), sig: TrustSig,
}))
export type DesktopGitGrant = z.infer<typeof DesktopGitGrantSchema>
export type DesktopGitScope = Pick<DesktopGitGrant, "account" | "device" | "githubId" | "repository">

/** The public key proves possession only. The service checks GitHub approval on the authenticated enrollment. */
export const DesktopProjectRequestSchema = z.lazy(() => z.strictObject({
  grant: DesktopGitGrantSchema, key: KeyRecordSchema,
}))
export type DesktopProjectRequest = z.infer<typeof DesktopProjectRequestSchema>

export async function signDesktopGit(scope: DesktopGitScope, env: string, key: TrustSigner, at: number): Promise<DesktopGitGrant> {
  const body = { ...scope, v: 1, env, key: key.id, at, nonce: newNonce() }
  return DesktopGitGrantSchema.parse({ ...body, sig: await seal(key, PURPOSE, body) })
}

export function desktopGitSigned(grant: DesktopGitGrant, key: KeyRecord): Promise<boolean> {
  return key.device === grant.device && key.id === grant.key
    ? sealed(key, grant.sig, PURPOSE, grant, ["sig"]) : Promise.resolve(false)
}

/** The host consumes this reply directly. It never goes to a renderer, helper or agent. */
export const DesktopGitReadSchema = z.lazy(() => z.strictObject({
  ...binding, permissions: z.strictObject({ contents: z.literal("read"), metadata: z.literal("read") }),
  expiresAt: z.iso.datetime(), token: z.string().min(1).max(4096),
}))
export type DesktopGitRead = z.infer<typeof DesktopGitReadSchema>
