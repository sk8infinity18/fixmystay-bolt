import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe } from 'vitest';
import { SWEEP_INTERVAL_MS } from '../src/config';
import { RecordingNotifier } from '../src/notifier';
import { MemoryRepo } from '../src/repo/memoryRepo';
import { PostgresRepo } from '../src/repo/postgresRepo';
import type { Repo } from '../src/repo/Repo';
import { SCHEMA_SQL, TRUNCATE_SQL } from '../src/repo/schema';
import { TicketService } from '../src/service';
import { runSweep, type SweepResult } from '../src/sweeper';
import type { Caretaker, Ms, Notification } from '../src/types';

/** Connection string of a throwaway local test database. Read from the environment only; never write credentials in code. */
export const DATABASE_URL = process.env.DATABASE_URL;

/** 22:00 IST on 21 Dec 2026, written in UTC (IST is UTC+5:30). All test times are offsets from this. */
export const T0: Ms = Date.UTC(2026, 11, 21, 16, 30);

export const INPUT = { hostelId: 'H1', studentId: 'S1', category: 'Carpentry', subcategory: 'Door hinge' };
export const CARETAKER: Caretaker = { id: 'C1', hostelId: 'H1' };

export interface Harness {
  backend: 'memory' | 'postgres';
  repo: Repo;
  /** A second repository handle on the same data: a second sweeper process in the Postgres case. */
  repo2: Repo;
  notifier: RecordingNotifier;
  service: TicketService;
  setHeartbeat(ms: Ms | null): Promise<void>;
  /** One real sweep at `now`, heartbeat untouched. Use this when the test is about outages. */
  sweep(now: Ms): Promise<SweepResult>;
  /** Fast-forward: pretend the previous sweep was 30 seconds ago, then sweep. No outage can be detected. */
  tick(now: Ms): Promise<SweepResult>;
  /** Sweep every 30 seconds from `from` (exclusive) to `to` (inclusive), like the real scheduler. */
  sweepEvery30s(from: Ms, to: Ms): Promise<void>;
  sent(kind?: Notification['kind']): Notification[];
}

let warned = false;

/** Runs the same tests against the in-memory store and against real PostgreSQL. */
export function describeBoth(title: string, define: (h: () => Harness) => void): void {
  const withPostgres = Boolean(DATABASE_URL) && !process.env.SKIP_PG;
  if (!withPostgres && !warned) {
    warned = true;
    console.warn('DATABASE_URL is not set (or SKIP_PG is set): running against the in-memory store only. See README to include PostgreSQL.');
  }
  const backends: Array<'memory' | 'postgres'> = withPostgres ? ['memory', 'postgres'] : ['memory'];

  for (const backend of backends) {
    describe(`${title} [${backend}]`, () => {
      let pool: Pool | undefined;
      let current!: Harness;

      beforeAll(async () => {
        if (backend === 'postgres') {
          pool = new Pool({ connectionString: DATABASE_URL, max: 20 });
          await pool.query(SCHEMA_SQL);
        }
      });

      afterAll(async () => {
        await pool?.end();
      });

      beforeEach(async () => {
        const notifier = new RecordingNotifier();
        let repo: Repo;
        let repo2: Repo;
        let force: (ms: Ms | null) => Promise<void>;

        if (backend === 'memory') {
          const m = new MemoryRepo();
          repo = m;
          repo2 = m;
          force = async (ms) => m.forceHeartbeat(ms);
        } else {
          await pool!.query(TRUNCATE_SQL);
          const p1 = new PostgresRepo(pool!);
          repo = p1;
          repo2 = new PostgresRepo(pool!);
          force = (ms) => p1.forceHeartbeat(ms);
        }

        const service = new TicketService({ repo, notifier });
        const sweep = (now: Ms) => runSweep({ repo, notifier }, now);

        current = {
          backend,
          repo,
          repo2,
          notifier,
          service,
          setHeartbeat: force,
          sweep,
          tick: async (now) => {
            await force(now - SWEEP_INTERVAL_MS);
            return sweep(now);
          },
          sweepEvery30s: async (from, to) => {
            for (let t = from + SWEEP_INTERVAL_MS; t <= to; t += SWEEP_INTERVAL_MS) await sweep(t);
          },
          sent: (kind) => notifier.sent.filter((n) => !kind || n.kind === kind),
        };
      });

      define(() => current);
    });
  }
}
