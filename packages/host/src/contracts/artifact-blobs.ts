import type { ArtifactUploadStart } from "@mako/protocol/run-artifacts"

/**
 * What one request on an artifact's blob path sends (`@mako/protocol/run-artifacts`): nothing, an upload's start, or a
 * span of a file's bytes, streamed from disk, with headers of its own (a part's SHA-256).
 */
export type ArtifactBlobBody = { json: ArtifactUploadStart } | { file: string; start: number; bytes: number; headers?: Record<string, string> }

/** The account's answer, as much of it as a blob's sender reads. */
export type ArtifactBlobAnswer = { status: number; ok: boolean; text(): Promise<string> }

/**
 * One request on a file's blob path, on its place's credential (a machine's, a device's): `path` is what follows the
 * blob's own ("", "/uploads", "/uploads/<upload>/<part>").
 */
export type ArtifactBlobRequest = (method: "HEAD" | "PUT" | "POST", path: string, body?: ArtifactBlobBody) => Promise<ArtifactBlobAnswer>
