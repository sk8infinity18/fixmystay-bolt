import { expect, it } from 'vitest';
import { CLAIM_LEASE_MS, HOUR, SECOND } from '../src/config';
import { runSweep } from '../src/sweeper';
import { describeBoth, INPUT, T0 } from './harness';

describeBoth('sweeper safety', (h) => {
  it('[T8] three sweepers run at once: every action is sent exactly once', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push((await h().service.fileTicket(INPUT, T0)).id);

    const now = T0 + 2 * HOUR;
    await h().setHeartbeat(now - 30 * SECOND);
    const notifier = h().notifier;
    await Promise.all([
      runSweep({ repo: h().repo, notifier }, now),
      runSweep({ repo: h().repo2, notifier }, now),
      runSweep({ repo: h().repo2, notifier }, now),
    ]);

    const reminders = h().sent('REMINDER_1');
    expect(reminders).toHaveLength(30);
    expect(new Set(reminders.map((n) => n.ticketId))).toEqual(new Set(ids));
  });

  it('[T13] a sweeper that crashes mid-sweep loses nothing: the claim expires and the action is sent', async () => {
    await h().service.fileTicket(INPUT, T0);
    const now = T0 + 2 * HOUR;
    await h().setHeartbeat(now - 30 * SECOND);

    // Simulated crash: the action is claimed but the sweeper dies before sending or finishing it.
    const claimed = await h().repo.claimDue(now, CLAIM_LEASE_MS, 10);
    expect(claimed.map((a) => a.type)).toEqual(['REMINDER_1']);

    await h().tick(now + 30 * SECOND); // the claim is still fresh: leave it alone
    expect(h().sent('REMINDER_1')).toHaveLength(0);

    await h().tick(now + CLAIM_LEASE_MS + SECOND); // the claim has expired: pick it up
    expect(h().sent('REMINDER_1')).toHaveLength(1);

    await h().tick(now + 2 * CLAIM_LEASE_MS); // and it is not sent a second time
    expect(h().sent('REMINDER_1')).toHaveLength(1);
  });

  it('the first sweep ever just records the heartbeat and shifts nothing', async () => {
    await h().service.fileTicket(INPUT, T0);
    const r = await h().sweep(T0 + HOUR);
    expect(r).toMatchObject({ outageDetected: false, shifts: [] });
    expect(await h().repo.getLastSweepAt()).toBe(T0 + HOUR);
  });
});
