import { Pool, types } from 'pg';
import { ACK_TRACK } from '../scheduler';
import type { Ms, ScheduledAction, ShiftFn, ShiftRecord, Ticket, TicketStatus } from '../types';
import type { AckResult, Repo } from './Repo';

// BIGINT columns hold epoch milliseconds, which fit safely in a JS number.
types.setTypeParser(20, (v) => Number(v));

/* eslint-disable @typescript-eslint/no-explicit-any */
function rowToTicket(r: any): Ticket {
  return {
    id: r.id,
    hostelId: r.hostel_id,
    studentId: r.student_id,
    category: r.category,
    subcategory: r.subcategory,
    status: r.status,
    ownerCaretakerId: r.owner_caretaker_id,
    reopenCount: r.reopen_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function rowToAction(r: any): ScheduledAction {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    cycle: r.cycle,
    type: r.type,
    dueAt: r.due_at,
    status: r.status,
    claimedAt: r.claimed_at,
    doneAt: r.done_at,
    shiftedTotalMs: r.shifted_total_ms,
    createdAt: r.created_at,
  };
}

function rowToShift(r: any): ShiftRecord {
  return {
    at: r.at,
    actionId: r.action_id,
    type: r.type,
    requestedMs: r.requested_ms,
    appliedMs: r.applied_ms,
    capped: r.capped,
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class PostgresRepo implements Repo {
  constructor(private readonly pool: Pool) {}

  /** Test hook: set (or clear) the heartbeat directly. */
  async forceHeartbeat(ms: Ms | null): Promise<void> {
    if (ms === null) {
      await this.pool.query('DELETE FROM sweeper_state');
      return;
    }
    await this.pool.query(
      `INSERT INTO sweeper_state (id, last_sweep_at) VALUES (1, $1::bigint)
       ON CONFLICT (id) DO UPDATE SET last_sweep_at = EXCLUDED.last_sweep_at`,
      [ms],
    );
  }

  async insertTicket(t: Ticket): Promise<void> {
    await this.pool.query(
      `INSERT INTO tickets (id, hostel_id, student_id, category, subcategory, status,
                            owner_caretaker_id, reopen_count, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::bigint,$10::bigint)`,
      [t.id, t.hostelId, t.studentId, t.category, t.subcategory, t.status, t.ownerCaretakerId, t.reopenCount, t.createdAt, t.updatedAt],
    );
  }

  async getTicket(id: string): Promise<Ticket | null> {
    const r = await this.pool.query('SELECT * FROM tickets WHERE id = $1', [id]);
    return r.rows[0] ? rowToTicket(r.rows[0]) : null;
  }

  async acknowledge(ticketId: string, caretakerId: string, hostelId: string, now: Ms): Promise<AckResult> {
    // One conditional UPDATE: the status check, the hostel check and the write happen together,
    // so of any number of simultaneous callers exactly one gets a row back.
    const won = await this.pool.query(
      `UPDATE tickets
          SET status = 'IN_PROGRESS', owner_caretaker_id = $2, updated_at = $4::bigint
        WHERE id = $1 AND hostel_id = $3 AND status = 'OPEN'
        RETURNING *`,
      [ticketId, caretakerId, hostelId, now],
    );
    if (won.rows[0]) return { ok: true, ticket: rowToTicket(won.rows[0]) };

    const current = await this.getTicket(ticketId);
    if (!current) return { ok: false, reason: 'NOT_FOUND' };
    if (current.hostelId !== hostelId) return { ok: false, reason: 'WRONG_HOSTEL' };
    return { ok: false, reason: 'NOT_OPEN', status: current.status, ownerCaretakerId: current.ownerCaretakerId };
  }

  async transition(
    ticketId: string,
    from: TicketStatus,
    to: TicketStatus,
    reopen: boolean,
    now: Ms,
  ): Promise<Ticket | null> {
    const r = await this.pool.query(
      `UPDATE tickets
          SET status = $3,
              updated_at = $4::bigint,
              owner_caretaker_id = CASE WHEN $5::boolean THEN NULL ELSE owner_caretaker_id END,
              reopen_count = reopen_count + CASE WHEN $5::boolean THEN 1 ELSE 0 END
        WHERE id = $1 AND status = $2
        RETURNING *`,
      [ticketId, from, to, now, reopen],
    );
    return r.rows[0] ? rowToTicket(r.rows[0]) : null;
  }

  async insertActions(actions: ScheduledAction[]): Promise<void> {
    if (actions.length === 0) return;
    const cols = 8;
    const values: unknown[] = [];
    const rows = actions.map((a, i) => {
      values.push(a.id, a.ticketId, a.cycle, a.type, a.dueAt, a.status, a.shiftedTotalMs, a.createdAt);
      const b = i * cols;
      return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5}::bigint,$${b + 6},$${b + 7}::bigint,$${b + 8}::bigint)`;
    });
    await this.pool.query(
      `INSERT INTO scheduled_actions (id, ticket_id, cycle, type, due_at, status, shifted_total_ms, created_at)
       VALUES ${rows.join(',')}
       ON CONFLICT (id) DO NOTHING`,
      values,
    );
  }

  async claimDue(now: Ms, leaseMs: Ms, limit: number): Promise<ScheduledAction[]> {
    // FOR UPDATE SKIP LOCKED: rows another sweeper is claiming right now are skipped, not waited for.
    const r = await this.pool.query(
      `UPDATE scheduled_actions
          SET status = 'CLAIMED', claimed_at = $1::bigint
        WHERE id IN (
          SELECT id FROM scheduled_actions
           WHERE (status = 'PENDING' AND due_at <= $1::bigint)
              OR (status = 'CLAIMED' AND claimed_at <= $1::bigint - $2::bigint)
           ORDER BY due_at
           LIMIT $3
           FOR UPDATE SKIP LOCKED
        )
        RETURNING *`,
      [now, leaseMs, limit],
    );
    return r.rows.map(rowToAction).sort((a, b) => a.dueAt - b.dueAt);
  }

  async finishAction(id: string, status: 'DONE' | 'SKIPPED', now: Ms): Promise<void> {
    await this.pool.query(
      'UPDATE scheduled_actions SET status = $2, done_at = $3::bigint WHERE id = $1',
      [id, status, now],
    );
  }

  async getLastSweepAt(): Promise<Ms | null> {
    const r = await this.pool.query('SELECT last_sweep_at FROM sweeper_state WHERE id = 1');
    return r.rows[0] ? (r.rows[0].last_sweep_at as number) : null;
  }

  async getLastUnstableAlertAt(): Promise<Ms | null> {
    const r = await this.pool.query('SELECT last_unstable_at FROM alert_state WHERE id = 1');
    return r.rows[0] ? (r.rows[0].last_unstable_at as number) : null;
  }

  async setLastUnstableAlertAt(at: Ms): Promise<void> {
    await this.pool.query(
      `INSERT INTO alert_state (id, last_unstable_at) VALUES (1, $1::bigint)
       ON CONFLICT (id) DO UPDATE SET last_unstable_at = EXCLUDED.last_unstable_at`,
      [at],
    );
  }

  async advanceHeartbeat(
    observed: Ms | null,
    now: Ms,
    shift?: ShiftFn,
  ): Promise<{ won: boolean; shifts: ShiftRecord[] }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Compare-and-set. A concurrent caller blocks on the row lock until we commit, then its
      // WHERE no longer matches and it loses.
      const cas =
        observed === null
          ? await client.query(
              `INSERT INTO sweeper_state (id, last_sweep_at) VALUES (1, $1::bigint)
               ON CONFLICT (id) DO NOTHING RETURNING id`,
              [now],
            )
          : await client.query(
              `UPDATE sweeper_state SET last_sweep_at = $1::bigint
                WHERE id = 1 AND last_sweep_at = $2::bigint RETURNING id`,
              [now, observed],
            );
      if (cas.rowCount === 0) {
        await client.query('ROLLBACK');
        return { won: false, shifts: [] };
      }

      const shifts: ShiftRecord[] = [];
      if (shift) {
        const pending = await client.query(
          `SELECT * FROM scheduled_actions
            WHERE status = 'PENDING' AND type = ANY($1::text[])
            ORDER BY id
            FOR UPDATE`,
          [ACK_TRACK],
        );
        for (const row of pending.rows) {
          const update = shift(rowToAction(row));
          if (!update) continue;
          await client.query(
            `UPDATE scheduled_actions
                SET due_at = $2::bigint, shifted_total_ms = shifted_total_ms + $3::bigint
              WHERE id = $1`,
            [update.actionId, update.newDueAt, update.appliedMs],
          );
          await client.query(
            `INSERT INTO shift_log (at, action_id, type, requested_ms, applied_ms, capped)
             VALUES ($1::bigint,$2,$3,$4::bigint,$5::bigint,$6)`,
            [update.at, update.actionId, update.type, update.requestedMs, update.appliedMs, update.capped],
          );
          shifts.push({
            at: update.at,
            actionId: update.actionId,
            type: update.type,
            requestedMs: update.requestedMs,
            appliedMs: update.appliedMs,
            capped: update.capped,
          });
        }
      }

      await client.query('COMMIT');
      return { won: true, shifts };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listActions(ticketId: string): Promise<ScheduledAction[]> {
    const r = await this.pool.query(
      'SELECT * FROM scheduled_actions WHERE ticket_id = $1 ORDER BY due_at, id',
      [ticketId],
    );
    return r.rows.map(rowToAction);
  }

  async listShiftLog(): Promise<ShiftRecord[]> {
    const r = await this.pool.query('SELECT * FROM shift_log ORDER BY id');
    return r.rows.map(rowToShift);
  }
}
