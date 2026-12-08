import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  ARTIFACT_FILE_MAX_BYTES, ARTIFACT_MANIFEST_MAX, ARTIFACT_RUN_MAX_BYTES, ARTIFACT_RUN_MAX_FILES, ArtifactAddedSchema, ArtifactKeepSchema, ArtifactListSchema, ArtifactManifestSchema, ArtifactRecordAnswerSchema,
  artifactBlobPath, artifactId, artifactKeepQuery, artifactsFit, machineArtifactBlobPath, machineArtifactsPath, threadArtifactsPath,
} from "../dist/run-artifacts.js"

const sha = (char) => char.repeat(64)
const manifest = (more = {}) => ({
  version: 1, thread: "t-0123456789abcdef", conversation: "5e1f8a2b-3c4d-4e5f-8a6b-7c8d9e0f1a2b", turn: "req-1",
  entries: [{ sha256: sha("a"), bytes: 1_024, mime: "image/png", kind: "screenshot", label: "The settings page" }],
  skipped: [{ label: "capture.mov", bytes: ARTIFACT_FILE_MAX_BYTES + 1, why: "file-cap" }],
  ...more,
})

describe("a turn's artifacts on the wire", () => {
  test("a manifest names each file by its hash, within the caps, and what was skipped with why", () => {
    assert.ok(ArtifactManifestSchema.safeParse(manifest()).success)
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...manifest().entries[0], bytes: ARTIFACT_FILE_MAX_BYTES + 1 }] })).success, false, "past the file cap is never an entry")
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...manifest().entries[0], sha256: "A".repeat(64) }] })).success, false, "a hash is lowercase hex")
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: Array.from({ length: ARTIFACT_MANIFEST_MAX + 1 }, () => manifest().entries[0]) })).success, false)
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ skipped: [{ label: "x", why: "lost" }] })).success, false, "a skip says one of the known reasons")
    assert.equal(ArtifactManifestSchema.safeParse({ ...manifest(), extra: 1 }).success, false, "strict")
  })

  test("an artifact's ID is its content's, so the same file made twice in a Thread is one artifact", () => {
    assert.equal(artifactId(sha("a")), artifactId(sha("a")))
    assert.notEqual(artifactId(sha("a")), artifactId(sha("b")))
    assert.match(artifactId(sha("c")), /^art_[0-9a-f]{24}$/)
  })

  test("the caps: a Thread's bytes and files counted together", () => {
    assert.ok(artifactsFit({ bytes: 0, files: 0 }, ARTIFACT_RUN_MAX_BYTES, ARTIFACT_RUN_MAX_FILES))
    assert.equal(artifactsFit({ bytes: ARTIFACT_RUN_MAX_BYTES - 10, files: 1 }, 11, 1), false)
    assert.equal(artifactsFit({ bytes: 0, files: ARTIFACT_RUN_MAX_FILES }, 1, 1), false)
  })

  test("the account's answers parse, and an added artifact's event carries no URL", () => {
    assert.ok(ArtifactKeepSchema.safeParse({ keep: true, by: "api", used: { bytes: 10, files: 1 } }).success)
    assert.ok(ArtifactRecordAnswerSchema.safeParse({ keep: true, kept: [{ id: artifactId(sha("a")), sha256: sha("a") }], missing: [], skipped: [], used: { bytes: 1_024, files: 1 } }).success)
    const artifact = { id: artifactId(sha("a")), kind: "screenshot", label: "The settings page", mime: "image/png", bytes: 1_024, sha256: sha("a"), turn: "req-1" }
    assert.ok(ArtifactAddedSchema.safeParse({ type: "artifact.added", artifact }).success)
    assert.equal(ArtifactAddedSchema.safeParse({ type: "artifact.added", artifact: { ...artifact, url: "https://a.example/x" } }).success, false)
    const listed = { ...artifact, url: "https://a2-abc-def.usercontent.example/art_x/shot.png", expires_at: "2026-12-07T12:00:00.000Z" }
    assert.ok(ArtifactKeepSchema.safeParse({ keep: true, by: "lead", lead: "t-0123456789abcdef", used: { bytes: 0, files: 0 } }).success, "a Fin keeps for its lead's run")
    assert.ok(ArtifactListSchema.safeParse({ keep: { keep: true, by: "api", used: { bytes: 1, files: 1 } }, artifacts: [{ ...listed, fin: "t-fedcba9876543210" }], skipped: [] }).success, "a Fin's artifact is marked with its Thread")
    assert.ok(ArtifactListSchema.safeParse({ keep: { keep: true, by: "person", used: { bytes: 1_024, files: 1 } }, artifacts: [listed], skipped: [{ label: "capture.mov", why: "file-cap", turn: "req-1" }] }).success)
  })

  test("the paths a machine, a device and a person use", () => {
    assert.equal(machineArtifactsPath("m-1"), "/v1/machines/m-1/artifacts")
    assert.equal(machineArtifactBlobPath("m-1", sha("a")), `/v1/machines/m-1/artifacts/blobs/${sha("a")}`)
    assert.equal(threadArtifactsPath("t-1"), "/v1/threads/t-1/artifacts")
    assert.equal(artifactBlobPath(sha("b")), `/v1/artifacts/blobs/${sha("b")}`)
    assert.equal(artifactKeepQuery("t-1", undefined), "?thread=t-1")
    assert.equal(artifactKeepQuery("t-fin", "t-lead 1"), "?thread=t-fin&parent=t-lead+1", "a Fin's host names the Thread that started it")
    assert.equal(artifactKeepQuery(undefined, undefined), "", "a cloud machine's own Thread is named by its credential")
  })
})
