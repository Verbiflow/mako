import { basename, dirname, isAbsolute, join, relative } from "node:path"
import { copyNewFile } from "@mako/lazy/clone-file"
import { mapLimit } from "@mako/protocol/map-limit"
import { diskFiles as files } from "../base/physical-files.js"

/** A Linux install owns an empty stage under the key lock. Claim every
 * directory exclusively so no entry needs a destination probe. */
export async function copyInstallSeed(from: string, to: string): Promise<void> {
  const source = await files.realpath(from)
  const target = join(await files.realpath(dirname(to)), basename(to))
  const path = relative(source, target)
  if (!isAbsolute(path) && path !== ".." && !path.startsWith("../")) throw new Error(`Cannot copy ${from} into itself.`)
  await copyDirectory(from, to)
}

async function copyDirectory(from: string, to: string): Promise<void> {
  const info = await files.lstat(from)
  if (!info.isDirectory()) throw new Error(`Expected an install folder at ${from}.`)
  await files.mkdir(to)
  // Finish each batch before descending. Nested package folders must
  // never multiply the number of writes or outlive a failed build.
  const directories = await mapLimit(await files.readdir(from), 8, async (name) => {
    const source = join(from, name)
    const target = join(to, name)
    const entry = await files.lstat(source)
    if (entry.isDirectory()) return name
    if (entry.isSymbolicLink()) await files.symlink(await files.readlink(source), target)
    else if (entry.isFile()) {
      await copyNewFile(source, target, files)
      await files.chmod(target, entry.mode)
    } else {
      throw new Error(`Cannot copy ${entry.isFIFO() ? "FIFO" : "special file"} at ${source}.`)
    }
    return undefined
  })
  for (const name of directories) {
    if (!name) continue
    const source = join(from, name)
    await copyDirectory(source, join(to, name))
  }
  await files.chmod(to, info.mode)
}
