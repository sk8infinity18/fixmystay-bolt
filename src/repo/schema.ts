/** PostgreSQL schema. All timestamps are BIGINT UTC epoch milliseconds. */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS tickets (
  id                 TEXT PRIMARY KEY,
  hostel_id          TEXT NOT NULL,
  student_id         TEXT NOT NULL,
  category           TEXT NOT NULL,
  subcategory        TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('OPEN','IN_PROGRESS','FIXED','CLOSED')),
  owner_caretaker_id TEXT,
  reopen_count       INTEGER NOT NULL DEFAULT 0,
  created_at         BIGINT NOT NULL,
  updated_at         BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_actions (
  id               TEXT PRIMARY KEY,
  ticket_id        TEXT NOT NULL REFERENCES tickets(id),
  cycle            INTEGER NOT NULL,
  type             TEXT NOT NULL,
  due_at           BIGINT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('PENDING','CLAIMED','DONE','SKIPPED')),
  claimed_at       BIGINT,
  done_at          BIGINT,
  shifted_total_ms BIGINT NOT NULL DEFAULT 0,
  created_at       BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS scheduled_actions_due ON scheduled_actions (status, due_at);

CREATE TABLE IF NOT EXISTS sweeper_state (
  id            INTEGER PRIMARY KEY CHECK (id = 1),
  last_sweep_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_state (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  last_unstable_at  BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_log (
  id           BIGSERIAL PRIMARY KEY,
  at           BIGINT NOT NULL,
  action_id    TEXT NOT NULL,
  type         TEXT NOT NULL,
  requested_ms BIGINT NOT NULL,
  applied_ms   BIGINT NOT NULL,
  capped       BOOLEAN NOT NULL
);
`;

export const TRUNCATE_SQL =
  'TRUNCATE tickets, scheduled_actions, sweeper_state, alert_state, shift_log RESTART IDENTITY CASCADE';
