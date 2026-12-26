import { randomUUID } from 'node:crypto';
import type { Notifier } from './notifier';
import type { AckResult, Repo } from './repo/Repo';
import { autoCloseAction, filingActions, reopenActions } from './scheduler';
import { canTransition } from './stateMachine';
import type { Caretaker, Ms, Ticket } from './types';

export type ServiceResult =
  | { ok: true; ticket: Ticket }
  | { ok: false; reason: 'NOT_FOUND' | 'FORBIDDEN' | 'ILLEGAL_STATE' };

export interface FileTicketInput {
  hostelId: string;
  studentId: string;
  category: string;
  subcategory: string;
}

/** Ticket lifecycle operations. Time is always passed in. */
export class TicketService {
  constructor(private readonly deps: { repo: Repo; notifier: Notifier }) {}

  /** Student files a ticket: caretakers of that hostel are notified at once, timers are planned. */
  async fileTicket(input: FileTicketInput, now: Ms): Promise<Ticket> {
    const { repo, notifier } = this.deps;
    const ticket: Ticket = {
      id: randomUUID(),
      ...input,
      status: 'OPEN',
      ownerCaretakerId: null,
      reopenCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await repo.insertTicket(ticket);
    await repo.insertActions(filingActions(ticket.id, 0, now));
    await notifier.send({ kind: 'NEW_TICKET', to: 'CARETAKERS', ticketId: ticket.id, hostelId: ticket.hostelId, at: now });
    return ticket;
  }

  /** First caretaker of the ticket's own hostel wins; everyone else is told who has it. */
  acknowledge(ticketId: string, caretaker: Caretaker, now: Ms): Promise<AckResult> {
    return this.deps.repo.acknowledge(ticketId, caretaker.id, caretaker.hostelId, now);
  }

  async markFixed(ticketId: string, caretaker: Caretaker, now: Ms): Promise<ServiceResult> {
    const { repo } = this.deps;
    const ticket = await repo.getTicket(ticketId);
    if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
    if (ticket.hostelId !== caretaker.hostelId) return { ok: false, reason: 'FORBIDDEN' };
    if (!canTransition(ticket.status, 'FIXED')) return { ok: false, reason: 'ILLEGAL_STATE' };

    const updated = await repo.transition(ticketId, 'IN_PROGRESS', 'FIXED', false, now);
    if (!updated) return { ok: false, reason: 'ILLEGAL_STATE' };
    await repo.insertActions([autoCloseAction(ticketId, updated.reopenCount, now)]);
    return { ok: true, ticket: updated };
  }

  /** Student confirms the fix; the ticket closes. */
  async confirm(ticketId: string, studentId: string, now: Ms): Promise<ServiceResult> {
    const { repo } = this.deps;
    const ticket = await repo.getTicket(ticketId);
    if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
    if (ticket.studentId !== studentId) return { ok: false, reason: 'FORBIDDEN' };
    if (!canTransition(ticket.status, 'CLOSED')) return { ok: false, reason: 'ILLEGAL_STATE' };

    const updated = await repo.transition(ticketId, 'FIXED', 'CLOSED', false, now);
    return updated ? { ok: true, ticket: updated } : { ok: false, reason: 'ILLEGAL_STATE' };
  }

  /** Student says it is not fixed: back to OPEN with a new cycle, a fresh 2-hour chain and a 24-hour deadline. */
  async reopen(ticketId: string, studentId: string, now: Ms): Promise<ServiceResult> {
    const { repo } = this.deps;
    const ticket = await repo.getTicket(ticketId);
    if (!ticket) return { ok: false, reason: 'NOT_FOUND' };
    if (ticket.studentId !== studentId) return { ok: false, reason: 'FORBIDDEN' };
    if (!canTransition(ticket.status, 'OPEN')) return { ok: false, reason: 'ILLEGAL_STATE' };

    const updated = await repo.transition(ticketId, 'FIXED', 'OPEN', true, now);
    if (!updated) return { ok: false, reason: 'ILLEGAL_STATE' };
    await repo.insertActions(reopenActions(ticketId, updated.reopenCount, now));
    await this.deps.notifier.send({
      kind: 'NEW_TICKET',
      to: 'CARETAKERS',
      ticketId,
      hostelId: updated.hostelId,
      at: now,
    });
    return { ok: true, ticket: updated };
  }
}
