export type Ms = number;

export type TicketStatus = 'OPEN' | 'IN_PROGRESS' | 'FIXED' | 'CLOSED';

export interface Ticket {
  id: string;
  hostelId: string;
  studentId: string;
  category: string;
  subcategory: string;
  status: TicketStatus;
  ownerCaretakerId: string | null;
  /** 0 for the first life of the ticket; +1 each time the student reopens it. */
  reopenCount: number;
  createdAt: Ms;
  updatedAt: Ms;
}

export interface Caretaker {
  id: string;
  hostelId: string;
}

export type ActionType =
  | 'REMINDER_1'
  | 'REMINDER_2'
  | 'REMINDER_3'
  | 'CHIEF_WARDEN_UNACKED'
  | 'DEADLINE_ALERT'
  | 'CHIEF_WARDEN_OVERDUE'
  | 'AUTO_CLOSE';

export type ActionStatus = 'PENDING' | 'CLAIMED' | 'DONE' | 'SKIPPED';

export interface ScheduledAction {
  /** Deterministic: `${ticketId}:c${cycle}:${type}`, so inserting twice is harmless. */
  id: string;
  ticketId: string;
  /** Equals the ticket's reopenCount when the action was scheduled; stale cycles are skipped. */
  cycle: number;
  type: ActionType;
  dueAt: Ms;
  status: ActionStatus;
  claimedAt: Ms | null;
  doneAt: Ms | null;
  /** Total time this action has been pushed later by outage shifts (capped). */
  shiftedTotalMs: Ms;
  createdAt: Ms;
}

export type Recipient = 'CARETAKERS' | 'CHIEF_WARDEN' | 'TECH_TEAM';

export interface Notification {
  kind: ActionType | 'NEW_TICKET' | 'MAJOR_OUTAGE' | 'UNSTABLE_SERVICE';
  to: Recipient;
  ticketId?: string;
  hostelId?: string;
  at: Ms;
  /** UNSTABLE_SERVICE only: how many actions hit the cap, and the downtime that triggered it. */
  detail?: { cappedActions: number; outageMs: Ms };
}

export interface ShiftRecord {
  at: Ms;
  actionId: string;
  type: ActionType;
  requestedMs: Ms;
  appliedMs: Ms;
  capped: boolean;
}

export interface ShiftUpdate extends ShiftRecord {
  newDueAt: Ms;
}

export type ShiftFn = (action: ScheduledAction) => ShiftUpdate | null;
