import type { Ms, ScheduledAction, ShiftFn, ShiftRecord, Ticket, TicketStatus } from '../types';

export type AckResult =
  | { ok: true; ticket: Ticket }
  | { ok: false; reason: 'NOT_FOUND' }
  | { ok: false; reason: 'WRONG_HOSTEL' }
  | { ok: false; reason: 'NOT_OPEN'; status: TicketStatus; ownerCaretakerId: string | null };

/**
 * Storage contract. Every method that is described as atomic must be atomic in every
 * implementation: the engine's correctness under concurrency depends on it.
 */
export interface Repo {
  insertTicket(ticket: Ticket): Promise<void>;
  getTicket(id: string): Promise<Ticket | null>;

  /** Atomic: succeeds only if the ticket is OPEN and belongs to `hostelId`. First caller wins. */
  acknowledge(ticketId: string, caretakerId: string, hostelId: string, now: Ms): Promise<AckResult>;

  /** Atomic compare-and-set on status. Returns the updated ticket, or null if `from` no longer matched. */
  transition(ticketId: string, from: TicketStatus, to: TicketStatus, reopen: boolean, now: Ms): Promise<Ticket | null>;

  /** Idempotent: an action whose id already exists is left untouched. */
  insertActions(actions: ScheduledAction[]): Promise<void>;

  /**
   * Atomically claims due actions: PENDING with dueAt <= now, or CLAIMED with a claim older than
   * `leaseMs` (a sweeper that crashed before finishing). Concurrent callers never get the same action.
   */
  claimDue(now: Ms, leaseMs: Ms, limit: number): Promise<ScheduledAction[]>;

  finishAction(id: string, status: 'DONE' | 'SKIPPED', now: Ms): Promise<void>;

  getLastSweepAt(): Promise<Ms | null>;

  /**
   * Atomic compare-and-set of the heartbeat: succeeds only if it still equals `observed`.
   * If it succeeds and `shift` is given, applies the shift to every PENDING acknowledgement-track
   * action in the same transaction and logs each change. Exactly one concurrent caller wins.
   */
  advanceHeartbeat(
    observed: Ms | null,
    now: Ms,
    shift?: ShiftFn,
  ): Promise<{ won: boolean; shifts: ShiftRecord[] }>;

  /** When the last unstable-service alert went out (null if never). Used to send at most one per window. */
  getLastUnstableAlertAt(): Promise<Ms | null>;
  setLastUnstableAlertAt(at: Ms): Promise<void>;

  // Inspection
  listActions(ticketId: string): Promise<ScheduledAction[]>;
  listShiftLog(): Promise<ShiftRecord[]>;
}
