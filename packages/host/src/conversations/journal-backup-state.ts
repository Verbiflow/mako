import { z } from "zod"

const Digest = z.string().regex(/^[0-9a-f]{64}$/)

/**
 * What this device last sent of one journal and read back from the account. Kept apart from the backup's own code
 * (`journal-backup.ts`), which only its worker loads, so the host's start reads this schema without it.
 */
export const JournalBackupStateSchema = z.lazy(() => z.object({
  /** The journal file's signature when it was read (`journalSignature`); a different one is read again. */
  signature: z.string(),
  rows: z.object({ bytes: z.number().int().nonnegative(), sha256: Digest, seq: z.number().int().min(-1) }),
  header: z.object({ sha256: Digest, seq: z.number().int().min(-1) }),
  verifiedAt: z.number(),
}))
export type JournalBackupState = z.infer<typeof JournalBackupStateSchema>
