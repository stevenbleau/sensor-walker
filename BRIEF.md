# Brief: sensor walker prototype

Project: `telotherapy-prototype` · Playbook: app-code · Owner: Steven · Intake 2026-12-28

## What it is
Firmware, database and web app for a folding two-wheel walker with sensors. It shows whether one person
is putting more or less weight on the walker over days to years, with speed and distance, and should feel
like a fitness tracker. It is a tracking prototype, not a medical device.

**The full spec is `sensor-walker-plan.md`** (same content as `Sensor walker project plan.pdf`, which adds
hardware mounting detail). This brief only records what the team decided on top of it.

## Project type and honesty rules
- Real prototype. Steven does all hardware work and owns all accounts.
- No hardware test is reported as passed unless Steven ran it and gave the result.
- Simulated data is always labeled as simulated and easy to delete. It is never presented as a result.

## Decisions (Steven, 2026-12-28)
- **Run through the agent team**, one milestone at a time, stopping for Steven after each (plan section 2).
- **Fable writes the code.** The app-engineer role runs on `claude-fable-5-2` and implements directly.
- **Look:** the web app takes its look from the Telo mobile app design.
  - Figma: "Telotherapy-App", page "Hi-fi – App" (file key `y99zUQ0gXxoEo7QFSlhQ1c`).
  - Code source: `dev/telo-app/design/tokens.css`, `style-guide.md`, `system.json`.
  - Screen exports: `dev/telo-app/qa/report/hf-*.png`. Closest screens: `hf-tr-02-weight-on-walker`,
    `hf-tr-01-trends`, `hf-db-01-dashboard-walker-disconnected`.
- **Where the Telo screens and the plan disagree, the plan wins.** Telo supplies visuals only. That rules
  out, from the Telo screens: "lower is better" wording, per-hand weight and left/right balance, a PT goal
  line and therapist-pinned goals, a user's name, sessions, Therapy, compete, badges, and the "All" tab.

## What to reuse from Telo
- Tokens: one hue (teal `#009AA6`, graphics and large numbers only), charcoal text, greys, flat white
  cards (radius 20, padding 20, gap 8), Plus Jakarta Sans (Medium titles, Regular details, Bold hero only).
- Card pattern: small uppercase kicker, big number with a light unit, one plain sentence, optional chip.
- Charts: thin teal line with a dark "now" dot, grey comparison series, dashed goal line, dot matrix.
- Controls: pill period switcher with a dark active pill; Chart/Table toggle (the charts' text alternative).
- The "Walker not connected · Synced 8:12 am" card, for "no check-in for over 2 hours".
- Telo components in `dev/telo-app/ui/index.jsx` are written for the Figma exporter. Do not import them;
  build this app's own React components on the same tokens.

## Milestones
As in plan section 10. Milestones 1 to 4 need no hardware; 5 to 7 are Steven's hardware tests; 8 is deploy.

## Open questions for Steven (plan section 13; none block milestones 1 to 4)
1. Which walker model, and the inside diameter of the back frame leg?
2. Which parts are bought, and is the ESP32 a WROOM?
3. Bench testing only, or will someone take it home? Who gets a login?
4. Public repository, private on GitHub Pro, or another host such as Cloudflare Pages?
5. Are the **[assumed]** values acceptable, especially 90 days of per-second data?
6. Will goals come from the user or from a therapist? If a therapist, plan for four load cells.
