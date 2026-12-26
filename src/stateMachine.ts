import type { TicketStatus } from './types';

/**
 * Legal moves:
 *   OPEN        -> IN_PROGRESS   (a caretaker of the hostel acknowledges)
 *   IN_PROGRESS -> FIXED         (a caretaker marks it fixed)
 *   FIXED       -> CLOSED        (student confirms, or auto-close after 3 days)
 *   FIXED       -> OPEN          (student reopens)
 * CLOSED is final.
 */
const LEGAL: Record<TicketStatus, readonly TicketStatus[]> = {
  OPEN: ['IN_PROGRESS'],
  IN_PROGRESS: ['FIXED'],
  FIXED: ['CLOSED', 'OPEN'],
  CLOSED: [],
};

export class IllegalTransitionError extends Error {
  constructor(
    public readonly from: TicketStatus,
    public readonly to: TicketStatus,
  ) {
    super(`Illegal ticket transition ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
  }
}

export function canTransition(from: TicketStatus, to: TicketStatus): boolean {
  return LEGAL[from].includes(to);
}

export function assertTransition(from: TicketStatus, to: TicketStatus): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to);
}
