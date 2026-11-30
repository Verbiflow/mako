import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hostWarn } from "../base/host-log.js"
import { onWindows } from "../base/platform.js"
import type { NativePrompt } from "../harnesses/index.js"

/** What a headless run adds to its command to hand the CLI its prompt, and what it removes once the run ends. */
export interface PromptHandoff {
  /** Appended to the command's arguments: a file flag and its path, never the text. */
  args: string[]
  /** Written to the child's standard input, which is then closed. */
  stdin?: string
  release(): void
}

const NOTHING = () => {}

/**
 * The prompt goes over standard input. A CLI that reads it only from a file
 * is named `/dev/stdin`; Windows has no such path, so there it gets a file
 * in a folder of its own (made only this user's, as `mkdtemp` makes it,
 * inside the user's own temporary folder), removed by `release`.
 */
export function handOffPrompt(prompt: NativePrompt | undefined, windows = onWindows(), temporary = tmpdir()): PromptHandoff {
  if (!prompt) return { args: [], release: NOTHING }
  if (!prompt.fileFlag) return { args: [], stdin: prompt.text, release: NOTHING }
  if (!windows) return { args: [prompt.fileFlag, "/dev/stdin"], stdin: prompt.text, release: NOTHING }
  const folder = mkdtempSync(join(temporary, "mako-prompt-"))
  try {
    const file = join(folder, "prompt.txt")
    writeFileSync(file, prompt.text, { mode: 0o600, flag: "wx" })
    return { args: [prompt.fileFlag, file], release: () => remove(folder) }
  } catch (error) {
    remove(folder)
    throw error
  }
}

function remove(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true })
  } catch (error) {
    hostWarn("native", "prompt file not removed", { folder, error: error instanceof Error ? error.message : String(error) })
  }
}
