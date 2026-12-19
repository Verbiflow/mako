/**
 * The record name a journal's backup takes in a device's originals, keyed by its conversation: a record of Mako's own
 * beside the harnesses' Sessions, never a harness or a Session. The history inventory, the reading copies and the
 * account's Thread index leave it out, and a reader skips one another device listed.
 */
export const JOURNAL_RECORDS = "mako-journal"

/** Whether a record's harness name is a journal backup's (`JOURNAL_RECORDS`) rather than a harness's Session. */
export function isJournalRecords(harness: string): boolean {
  return harness === JOURNAL_RECORDS
}
