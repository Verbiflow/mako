import { open, type FileHandle } from "node:fs/promises"

/** How much of a file one read takes. */
const CHUNK_BYTES = 1024 * 1024

/**
 * `bytes` of a file from `start`, as a request's body that reads a chunk only when the request asks for one. A Node file
 * stream given to `fetch` is read ahead of the network, and an upload of a few hundred MB held 170 MB more as it went
 * (2026-12-08); read on demand, the host's memory stays where it was however large the file.
 */
export function fileSpan(path: string, start: number, bytes: number): ReadableStream<Uint8Array> {
  let handle: FileHandle | undefined
  let at = start
  const end = start + bytes
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      handle ??= await open(path, "r")
      const wanted = Math.min(CHUNK_BYTES, end - at)
      if (wanted <= 0) {
        await handle.close()
        controller.close()
        return
      }
      const chunk = Buffer.allocUnsafe(wanted)
      const { bytesRead } = await handle.read(chunk, 0, wanted, at)
      if (bytesRead === 0) {
        await handle.close()
        controller.error(new Error(`${path} ended ${end - at} bytes early`))
        return
      }
      at += bytesRead
      controller.enqueue(chunk.subarray(0, bytesRead))
    },
    async cancel() {
      await handle?.close()
    },
  }, { highWaterMark: 0 })
}
