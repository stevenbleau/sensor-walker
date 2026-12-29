# Coding rules for this repo (app-code project: sensor walker)

This repo is run by A-Team (`dev/agents`). The director, roles, playbook and project state live there.
This file is for whoever writes code here (the app-engineer role, on Fable).

**The spec is `sensor-walker-plan.md`. Read all of it before your first change.** `BRIEF.md` holds the
team decisions made on top of it. Where they disagree, ask the director.

## Layout
```
firmware/     PlatformIO project (ESP32, Arduino framework)
supabase/     migrations, ingest function, database tests
web/          static web app (Vite, React, TypeScript)
simulator/    fake device and historical data generator
docs/         setup, calibration and wiring notes
qa/           verdict.json and reports (qa-critic only)
```

## Rules
- Do one milestone task at a time. Touch only the folders the task names.
- Use the definitions in section 5 of the plan the same way everywhere. Never average averages:
  store sums and walking seconds, then divide.
- Items marked **[assumed]** in the plan live in config, not in code.
- Every acceptance check in the milestone gets an automated test. Say which test covers which check.
- Check current Supabase, GitHub Pages and library docs before relying on version-specific behavior.
- Secrets: never commit Wi-Fi details, walker tokens or the Supabase secret key (plan section 9).
  `firmware/include/secrets.h` and `.env*` are ignored; commit only the `*.example` files. Never read `.env`.
- Hardware: never report a hardware test as passed. Only Steven runs those and gives the result.
- Not a medical device: no advice, no interpretation, no "better" or "worse" labels.
- Simulated data is always labeled as simulated and easy to delete.
- Web app look: Telo app tokens and styles (see `BRIEF.md`). Behavior and wording come from the plan.
- Do not create accounts, spend money, deploy, or make anything public. Ask the director.
- Commit only on your branch in your worktree. Never commit on main, never push, never force anything,
  never `rm -rf`, `git reset --hard`, `git clean` or `sudo`.

Finish by reporting: branch, what was built, each acceptance check with the test that proves it and its
result, anything you were unsure about.
