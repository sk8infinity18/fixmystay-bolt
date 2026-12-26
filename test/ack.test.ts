import { expect, it } from 'vitest';
import { HOUR } from '../src/config';
import { CARETAKER, describeBoth, INPUT, T0 } from './harness';

describeBoth('acknowledgement', (h) => {
  it('[T6] ten caretakers acknowledge at the same moment: exactly one wins and the rest see who has it', async () => {
    const t = await h().service.fileTicket(INPUT, T0);
    const caretakers = Array.from({ length: 10 }, (_, i) => ({ id: `C${i + 1}`, hostelId: 'H1' }));

    const results = await Promise.all(caretakers.map((c) => h().service.acknowledge(t.id, c, T0 + HOUR)));

    const winners = results.filter((r) => r.ok);
    expect(winners).toHaveLength(1);
    const winnerId = winners[0]!.ok ? winners[0]!.ticket.ownerCaretakerId : null;
    expect(winnerId).toMatch(/^C\d+$/);

    for (const r of results.filter((x) => !x.ok)) {
      expect(r).toMatchObject({ ok: false, reason: 'NOT_OPEN', status: 'IN_PROGRESS', ownerCaretakerId: winnerId });
    }
    const stored = await h().repo.getTicket(t.id);
    expect(stored).toMatchObject({ status: 'IN_PROGRESS', ownerCaretakerId: winnerId });
  });

  it('[T7] a caretaker from another hostel cannot acknowledge, and the ticket stays open', async () => {
    const t = await h().service.fileTicket(INPUT, T0);

    const wrong = await h().service.acknowledge(t.id, { id: 'X1', hostelId: 'H2' }, T0 + HOUR);
    expect(wrong).toEqual({ ok: false, reason: 'WRONG_HOSTEL' });
    expect(await h().repo.getTicket(t.id)).toMatchObject({ status: 'OPEN', ownerCaretakerId: null });

    const missing = await h().service.acknowledge('no-such-ticket', CARETAKER, T0 + HOUR);
    expect(missing).toEqual({ ok: false, reason: 'NOT_FOUND' });

    const right = await h().service.acknowledge(t.id, CARETAKER, T0 + 2 * HOUR);
    expect(right).toMatchObject({ ok: true, ticket: { status: 'IN_PROGRESS', ownerCaretakerId: 'C1' } });
  });
});
