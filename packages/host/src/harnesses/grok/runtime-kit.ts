import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { arch, platform } from "node:os"
import { delimiter, dirname, join } from "node:path"
import { promisify } from "node:util"
import { brotliDecompress } from "node:zlib"
import { npmRuntimeInstall, type RuntimeKit } from "../runtime-pins.js"

const unpack = promisify(brotliDecompress)

/**
 * Grok's builds on a cloud machine. npm's platform package ships the binary brotli-compressed, and its postinstall
 * unpacks it into `~/.grok/bin`, which every version shares, so each is unpacked into its own folder instead. Grok's
 * launch finds `grok` on its PATH.
 */
export const grokRuntimeKit: RuntimeKit = {
  async install(version, dir, signal) {
    await npmRuntimeInstall([`@xai-official/grok@${version}`], dir, signal)
    const exe = platform() === "win32" ? "grok.exe" : "grok"
    const vendor = join(dir, "node_modules", "@xai-official")
    const packed = await readFile(join(vendor, `grok-${platform()}-${arch()}`, "bin", `${exe}.br`)).catch(() => {
      throw new Error(`@xai-official/grok ${version} has no build for ${platform()} ${arch()}`)
    })
    const target = join("bin", exe)
    await mkdir(join(dir, "bin"), { recursive: true })
    await writeFile(join(dir, target), await unpack(packed))
    await chmod(join(dir, target), 0o755)
    await rm(vendor, { recursive: true, force: true })
    return target
  },
  apply: (executable, env) => ({ ...env, PATH: [dirname(executable), env.PATH].filter(Boolean).join(delimiter) }),
}
