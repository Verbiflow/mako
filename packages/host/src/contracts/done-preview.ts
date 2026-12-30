/** Free space on the checkout volume at the two readings. Concurrent writes and shared blocks prevent attribution. */
export interface DoneReceipt {
  state: "kept" | "retired" | "uncertain"
  reason: string
  at: number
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

export interface DonePreview extends DoneItem {
  thread: string
  /** The current human request on this device. Manual scratch reviews have separate receipts. */
  cleanup?: { request: string } & (
    | { state: "held" | "deferred" | "uncertain"; reason: string }
    | { state: "claimed"; checkout: DoneReceipt; scratch?: DoneReceipt }
  )
  scratch?: DoneItem & { generation?: string }
}
