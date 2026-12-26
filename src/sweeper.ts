import { CLAIM_BATCH, CLAIM_LEASE_MS, OUTAGE_THRESHOLD_MS, SHIFT_CAP_MS, UNSTABLE_ALERT_WINDOW_MS } from './config';
import type { Notifier } from './notifier';
import { makeShiftFn } from './outage';
import type { Repo } from './repo/Repo';
import { isRelevant, overdueFollowUp, recipientFor } from './scheduler';
import type { Ms, ScheduledAction, ShiftRecord } from './types';

export interface SweeperDeps {
  repo: Repo;
  notifier: Notifier;
}

export interface SweepResult {
  /** The gap since the previous sweep exceeded the outage threshold. */
  outageDetected: boolean;
  /** An outage was seen, but another sweeper won the heartbeat and handles it; this one stood down. */
  lostOutageRace: boolean;
  shifts: ShiftRecord[];
  done: number;
  skipped: number;
  errors: number;
}

/**
 * One pass of the sweeper. `now` is passed in, never read from a clock, so tests drive time directly.
 * In production this is called every 30 seconds with the current UTC time.
 */
export async function runSweep(deps: SweeperDeps, now: Ms): Promise<SweepResult> {
  const { repo, notifier } = deps;
  const result: SweepResult = {
    outageDetected: false,
    lostOutageRace: false,
    shifts: [],
    done: 0,
    skipped: 0,
    errors: 0,
  };

  // 1. Heartbeat: how long since the last successful sweep?
  const observed = await repo.getLastSweepAt();
  const gap = observed === null ? 0 : now - observed;
  const outage = observed !== null && gap > OUTAGE_THRESHOLD_MS;
  result.outageDetected = outage;

  // 2. Advance the heartbeat. If this was an outage, shift the acknowledgement-track actions in the
  //    same transaction, before anything is claimed.
  const advance = await repo.advanceHeartbeat(
    observed,
    now,
    outage ? makeShiftFn(observed!, now, SHIFT_CAP_MS) : undefined,
  );
  result.shifts = advance.shifts;

  if (!advance.won && outage) {
    // Another sweeper is applying the shift. Do not claim anything until it has finished.
    result.lostOutageRace = true;
    return result;
  }

  // 3. An outage longer than the cap cannot be fully absorbed: tell the tech team (once, by the winner).
  if (advance.won && outage && gap > SHIFT_CAP_MS) {
    await notifier.send({ kind: 'MAJOR_OUTAGE', to: 'TECH_TEAM', at: now });
  }

  // 3b. A shorter outage that still pushed some action to its cap means the service is unstable
  //     (for example flapping). Lower severity than a major outage; tell the tech team, at most once per
  //     window. Only the heartbeat winner gets here, so there is no race. The time is recorded after
  //     sending: a crash in between can cause a duplicate alert, never a missed one.
  if (advance.won && outage && gap <= SHIFT_CAP_MS) {
    const capped = advance.shifts.filter((s) => s.capped).length;
    if (capped > 0) {
      const last = await repo.getLastUnstableAlertAt();
      if (last === null || now - last >= UNSTABLE_ALERT_WINDOW_MS) {
        await notifier.send({ kind: 'UNSTABLE_SERVICE', to: 'TECH_TEAM', at: now, detail: { cappedActions: capped, outageMs: gap } });
        await repo.setLastUnstableAlertAt(now);
      }
    }
  }

  // 4. Claim and process everything that is due.
  for (;;) {
    const claimed = await repo.claimDue(now, CLAIM_LEASE_MS, CLAIM_BATCH);
    for (const action of claimed) {
      try {
        const performed = await processAction(deps, action, now);
        if (performed) result.done += 1;
        else result.skipped += 1;
      } catch {
        // Left CLAIMED on purpose: the lease expires and a later sweep retries it.
        result.errors += 1;
      }
    }
    if (claimed.length < CLAIM_BATCH) break;
  }

  return result;
}

/** Returns true if the action was performed, false if it was skipped as no longer relevant. */
async function processAction(deps: SweeperDeps, action: ScheduledAction, now: Ms): Promise<boolean> {
  const { repo, notifier } = deps;
  const ticket = await repo.getTicket(action.ticketId);

  // Stale cycle (ticket was reopened since) or the ticket has moved on: nothing to do.
  if (!ticket || action.cycle !== ticket.reopenCount || !isRelevant(action.type, ticket.status)) {
    await repo.finishAction(action.id, 'SKIPPED', now);
    return false;
  }

  if (action.type === 'AUTO_CLOSE') {
    const closed = await repo.transition(ticket.id, 'FIXED', 'CLOSED', false, now);
    await repo.finishAction(action.id, closed ? 'DONE' : 'SKIPPED', now);
    return closed !== null;
  }

  const to = recipientFor(action.type);
  if (to) {
    await notifier.send({ kind: action.type, to, ticketId: ticket.id, hostelId: ticket.hostelId, at: now });
  }

  if (action.type === 'DEADLINE_ALERT') {
    // Idempotent insert: if a crash makes this action run twice, the follow-up is still created once.
    await repo.insertActions([overdueFollowUp(action, now)]);
  }

  await repo.finishAction(action.id, 'DONE', now);
  return true;
}
