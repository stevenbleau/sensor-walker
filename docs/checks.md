# Checks

One command per milestone. Each runs every automated test for that milestone and exits 0 only if all pass.

## Milestone 1: database and ingest

```
npm run check:m1
```

It starts the local Supabase stack if needed, wipes the local database and reapplies every migration
(`supabase db reset`), then runs the tests in `supabase/tests/` against the running stack.

### Setup on a fresh clone

1. Node 20 or newer, and Docker Desktop running.
2. `npm install` (installs the Supabase CLI and the `pg` test driver into `node_modules`; nothing global).
3. `npm run check:m1`. The first run downloads about 3 GB of Docker images.
4. `npm run db:stop` when finished.

No accounts, keys or env files are needed. The local stack makes its own keys, and the tests read them
from `supabase status` at run time.

### What each test file proves

| Acceptance check (plan section 10, milestone 1) | Test file |
| --- | --- |
| Migrations create every table with Row Level Security on | `supabase/tests/01_schema.test.mjs` |
| Sending the same batch twice leaves totals unchanged | `supabase/tests/02_resend.test.mjs` |
| A wrong token is rejected | `supabase/tests/03_token.test.mjs` |
| An anonymous user can read nothing, and a user cannot see another user's walker | `supabase/tests/04_security.test.mjs` |
| A late batch updates the correct past day | `supabase/tests/05_late_batch.test.mjs` |
| Averages match hand-calculated answers, including walks of very different lengths | `supabase/tests/06_averages.test.mjs` |
| (extra) ingest validation, commands, events, retention purge, goal and baseline rules | `supabase/tests/07_contract.test.mjs` |

### Other commands

| Command | What it does |
| --- | --- |
| `npm run db:start` | Starts only the database, auth, REST, edge runtime and gateway containers |
| `npm run db:reset` | Wipes the local database and reapplies the migrations |
| `npm run test:m1` | Runs the tests without resetting |
| `npm run db:stop` | Stops the stack (data is kept in a Docker volume) |
| `npm run supabase -- <args>` | Any other Supabase CLI command, against the local stack |

### Why the CLI runs through `scripts/supabase-local.mjs`

The edge runtime container mounts `supabase/functions` from the host. This repository sits in iCloud
Drive, and on 2026-12-28 (Docker Desktop 28.0.4, Supabase CLI 3.8.0) starting that container from the
iCloud path hung and jammed the whole Docker daemon until Docker was restarted. The script copies
`supabase/config.jsonc`, `migrations/` and `functions/` to `~/.cache/sensor-walker/supabase-workdir`
before each command and points the CLI there. The repository stays the only source of truth; the copy
can be deleted at any time. Set `SENSOR_WALKER_STACK_DIR` to use a different folder.

Do not run `npx supabase start` directly from this folder while it is in iCloud Drive.
