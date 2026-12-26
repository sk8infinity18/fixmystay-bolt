import type { Ms, ScheduledAction, ShiftFn } from './types';

/**
 * Builds the function that decides how far each pending acknowledgement-track action moves.
 *
 * The system was down from `lastSweepAt` until `now`. An action created before the outage is
 * pushed later by the whole downtime; an action created during a partial outage (the app was up,
 * the sweeper was not) only by the part after it was created. Every action's total shift is
 * capped: once an action has been moved `capMs` in total, further outages no longer move it, so
 * an escalation can never be postponed indefinitely (bad heartbeat, restored backup, flapping).
 */
export function makeShiftFn(lastSweepAt: Ms, now: Ms, capMs: Ms): ShiftFn {
  return (action: ScheduledAction) => {
    const requestedMs = Math.max(0, now - Math.max(lastSweepAt, action.createdAt));
    if (requestedMs === 0) return null;
    const room = Math.max(0, capMs - action.shiftedTotalMs);
    const appliedMs = Math.min(requestedMs, room);
    return {
      at: now,
      actionId: action.id,
      type: action.type,
      requestedMs,
      appliedMs,
      capped: appliedMs < requestedMs,
      newDueAt: action.dueAt + appliedMs,
    };
  };
}
