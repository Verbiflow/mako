import "./lib/scratch-git.mjs"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Git } from "@mako/git"
import { ArtifactPreviews } from "@mako/host/workspaces/artifact-previews"
import { ConversationFiles } from "@mako/host/workspaces/files"

// A conversation's file reader (and the folder index a name found by its suffix builds) is let go five seconds after
// its last read, by a timer. It was let go only by a later read, so the last readers kept their indexes for good.
const root = await mkdtemp(join(tmpdir(), "mako-file-readers-idle-"))
try {
  const folders = [join(root, "one"), join(root, "two")]
  for (const folder of folders) {
    await mkdir(join(folder, "deep", "down"), { recursive: true })
    await writeFile(join(folder, "deep", "down", "notes.md"), "found by its name")
    execFileSync("git", ["init", "-q"], { cwd: folder })
    execFileSync("git", ["add", "-A"], { cwd: folder })
  }
  const files = new ConversationFiles(new Git(), new ArtifactPreviews(() => []))
  const held = () => files.readers
  for (const folder of folders) assert.equal((await files.read(folder, "notes.md")).contents, "found by its name")
  assert.equal(held(), 2, "readers are shared between reads close together")
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  // A read keeps its own reader; the other's timer runs on.
  await files.read(folders[0]!, "notes.md")
  await new Promise((resolve) => setTimeout(resolve, 3_500))
  assert.equal(held(), 1, "a reader nobody read for five seconds is let go without another read")
  await new Promise((resolve) => setTimeout(resolve, 2_000))
  assert.equal(held(), 0, "the last reader is let go too")
  // A reader let go reads again when asked.
  assert.equal((await files.read(folders[1]!, "notes.md")).contents, "found by its name")
  files.close()
  assert.equal(held(), 0)
  console.log("Conversation file readers: shared while read, let go five seconds after the last read by a timer")
} finally {
  await rm(root, { recursive: true, force: true })
}
