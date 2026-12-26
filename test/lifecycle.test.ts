import { expect, it } from 'vitest';
import { DAY, HOUR, MINUTE } from '../src/config';
import { CARETAKER, describeBoth, INPUT, T0 } from './harness';

describeBoth('ticket lifecycle and timers', (h) => {
  it('filing notifies the hostel caretakers at once and plans the timers', async () => {
    const t = await h().service.fileTicket(INPUT, T0);

    expect(h().sent()).toEqual([
      { kind: 'NEW_TICKET', to: 'CARETAKERS', ticketId: t.id, hostelId: 'H1', at: T0 },
    ]);
    const due = Object.fromEntries((await h().repo.listActions(t.id)).map((a) => [a.type, a.dueAt]));
    expect(due).toEqual({
      REMINDER_1: T0 + 2 * HOUR,
      REMINDER_2: T0 + 2 * HOUR + 30 * MINUTE,
      REMINDER_3: T0 + 3 * HOUR,
      CHIEF_WARDEN_UNACKED: T0 + 3 * HOUR + 30 * MINUTE,
      DEADLINE_ALERT: T0 + 48 * HOUR,
    });
  });

  it('[T2] unacknowledged: three reminders, then the chief warden at 3h30', async () => {
    const t = await h().service.fileTicket(INPUT, T0);

    await h().tick(T0 + 2 * HOUR - MINUTE);
    expect(h().sent().map((n) => n.kind)).toEqual(['NEW_TICKET']);

    await h().tick(T0 + 2 * HOUR);
    await h().tick(T0 + 2 * HOUR + 30 * MINUTE);
    await h().tick(T0 + 3 * HOUR);
    expect(h().sent().map((n) => n.kind)).toEqual(['NEW_TICKET', 'REMINDER_1', 'REMINDER_2', 'REMINDER_3']);
    expect(h().sent('REMINDER_3')[0]).toMatchObject({ to: 'CARETAKERS', ticketId: t.id, at: T0 + 3 * HOUR });

    await h().tick(T0 + 3 * HOUR + 30 * MINUTE);
    expect(h().sent('CHIEF_WARDEN_UNACKED')).toEqual([
      { kind: 'CHIEF_WARDEN_UNACKED', to: 'CHIEF_WARDEN', ticketId: t.id, hostelId: 'H1', at: T0 + 3 * HOUR + 30 * MINUTE },
    ]);
  });

  it('[T3] acknowledged at 00:12, after reminder 1: the later reminders are skipped', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().tick(T0 + 2 * HOUR); // 00:00 IST, reminder 1
    expect((await h().service.acknowledge(t.id, CARETAKER, T0 + 2 * HOUR + 12 * MINUTE)).ok).toBe(true);

    await h().tick(T0 + 2 * HOUR + 30 * MINUTE);
    await h().tick(T0 + 3 * HOUR);
    await h().tick(T0 + 3 * HOUR + 30 * MINUTE);

    expect(h().sent().map((n) => n.kind)).toEqual(['NEW_TICKET', 'REMINDER_1']);
    const status = Object.fromEntries((await h().repo.listActions(t.id)).map((a) => [a.type, a.status]));
    expect(status).toMatchObject({
      REMINDER_1: 'DONE',
      REMINDER_2: 'SKIPPED',
      REMINDER_3: 'SKIPPED',
      CHIEF_WARDEN_UNACKED: 'SKIPPED',
    });
  });

  it('[T3] acknowledged before reminder 1: every reminder is skipped', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    await h().tick(T0 + 4 * HOUR);
    expect(h().sent().map((n) => n.kind)).toEqual(['NEW_TICKET']);
  });

  it('[T4] the 48-hour deadline alert fires while In progress; the chief warden follows 24 hours later', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);

    await h().tick(T0 + 48 * HOUR - MINUTE);
    expect(h().sent('DEADLINE_ALERT')).toHaveLength(0);

    await h().tick(T0 + 48 * HOUR);
    expect(h().sent('DEADLINE_ALERT')).toEqual([
      { kind: 'DEADLINE_ALERT', to: 'CARETAKERS', ticketId: t.id, hostelId: 'H1', at: T0 + 48 * HOUR },
    ]);
    const followUp = (await h().repo.listActions(t.id)).find((a) => a.type === 'CHIEF_WARDEN_OVERDUE');
    expect(followUp?.dueAt).toBe(T0 + 72 * HOUR);

    await h().tick(T0 + 72 * HOUR - MINUTE);
    expect(h().sent('CHIEF_WARDEN_OVERDUE')).toHaveLength(0);
    await h().tick(T0 + 72 * HOUR);
    expect(h().sent('CHIEF_WARDEN_OVERDUE')).toHaveLength(1);
    expect(h().sent('CHIEF_WARDEN_OVERDUE')[0]).toMatchObject({ to: 'CHIEF_WARDEN' });
  });

  it('[T4] fixed before the deadline: no deadline alert', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    await h().service.markFixed(t.id, CARETAKER, T0 + 40 * HOUR);
    await h().tick(T0 + 72 * HOUR);
    expect(h().sent('DEADLINE_ALERT')).toHaveLength(0);
    expect(h().sent('CHIEF_WARDEN_OVERDUE')).toHaveLength(0);
  });

  it('[T4] fixed after the deadline alert: the chief warden follow-up is skipped', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    await h().tick(T0 + 48 * HOUR);
    await h().service.markFixed(t.id, CARETAKER, T0 + 50 * HOUR);
    await h().tick(T0 + 72 * HOUR);
    expect(h().sent('CHIEF_WARDEN_OVERDUE')).toHaveLength(0);
  });

  it('[T5] reopened ticket: fresh 2-hour chain, 24-hour deadline, old cycle ignored', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    await h().service.markFixed(t.id, CARETAKER, T0 + 10 * HOUR);
    const reopened = await h().service.reopen(t.id, 'S1', T0 + 20 * HOUR);
    expect(reopened).toMatchObject({ ok: true, ticket: { status: 'OPEN', reopenCount: 1, ownerCaretakerId: null } });

    const cycle1 = (await h().repo.listActions(t.id)).filter((a) => a.cycle === 1);
    const due = Object.fromEntries(cycle1.map((a) => [a.type, a.dueAt]));
    expect(due.REMINDER_1).toBe(T0 + 22 * HOUR); // 2 hours after reopening
    expect(due.DEADLINE_ALERT).toBe(T0 + 44 * HOUR); // 24 hours after reopening, not 48

    await h().tick(T0 + 22 * HOUR);
    // The cycle-0 reminder 1 (long overdue) must not fire as well.
    expect(h().sent('REMINDER_1')).toHaveLength(1);

    await h().tick(T0 + 44 * HOUR);
    await h().tick(T0 + 48 * HOUR); // when the original cycle's 48-hour alert would have been due
    expect(h().sent('DEADLINE_ALERT')).toHaveLength(1);
    expect(h().sent('DEADLINE_ALERT')[0]!.at).toBe(T0 + 44 * HOUR);
  });

  it('auto-close: a Fixed ticket the student ignores closes after 3 days', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    await h().service.markFixed(t.id, CARETAKER, T0 + 10 * HOUR);

    await h().tick(T0 + 10 * HOUR + 3 * DAY - MINUTE);
    expect((await h().repo.getTicket(t.id))?.status).toBe('FIXED');
    await h().tick(T0 + 10 * HOUR + 3 * DAY);
    expect((await h().repo.getTicket(t.id))?.status).toBe('CLOSED');
  });

  it('auto-close is skipped when the student confirmed first, or reopened', async () => {
    const a = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(a.id, CARETAKER, T0 + HOUR);
    await h().service.markFixed(a.id, CARETAKER, T0 + 2 * HOUR);
    expect((await h().service.confirm(a.id, 'S1', T0 + 3 * HOUR)).ok).toBe(true);

    const b = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(b.id, CARETAKER, T0 + HOUR);
    await h().service.markFixed(b.id, CARETAKER, T0 + 2 * HOUR);
    await h().service.reopen(b.id, 'S1', T0 + 3 * HOUR);

    await h().tick(T0 + 2 * HOUR + 3 * DAY);
    expect((await h().repo.getTicket(a.id))?.status).toBe('CLOSED');
    expect((await h().repo.getTicket(b.id))?.status).toBe('OPEN'); // not closed behind the student's back
  });

  it('refuses moves the state machine does not allow, and moves by the wrong person', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    expect(await h().service.markFixed(t.id, CARETAKER, T0 + HOUR)).toEqual({ ok: false, reason: 'ILLEGAL_STATE' });
    expect(await h().service.confirm(t.id, 'S1', T0 + HOUR)).toEqual({ ok: false, reason: 'ILLEGAL_STATE' });
    expect(await h().service.reopen(t.id, 'S1', T0 + HOUR)).toEqual({ ok: false, reason: 'ILLEGAL_STATE' });

    await h().service.acknowledge(t.id, CARETAKER, T0 + HOUR);
    expect(await h().service.markFixed(t.id, { id: 'X', hostelId: 'H2' }, T0 + 2 * HOUR)).toEqual({
      ok: false,
      reason: 'FORBIDDEN',
    });
    await h().service.markFixed(t.id, CARETAKER, T0 + 2 * HOUR);
    expect(await h().service.confirm(t.id, 'SOMEONE_ELSE', T0 + 3 * HOUR)).toEqual({ ok: false, reason: 'FORBIDDEN' });
    expect(await h().service.reopen('missing', 'S1', T0)).toEqual({ ok: false, reason: 'NOT_FOUND' });
  });
});
