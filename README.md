# FixMyStay bolt: ticket state machine, acknowledgement logic and timer engine

One unit of the FixMyStay hostel maintenance tracker, built with an AI assistant using the Plan-Execute pattern. See `BOLT_LOG.md` for the plan, the reviews and the decisions.

## What is in the bolt

| Piece | File |
|---|---|
| Ticket state machine (Open, In progress, Fixed, Closed) | `src/stateMachine.ts` |
| Planned actions per ticket (reminders, escalations, deadline, auto-close) | `src/scheduler.ts` |
| Sweeper: finds due actions, claims them atomically, skips stale ones, sends | `src/sweeper.ts` |
| Outage shift with a 3-hour cap per action | `src/outage.ts` |
| Ticket operations: file, acknowledge, mark fixed, confirm, reopen | `src/service.ts` |
| Storage contract and two implementations (memory, PostgreSQL) | `src/repo/` |

Not in the bolt: screens, real push or email delivery (a recording stub stands in), college data, ratings, delay-reason notes, the monthly summary, the duplicate-ticket rule.

## Running the tests

Needs Node 22.12 or newer (the test runner requires it). PostgreSQL is optional: without it the tests run against the in-memory store only.

```bash
npm install
npm run test:memory                       # in-memory store only, no database needed
npm run typecheck
```

To run the same tests against real PostgreSQL 16 as well, create a throwaway local database and a user of your own, then pass its connection string through the environment (credentials are never stored in the code):

```bash
createdb fixmystay_test
export DATABASE_URL='postgres://<your-user>:<your-password>@localhost:5432/fixmystay_test'
npm test                                  # memory and PostgreSQL
```

On Windows PowerShell, set the variable like this instead of `export`:

```powershell
$env:DATABASE_URL = 'postgres://<your-user>:<your-password>@localhost:5432/fixmystay_test'
npm test
```

Run `npm install` in your own terminal with internet access: the test runner needs a platform-specific binary that npm downloads as an optional dependency, and an offline install silently skips it.

The tests TRUNCATE the tables in that database, so never point `DATABASE_URL` at real data.

## Design points worth knowing

- Time is always passed in (`now`), never read from a clock, so tests drive time directly.
- All timestamps are UTC epoch milliseconds. IST is for display only.
- Nothing is ever cancelled. Each planned action checks the ticket's state when it falls due and skips itself if it no longer applies.
- A claim on an action expires after 2 minutes, so a sweeper that crashes mid-sweep loses nothing.
- After an outage, acknowledgement-track actions move later by the downtime, never more than 3 hours in total per action. A single outage over 3 hours raises a major-outage notification for the tech team. A shorter outage that still hits the limit (for example flapping) raises a lower-severity unstable-service notification, at most once per 24 hours.