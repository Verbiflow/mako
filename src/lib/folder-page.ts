/**
 * Rows a folder shows before "More". The same count for every folder:
 * selecting a project must not grow it and shrink the one you came from.
 */
export const FOLDER_LEAD_ROWS = 4
/** Each press of "More" reveals this many further rows. */
export const PAGE_ROWS = 5

/** Page the complete ordered list. Fins hang below their parent and don't take a slot. */
export function folderPage<Row>(rows: readonly Row[], pages: number) {
  const visible = rows.slice(0, FOLDER_LEAD_ROWS + pages * PAGE_ROWS)
  return { visible, more: rows.length - visible.length }
}
