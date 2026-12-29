/** Free space on the checkout volume at the two readings. Concurrent writes and shared blocks prevent attribution. */
export interface DoneReceipt {
  state: "kept" | "retired" | "uncertain"
  reason: string
  at: number
  freeBefore: number | null
  freeAfter: number | null
}

export interface DonePreview {
  thread: string
  eligible: boolean
  reason: string
  /** Allocation of this checkout alone, never a promise of free space. */
  allocatedBytes: number | null
  receipt?: DoneReceipt
}
