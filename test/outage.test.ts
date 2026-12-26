import { expect, it } from 'vitest';
import { DAY, HOUR, MINUTE, SECOND, SHIFT_CAP_MS } from '../src/config';
import type { ScheduledAction } from '../src/types';
import { CARETAKER, describeBoth, INPUT, T0, type Harness } from './harness';

/** Files a ticket at `from`, then keeps the system flapping (a sweep 2 minutes after the last) until caps are hit. */
async function flapFrom(h: Harness, from: number): Promise<number> {
  await h.service.fileTicket(INPUT, from);
  await h.setHeartbeat(from);
  let now = from;
  for (let i = 0; i < 120; i++) {
    now += 2 * MINUTE;
    await h.sweep(now);
  }
  return now;
}

const dueByType = (actions: ScheduledAction[]) => Object.fromEntries(actions.map((a) => [a.type, a.dueAt]));

describeBoth('outage handling', (h) => {
  it('[T9] down from 23:40 to 01:30: the acknowledgement chain moves later by the downtime', async () => {
    const t = await h().service.fileTicket(INPUT, T0); // 22:00 IST
    await h().setHeartbeat(null);
    await h().sweep(T0 + 100 * MINUTE); // 23:40 IST: last sweep before the outage

    const recovery = await h().sweep(T0 + 210 * MINUTE); // 01:30 IST: first sweep after
    expect(recovery.outageDetected).toBe(true);
    expect(recovery.shifts).toHaveLength(4);
    expect(h().sent('REMINDER_1')).toHaveLength(0); // nothing fires at 01:30

    const due = dueByType(await h().repo.listActions(t.id));
    expect(due.REMINDER_1).toBe(T0 + 230 * MINUTE); // 01:50 IST
    expect(due.REMINDER_2).toBe(T0 + 260 * MINUTE); // 02:20 IST
    expect(due.REMINDER_3).toBe(T0 + 290 * MINUTE); // 02:50 IST
    expect(due.CHIEF_WARDEN_UNACKED).toBe(T0 + 320 * MINUTE); // 03:20 IST

    await h().sweepEvery30s(T0 + 210 * MINUTE, T0 + 230 * MINUTE - 30 * SECOND);
    expect(h().sent('REMINDER_1')).toHaveLength(0);
    await h().sweepEvery30s(T0 + 230 * MINUTE - 30 * SECOND, T0 + 230 * MINUTE);
    expect(h().sent('REMINDER_1')).toEqual([
      expect.objectContaining({ kind: 'REMINDER_1', ticketId: t.id, at: T0 + 230 * MINUTE }),
    ]);
  });

  it('[T10] an outage leaves the 48-hour deadline and auto-close where they were', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().service.acknowledge(t.id, CARETAKER, T0 + 30 * MINUTE);
    await h().service.markFixed(t.id, CARETAKER, T0 + 60 * MINUTE);
    const before = dueByType(await h().repo.listActions(t.id));

    await h().setHeartbeat(null);
    await h().sweep(T0 + 100 * MINUTE);
    await h().sweep(T0 + 210 * MINUTE);

    const after = dueByType(await h().repo.listActions(t.id));
    expect(after.DEADLINE_ALERT).toBe(before.DEADLINE_ALERT);
    expect(after.DEADLINE_ALERT).toBe(T0 + 48 * HOUR);
    expect(after.AUTO_CLOSE).toBe(before.AUTO_CLOSE);
    expect(after.AUTO_CLOSE).toBe(T0 + 60 * MINUTE + 3 * DAY);
    expect((await h().repo.listShiftLog()).every((r) => r.type.startsWith('REMINDER') || r.type === 'CHIEF_WARDEN_UNACKED')).toBe(true);
  });

  it('[T11] a gap of 70 seconds is not an outage: nothing moves, nothing is logged', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    const before = dueByType(await h().repo.listActions(t.id));
    await h().setHeartbeat(null);
    await h().sweep(T0 + HOUR);

    const r = await h().sweep(T0 + HOUR + 70 * SECOND);
    expect(r.outageDetected).toBe(false);
    expect(dueByType(await h().repo.listActions(t.id))).toEqual(before);
    expect(await h().repo.listShiftLog()).toHaveLength(0);
    expect(h().sent('MAJOR_OUTAGE')).toHaveLength(0);
  });

  it('[T12] an outage longer than 3 hours is capped at 3 hours and raises a major-outage flag once', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().setHeartbeat(null);
    await h().sweep(T0 + 30 * MINUTE);

    const r = await h().sweep(T0 + 5 * HOUR + 30 * MINUTE); // 5 hours down
    expect(r.outageDetected).toBe(true);

    const actions = await h().repo.listActions(t.id);
    const ack = actions.filter((a) => ['REMINDER_1', 'REMINDER_2', 'REMINDER_3', 'CHIEF_WARDEN_UNACKED'].includes(a.type));
    expect(ack).toHaveLength(4);
    for (const a of ack) expect(a.shiftedTotalMs).toBe(SHIFT_CAP_MS);
    expect(r.shifts.every((s) => s.capped && s.requestedMs === 5 * HOUR && s.appliedMs === 3 * HOUR)).toBe(true);

    expect(h().sent('MAJOR_OUTAGE')).toEqual([{ kind: 'MAJOR_OUTAGE', to: 'TECH_TEAM', at: T0 + 5 * HOUR + 30 * MINUTE }]);
    // Escalation resumes: reminder 1 (moved from 2h to 5h) is already due and goes out in the same sweep.
    expect(h().sent('REMINDER_1')).toHaveLength(1);
    // The chief warden email moved by 3 hours only, not 5.
    expect(dueByType(actions).CHIEF_WARDEN_UNACKED).toBe(T0 + 3 * HOUR + 30 * MINUTE + 3 * HOUR);
  });

  it('[T12] repeated small gaps cannot postpone an escalation forever', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    await h().setHeartbeat(null);
    let now = T0 + 10 * MINUTE;
    await h().sweep(now);

    // The system keeps falling over: every sweep comes 2 minutes after the last, so every one looks like an outage.
    let rounds = 0;
    while (h().sent('CHIEF_WARDEN_UNACKED').length === 0 && rounds < 400) {
      now += 2 * MINUTE;
      await h().sweep(now);
      rounds += 1;
    }

    expect(rounds).toBeLessThan(400); // the chief warden was told in the end
    expect(h().sent('REMINDER_1')).toHaveLength(1);
    expect(h().sent('CHIEF_WARDEN_UNACKED')).toHaveLength(1);
    const ack = (await h().repo.listActions(t.id)).filter((a) => a.type !== 'DEADLINE_ALERT');
    for (const a of ack) expect(a.shiftedTotalMs).toBeLessThanOrEqual(SHIFT_CAP_MS);
  });

  it('a ticket filed while only the sweeper was down moves by the part of the outage after it was filed', async () => {
    const a = await h().service.fileTicket(INPUT, T0); // filed before the outage
    await h().setHeartbeat(null);
    await h().sweep(T0 + HOUR); // last sweep before the outage

    const b = await h().service.fileTicket(INPUT, T0 + 2 * HOUR); // filed while the sweeper is down
    await h().sweep(T0 + 2 * HOUR + 30 * MINUTE); // sweeper is back

    const dueA = dueByType(await h().repo.listActions(a.id));
    const dueB = dueByType(await h().repo.listActions(b.id));
    expect(dueA.REMINDER_1).toBe(T0 + 2 * HOUR + 90 * MINUTE); // moved 1h30: the whole downtime
    expect(dueB.REMINDER_1).toBe(T0 + 4 * HOUR + 30 * MINUTE); // moved 30 min: only what followed its filing
  });
  it('[T14] flapping that pushes an action to its cap alerts the tech team once, at lower severity than a major outage', async () => {
    await flapFrom(h(), T0);

    const alerts = h().sent('UNSTABLE_SERVICE');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ to: 'TECH_TEAM' });
    expect(alerts[0]!.detail!.cappedActions).toBeGreaterThan(0);
    expect(h().sent('MAJOR_OUTAGE')).toHaveLength(0);
  });

  it('[T14] at most one unstable-service alert per 24 hours', async () => {
    const end = await flapFrom(h(), T0);
    expect(h().sent('UNSTABLE_SERVICE')).toHaveLength(1);

    await flapFrom(h(), end + HOUR); // 23 hours of window still to run: suppressed
    expect(h().sent('UNSTABLE_SERVICE')).toHaveLength(1);

    await flapFrom(h(), T0 + 30 * HOUR); // more than 24 hours after the first alert: sent again
    expect(h().sent('UNSTABLE_SERVICE')).toHaveLength(2);
  });

  it('[T14] a normal outage that the cap absorbs raises no unstable-service alert', async () => {
    await h().service.fileTicket(INPUT, T0);
    await h().setHeartbeat(null);
    await h().sweep(T0 + 100 * MINUTE);
    await h().sweep(T0 + 210 * MINUTE); // the 1 h 50 min outage from T9
    expect(h().sent('UNSTABLE_SERVICE')).toHaveLength(0);
    expect(h().sent('MAJOR_OUTAGE')).toHaveLength(0);
  });

  it('[T14] one outage over 3 hours is a major outage only, not also an unstable-service alert', async () => {
    await h().service.fileTicket(INPUT, T0);
    await h().setHeartbeat(null);
    await h().sweep(T0 + 30 * MINUTE);
    await h().sweep(T0 + 5 * HOUR + 30 * MINUTE);
    expect(h().sent('MAJOR_OUTAGE')).toHaveLength(1);
    expect(h().sent('UNSTABLE_SERVICE')).toHaveLength(0);
  });
});
