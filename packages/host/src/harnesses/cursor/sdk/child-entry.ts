import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** The SDK's child Mako runs, beside this file in the build. Apart from the client, so a reader of it loads nothing else. */
export function cursorSdkChildEntry(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "child.js")
}
