# Sensor walker prototype

Firmware, database and web app for a folding two-wheel walker with sensors. A tracking prototype.
It is not a medical device.

- Spec: `sensor-walker-plan.md`. Team decisions: `BRIEF.md`. Coding rules: `AGENTS.md`.
- How to run the checks: `docs/checks.md`.
- Database and upload contract: `docs/database.md`.
- Simulated data (fake device, one-year history, local login): `docs/simulator.md`.
- Web app (run it locally, what is not built yet): `docs/web.md`.
- Firmware (layout, tests, what could not be tested without a board): `docs/firmware.md`.
- Bench day: wiring `docs/wiring.md`, step by step `docs/bench.md`, hosted Supabase project `docs/hosted.md`.

Built so far: milestone 1 (database and ingest, running locally), milestone 2 (simulator),
milestone 3 (web app on simulated data, local only) and milestone 4 (firmware logic, tested without
hardware; nothing has run on a real board yet). `npm install`, then `npm run check:m1`,
`npm run check:m2`, `npm run check:m4`, `npm run check:live` and `npm run check:m3`. Run `check:m3` last: it leaves the
simulated year loaded.

Live feed (2026-12-29): the web app opens on a Live page, and the walker uploads once a second
while awake. To watch it with no hardware: `npm run web:dev`, sign in, then `npm run sim:live` in
another terminal (`docs/simulator.md`). What live uploads cost: `docs/firmware.md`.
