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

/** Only the local checkout channels can return a verified recovery folder. Never persisted in a receipt. */
export interface CheckoutReceipt extends DoneReceipt {
  recovery?: string
}

export interface CheckoutPreview extends DoneItem {
  recovery?: string
  thread: string
  generation?: string
}

export interface DonePreview extends DoneItem {
  thread: string
  scratch?: DoneItem & { generation?: string }
}
