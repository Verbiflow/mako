import { createHash, randomBytes } from "node:crypto"
import { appendFile, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { NativeStores } from "../dist/read-only-sqlite.js"
import { RecordStore } from "../dist/record-store.js"

/**
 * A process for record-durability.mjs to kill: it appends a turn to the session `<home>/<id>.jsonl` and captures it,
 * again and again, saying `captured <bytes> <sha>` once each capture returns. It never stops on its own; the parent
 * sends SIGKILL.
 *
 *   node record-durability-child.mjs <folder> <home> <id>
 */

const [folder, home, id] = process.argv.slice(2)
const file = join(home, `${id}.jsonl`)
const lines = (count) => Array.from({ length: count }, () => `${JSON.stringify({ type: "assistant", text: randomBytes(48).toString("base64"), pad: "x".repeat(200) })}\n`).join("")
const store = new RecordStore(folder, new NativeStores(true))
await writeFile(file, "")
for (;;) {
  await appendFile(file, lines(20))
  await store.capture({ harness: "fixture", nativeId: id, home, records: { roots: [{ name: "fixture", path: home }], files: [file], databases: [] } })
  const bytes = await readFile(file)
  process.stdout.write(`captured ${bytes.length} ${createHash("sha256").update(bytes).digest("hex")}\n`)
}
