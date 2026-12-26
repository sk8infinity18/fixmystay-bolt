// All durations are milliseconds. All timestamps in this codebase are UTC epoch milliseconds.
// Conversion to IST (UTC+5:30) happens only at display time, outside this bolt.

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

// Sweeper behaviour
export const SWEEP_INTERVAL_MS = 30 * SECOND;
export const OUTAGE_THRESHOLD_MS = 90 * SECOND; // a gap longer than this between sweeps is an outage
export const SHIFT_CAP_MS = 3 * HOUR; // total an action may be pushed later by outages
export const UNSTABLE_ALERT_WINDOW_MS = 24 * HOUR; // at most one unstable-service alert per this window
export const CLAIM_LEASE_MS = 2 * MINUTE; // a claim older than this is treated as a crashed sweeper
export const CLAIM_BATCH = 100;

// Acknowledgement chain, measured from filing (or from reopening)
export const ACK_REMINDER_OFFSETS = [2 * HOUR, 2 * HOUR + 30 * MINUTE, 3 * HOUR] as const;
export const CHIEF_WARDEN_UNACKED_OFFSET = 3 * HOUR + 30 * MINUTE;

// Resolution deadlines
export const DEADLINE_MS = 48 * HOUR; // from filing
export const REOPEN_DEADLINE_MS = 24 * HOUR; // from reopening
export const CHIEF_WARDEN_FOLLOWUP_MS = 24 * HOUR; // after the deadline alert fires

// Student side
export const AUTO_CLOSE_MS = 3 * DAY; // after a ticket is marked Fixed
