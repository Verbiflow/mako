import mimeTypes from "mime"
import { typeForPath } from "./file-preview.js"

/*
 * A file's media type by its name, from the full media type table (about 45 KB): its own module, so what only asks
 * which preview a file takes (`file-preview.ts`, which the desk reads as it starts) doesn't carry the table.
 */
export function fileMimeTypeForPath(path: string): string | undefined {
  return typeForPath(path, mimeTypes)
}
