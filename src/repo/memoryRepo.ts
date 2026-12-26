import { isAckTrack } from '../scheduler';
import type { Ms, ScheduledAction, ShiftFn, ShiftRecord, ShiftUpdate, Ticket, TicketStatus } from '../types';
import type { AckResult, Repo } from './Repo';

function toRecord(u: ShiftUpdate): ShiftRecord {
  return {
    at: u.at,
    actionId: u.actionId,
    type: u.type,
    requestedMs: u.requestedMs,
    appliedMs: u.appliedMs,
    capped: u.capped,
  };
}

/**
 * In-memory implementation used for fast tests. Each method body runs without awaiting, so under
 * JavaScript's single thread every method is atomic, matching what the PostgreSQL version gets from SQL.
 */
export class MemoryRepo implements Repo {
  private tickets = new Map<string, Ticket>();
  private actions = new Map<string, ScheduledAction>();
  private lastSweepAt: Ms | null = null;
  private shiftLog: ShiftRecord[] = [];
  private lastUnstableAlertAt: Ms | null = null;

  /** Test hook: set the heartbeat directly. */
  forceHeartbeat(ms: Ms | null): void {
    this.lastSweepAt = ms;
  }

  async insertTicket(ticket: Ticket): Promise<void> {
    this.tickets.set(ticket.id, { ...ticket });
  }

  async getTicket(id: string): Promise<Ticket | null> {
    const t = this.tickets.get(id);
    return t ? { ...t } : null;
  }

  async acknowledge(ticketId: string, caretakerId: string, hostelId: string, now: Ms): Promise<AckResult> {
    const t = this.tickets.get(ticketId);
    if (!t) return { ok: false, reason: 'NOT_FOUND' };
    if (t.hostelId !== hostelId) return { ok: false, reason: 'WRONG_HOSTEL' };
    if (t.status !== 'OPEN') {
      return { ok: false, reason: 'NOT_OPEN', status: t.status, ownerCaretakerId: t.ownerCaretakerId };
    }
    t.status = 'IN_PROGRESS';
    t.ownerCaretakerId = caretakerId;
    t.updatedAt = now;
    return { ok: true, ticket: { ...t } };
  }

  async transition(
    ticketId: string,
    from: TicketStatus,
    to: TicketStatus,
    reopen: boolean,
    now: Ms,
  ): Promise<Ticket | null> {
    const t = this.tickets.get(ticketId);
    if (!t || t.status !== from) return null;
    t.status = to;
    t.updatedAt = now;
    if (reopen) {
      t.ownerCaretakerId = null;
      t.reopenCount += 1;
    }
    return { ...t };
  }

  async insertActions(actions: ScheduledAction[]): Promise<void> {
    for (const a of actions) {
      if (!this.actions.has(a.id)) this.actions.set(a.id, { ...a });
    }
  }

  async claimDue(now: Ms, leaseMs: Ms, limit: number): Promise<ScheduledAction[]> {
    const due = [...this.actions.values()]
      .filter(
        (a) =>
          (a.status === 'PENDING' && a.dueAt <= now) ||
          (a.status === 'CLAIMED' && a.claimedAt !== null && a.claimedAt <= now - leaseMs),
      )
      .sort((x, y) => x.dueAt - y.dueAt)
      .slice(0, limit);
    for (const a of due) {
      a.status = 'CLAIMED';
      a.claimedAt = now;
    }
    return due.map((a) => ({ ...a }));
  }

  async finishAction(id: string, status: 'DONE' | 'SKIPPED', now: Ms): Promise<void> {
    const a = this.actions.get(id);
    if (!a) return;
    a.status = status;
    a.doneAt = now;
  }

  async getLastSweepAt(): Promise<Ms | null> {
    return this.lastSweepAt;
  }

  async advanceHeartbeat(
    observed: Ms | null,
    now: Ms,
    shift?: ShiftFn,
  ): Promise<{ won: boolean; shifts: ShiftRecord[] }> {
    if (this.lastSweepAt !== observed) return { won: false, shifts: [] };
    this.lastSweepAt = now;
    const shifts: ShiftRecord[] = [];
    if (shift) {
      for (const a of this.actions.values()) {
        if (a.status !== 'PENDING' || !isAckTrack(a.type)) continue;
        const update = shift(a);
        if (!update) continue;
        a.dueAt = update.newDueAt;
        a.shiftedTotalMs += update.appliedMs;
        const record = toRecord(update);
        this.shiftLog.push(record);
        shifts.push(record);
      }
    }
    return { won: true, shifts };
  }

  async getLastUnstableAlertAt(): Promise<Ms | null> {
    return this.lastUnstableAlertAt;
  }

  async setLastUnstableAlertAt(at: Ms): Promise<void> {
    this.lastUnstableAlertAt = at;
  }

  async listActions(ticketId: string): Promise<ScheduledAction[]> {
    return [...this.actions.values()]
      .filter((a) => a.ticketId === ticketId)
      .sort((x, y) => x.dueAt - y.dueAt || x.id.localeCompare(y.id))
      .map((a) => ({ ...a }));
  }

  async listShiftLog(): Promise<ShiftRecord[]> {
    return this.shiftLog.map((r) => ({ ...r }));
  }
}
