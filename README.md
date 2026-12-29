# Sensor walker prototype

Firmware, database and web app for a folding two-wheel walker with sensors. A tracking prototype.
It is not a medical device.

- Spec: `sensor-walker-plan.md`. Team decisions: `BRIEF.md`. Coding rules: `AGENTS.md`.
- How to run the checks: `docs/checks.md`.
- Database and upload contract: `docs/database.md`.
- Simulated data (fake device, one-year history, local login): `docs/simulator.md`.
- Web app (run it locally, what is not built yet): `docs/web.md`.

Built so far: milestone 1 (database and ingest, running locally), milestone 2 (simulator) and
milestone 3 (web app on simulated data, local only). `npm install`, then `npm run check:m1`,
`npm run check:m2` and `npm run check:m3`, in that order.
