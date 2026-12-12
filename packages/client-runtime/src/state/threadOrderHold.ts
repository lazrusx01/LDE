// @effect-diagnostics globalDate:off -- the hold re-reads the list's sections at the wall clock, like the list.

export interface PendingThreadOrderHold {
  /** Rechecks the hold; false once the rows no longer match it. */
  readonly isPending: () => boolean;
  /** Marks the moves sent; the hold ends when the server's keys confirm them. */
  readonly complete: () => void;
  readonly cancel: () => void;
}
