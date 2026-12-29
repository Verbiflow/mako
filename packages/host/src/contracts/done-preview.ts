/** Free space on the checkout volume at the two readings. Concurrent writes and shared blocks prevent attribution. */
export interface DoneReceipt {
  state: "kept" | "retired" | "uncertain"
  reason: string
  at: number
  allocatedBytes?: number | null
  freeBefore: number | null
  freeAfter: number | null
}

export interface DoneItem {
  eligible: boolean
  reason: string
  /** Allocation of the verified item, never a promise of free space. */
  allocatedBytes: number | null
  receipt?: DoneReceipt
}

export interface CheckoutPreview extends DoneItem {
  thread: string
  generation?: string
}

export interface DonePreview extends DoneItem {
  thread: string
  scratch?: DoneItem & { generation?: string }
}
