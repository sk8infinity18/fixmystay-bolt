# Bolt log: FixMyStay timer engine, ticket state machine, acknowledgement logic

Pattern: Plan-Execute. AI plans, I review, AI executes, I validate.

## 1. AI plans (first draft)

Scope: ticket state machine, acknowledgement (first caretaker wins), escalation timers via a 30-second sweeper, outage handling, in TypeScript with PostgreSQL and Vitest. 13 tests planned:

| # | Test |
|---|---|
| T1 | Illegal state transitions are rejected |
| T2 | Unacknowledged ticket: reminders at 2h, 2h30, 3h, chief warden email at 3h30 |
| T3 | Acknowledged ticket: later reminders are skipped |
| T4 | 48h deadline alert fires even while In progress; chief warden follows 24h later |
| T5 | Reopen: 24h deadline, 2h acknowledgement again, stale actions from the old cycle skipped |
| T6 | Concurrent acknowledgements: exactly one wins |
| T7 | Caretaker from another hostel is rejected |
| T8 | Several sweepers at once: no duplicate sends |
| T9 | Outage 23:40 to 01:30: reminder 1 moves from 00:00 to 01:50, and the rest follow |
| T10 | Outage does not move the 48h deadline or auto-close |
| T11 | Gap under 90 s is not an outage |
| T12 | Outage shift capped at 3 hours in total per action; major-outage flag |
| T13 | Sweeper crash mid-sweep: action recovered after a lease expires |
| T14 | Added after review (B6): unstable-service alert to the tech team |

## 2. I review (my changes to the plan)

| # | AI draft | My change | Reason |
|---|---|---|---|
| B1 | After an outage, resume timers by their remaining time | Shift reminders by the downtime (my 23:40 / 01:30 / 01:50 example) | Caretakers are not woken by a pile of overdue alerts at the moment the system returns; the 2-hour acknowledgement window is preserved |
| B2 | Cap each outage gap separately | Cap the total shift per action at 3 hours | A flapping system could otherwise postpone an escalation forever |
| B3 | Shift every planned action | Shift only the acknowledgement track; the 48h deadline and auto-close stay put | The 2-day promise is made to students and must not slip because of our outage |
| B4 | Over 3 hours down: just keep shifting | Treat it as a major incident owned by the tech team; tell students separately (caretaker, notice, SMS) to go to caretakers in person | Customer obsession: an outage must not delay repairs |
| B5 | Lease/crash-recovery test as an optional extra | Kept as T13 after asking whether it is necessary | Losing an escalation silently is worse than sending a duplicate |
| B6 | Flapping outages that total over 3 hours are only listed as a known limitation | Tech team is notified of them as a separate issue, at lower severity than a major outage | Flapping hides itself (reminders still arrive) and short outages may not trip the external monitor; the tech team should hear about it once, not per action |

## 3. AI executes

- 12 source files, 5 test files and a test harness (about 1,570 lines in all, of which about 1,020 are source).
- Every suite runs against an in-memory store and real PostgreSQL 16, so the two cannot drift apart.
- Time is passed in, never read from a clock, so tests move time directly.

## 4. I validate

| Check | Result |
|---|---|
| `tsc --noEmit` (strict) | Clean |
| `vitest run` | 69 of 69 passed with PostgreSQL (43 on the in-memory store alone) |
| Repeated 5 times after the last change | 69 of 69 every time, no flakiness |
| Mutation checks (broke the code on purpose, expect failures) | Caught every time, see below |

| Deliberate bug | Tests that failed (of 69, with PostgreSQL) |
|---|---|
| Stale-cycle check removed | 2 |
| 3-hour cap removed | 8 |
| Deadline alert also shifted by outages | 4 |
| Hostel check removed from acknowledge (PostgreSQL) | 1 |
| Claim lease removed (PostgreSQL) | 1 |
| Outage threshold lowered to 10 s | 12 |
| Reminder relevance check removed | 8 |
| Unstable-service alert removed | 4 |
| Unstable-service 24-hour limit removed | 4 |
| Unstable-service alert also sent for a major outage | 2 |
| Unstable-service alert sent on every shift, not only capped ones | 2 |

Each bug is a one-line change, re-measured on both stores; a bug in shared logic fails each test twice, once per store.

Note: the PostgreSQL run used my own workspace instance, not the PostgreSQL on my computer. The same command (`npm test`) should be run locally before submitting.

## Limitations I know about

1. Moving a ticket's state and inserting its follow-up actions are two separate database calls, not one transaction. A crash between them could leave, for example, a Fixed ticket without its auto-close action. Fix: one transaction.
2. The outage shift uses the full gap between sweeps; it does not subtract the normal 30 seconds. A reminder can arrive up to 30 seconds later than the strict arithmetic. It matches my 01:50 example.
3. Notifications go to a recording stub. Real push and email delivery are out of scope.
4. Out of the bolt: the duplicate-ticket rule, ratings, the monthly summary, sign-in, and all screens.
5. Ticket volume (about 240 a day across 22 hostels) is an assumption, not measured; no load test was run.
6. No credentials are stored in the code. The PostgreSQL tests read the connection string of a throwaway local database from the `DATABASE_URL` environment variable; without it the tests run on the in-memory store only (43 tests).
7. The unstable-service alert fires when a shorter outage pushes some action to its 3-hour limit, at most once per 24 hours. It is raised by the sweeper after recovery, so it cannot warn during an outage; the external uptime monitor and the watchdog (COE action 5) cover that.
8. If the sweeper crashes between sending an alert and recording its time, the alert can be sent twice. This is deliberate: a duplicate is preferred to a miss.
