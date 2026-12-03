import type { ReactNode } from "react"
import type { CodeChunk } from "@/lib/code-chunk"
import { LazyFailed } from "./lazy-failed"

/**
 * A piece of the desk read as code of its own (`chunk`) the first time it draws: in the frame it's asked for once its
 * code is here (read on idle after the first paint, `desk/pieces.ts`), `fallback` until then, and the failure line
 * with Reload if the code can't arrive. Never a Suspense boundary, which would hold its fallback for 300 ms.
 */
export function CodePiece<Module>({ code, what, fallback = null, children }: { code: CodeChunk<Module>; what: string; fallback?: ReactNode; children: (module: Module) => ReactNode }) {
  const module = code.use()
  const failed = code.useFailed()
  if (module) return children(module)
  if (failed) return <LazyFailed what={what} />
  void code.read().catch(() => undefined)
  return fallback
}
