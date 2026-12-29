import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  ARTIFACT_FILE_MAX_BYTES, ARTIFACT_MANIFEST_MAX, ARTIFACT_RUN_MAX_BYTES, ARTIFACT_RUN_MAX_FILES, ArtifactKeepSchema, ArtifactListSchema, ArtifactManifestSchema, ArtifactRecordAnswerSchema,
  artifactBlobPath, artifactId, artifactKeepQuery, artifactsFit, machineArtifactBlobPath, machineArtifactsPath, threadArtifactsPath,
  ARTIFACT_PART_BYTES, FOLDER_MIME, ArtifactUploadSchema, RunArtifactSchema, artifactPartPath, artifactParts, artifactUploadPath, folderListing,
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

  test("the account's answers parse, and a run's list marks a Fin's artifacts with its Thread", () => {
    assert.ok(ArtifactKeepSchema.safeParse({ keep: true, by: "api", used: { bytes: 10, files: 1 } }).success)
    assert.ok(ArtifactRecordAnswerSchema.safeParse({ keep: true, kept: [{ id: artifactId(sha("a")), sha256: sha("a") }], missing: [], skipped: [], used: { bytes: 1_024, files: 1 } }).success)
    const artifact = { id: artifactId(sha("a")), kind: "image", label: "The settings page", mime: "image/png", bytes: 1_024, sha256: sha("a"), turn: "req-1" }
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

  test("any file: a broad kind, a hosts' older kinds read as the broad ones, and a size up to the file cap", () => {
    const parsed = ArtifactManifestSchema.parse(manifest())
    assert.equal(parsed.entries[0].kind, "image", "an older host's screenshot is an image")
    for (const [old, broad] of [["pdf", "document"], ["page", "document"], ["file", "other"], ["test-run", "data"], ["diff", "code"]]) {
      assert.equal(ArtifactManifestSchema.parse(manifest({ entries: [{ ...manifest().entries[0], kind: old }] })).entries[0].kind, broad)
    }
    const video = { sha256: sha("e"), bytes: 3 * 1024 ** 3, mime: "video/mp4", kind: "video", label: "Screen recording" }
    assert.ok(ArtifactManifestSchema.safeParse(manifest({ entries: [video] })).success, "a 3 GiB recording is one entry")
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...video, kind: "film" }] })).success, false)
    assert.equal(ArtifactKeepSchema.safeParse({ keep: true, used: { bytes: 0, files: 0 }, left: 5 }).success, true, "the account says the room it has left")
  })

  test("a folder lists its files, each by its hash within it, and its hash is its listing's", () => {
    const file = (path, char) => ({ path, sha256: sha(char), bytes: 3, mime: "text/csv", crc32: 7 })
    const folder = { sha256: sha("f"), bytes: 6, mime: FOLDER_MIME, kind: "data", label: "out", files: [file("a.csv", "1"), file("deep/b.csv", "2")] }
    assert.ok(ArtifactManifestSchema.safeParse(manifest({ entries: [folder] })).success)
    for (const path of ["../x", "/etc/passwd", "a/../../b", "a//b", "./a"]) {
      assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...folder, files: [file(path, "1")] }] })).success, false, `${path} stays in the folder`)
    }
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...folder, files: undefined }] })).success, false, "a folder lists its files")
    assert.equal(ArtifactManifestSchema.safeParse(manifest({ entries: [{ ...manifest().entries[0], files: [file("a", "1")] }] })).success, false, "only a folder does")
    assert.equal(folderListing([file("b", "2"), file("a", "1")]), folderListing([file("a", "1"), file("b", "2")]), "the same files are the same folder")
    const listed = { id: artifactId(sha("f")), kind: "data", label: "out", mime: FOLDER_MIME, bytes: 6, sha256: sha("f"), turn: "req-1", url: "https://a2-x.example/art_f/out.zip", expires_at: "2026-12-07T12:00:00.000Z" }
    assert.ok(RunArtifactSchema.safeParse({ ...listed, files: [{ path: "a.csv", mime: "text/csv", bytes: 3, sha256: sha("1"), url: "https://a2-x.example/art_f/files/0/a.csv" }] }).success)
    assert.ok(RunArtifactSchema.safeParse({ ...listed, preview_url: "https://a2-x.example/art_f/preview" }).success)
  })

  test("a big file goes up in parts, each named on the blob's path", () => {
    assert.equal(artifactParts(1), 1)
    assert.equal(artifactParts(ARTIFACT_PART_BYTES), 1)
    assert.equal(artifactParts(ARTIFACT_PART_BYTES + 1), 2)
    assert.equal(artifactParts(ARTIFACT_FILE_MAX_BYTES), ARTIFACT_FILE_MAX_BYTES / ARTIFACT_PART_BYTES)
    const blob = machineArtifactBlobPath("m-1", sha("a"))
    assert.equal(artifactUploadPath(blob), `${blob}/uploads`)
    assert.equal(artifactPartPath(blob, "up/1", 3), `${blob}/uploads/up%2F1/3`)
    assert.ok(ArtifactUploadSchema.safeParse({ upload: "up-1", part_bytes: ARTIFACT_PART_BYTES, parts: [1, 2] }).success)
  })
})

test("a private automation revision names one portable file and no Thread", async () => {
  const { OutputWriteSchema } = await import("../dist/run-artifacts.js")
  const write = { series: sha("a"), occurrence: "run-1", at: 1, name: "Weather", file: "weather.html", sha256: sha("b"), bytes: 32 }
  assert.ok(OutputWriteSchema.safeParse(write).success)
  for (const file of ["../x", "x/y", "x\\y", ".env", "x:stream", "con.txt", "x."])
    assert.equal(OutputWriteSchema.safeParse({ ...write, file }).success, false)
  assert.equal(OutputWriteSchema.safeParse({ ...write, thread: "t" }).success, false)
  assert.equal(OutputWriteSchema.safeParse({ ...write, bytes: 4194305 }).success, false)
})
