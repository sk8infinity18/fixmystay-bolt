import { describe, expect, it } from 'vitest';
import { assertTransition, canTransition, IllegalTransitionError } from '../src/stateMachine';
import type { TicketStatus } from '../src/types';

const ALL: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'FIXED', 'CLOSED'];
const LEGAL = new Set(['OPEN>IN_PROGRESS', 'IN_PROGRESS>FIXED', 'FIXED>CLOSED', 'FIXED>OPEN']);

describe('[T1] ticket state machine', () => {
  for (const from of ALL) {
    for (const to of ALL) {
      const legal = LEGAL.has(`${from}>${to}`);
      it(`${from} -> ${to} is ${legal ? 'allowed' : 'rejected'}`, () => {
        expect(canTransition(from, to)).toBe(legal);
        if (legal) expect(() => assertTransition(from, to)).not.toThrow();
        else expect(() => assertTransition(from, to)).toThrow(IllegalTransitionError);
      });
    }
  }

  it('CLOSED is final', () => {
    for (const to of ALL) expect(canTransition('CLOSED', to)).toBe(false);
  });
});
