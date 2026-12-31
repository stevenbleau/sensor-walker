// Every value the simulator assumes, in one place. Nothing here is secret.
// Simulated data is not a measurement of anything: it exists to exercise the database and the web app.

// Plan section 5. These must equal the row in public.app_config: the simulator works out its own
// expected totals from them, independently of the database, and simulator/tests/02_history.test.mjs
// fails if the two ever differ.
export const definitions = {
  movingWindowSeconds: 2, // [assumed] moving: a wheel counted within the last 2 seconds
  inUseMinLb: 4, // in use: either back leg over 4 lb ...
  inUseWindowSeconds: 10, // ... or a wheel moved in the last 10 seconds
  walkGapSeconds: 60, // [assumed] a walk continues across gaps under 60 seconds
  minWalkSeconds: 10, // [assumed] a walk has at least 10 walking seconds (as built in milestone 1)
  enoughDataMinutes: 10, // [assumed] enough data: at least 10 minutes of walking
};

// Plan section 6, normal operation and sleep.
export const device = {
  firmware: "0.1.0-sim", // marks every upload as coming from the simulator
  batchIntervalSeconds: 300, // upload every 5 minutes during use
  sleepAfterIdleSeconds: 120, // sleep after 2 minutes with no use
  loadPollSeconds: 5, // asleep: check the load cells every 5 seconds
  checkInIntervalSeconds: 3600, // asleep: connect once an hour
  maxSamplesPerUpload: 1500, // a backlog is sent in several uploads (ingest allows 5000)
  maxEventsPerUpload: 400, // ingest allows 500
  autoZero: { stillSeconds: 60, withinLb: 2, steadyRangeLb: 0.5 }, // plan section 6, zeroing
  distancePerCountMm: 50, // plan section 4, until the measured 10 m walk
  poundsStep: 0.1, // readings are sent to a tenth of a pound
};

// The one-year history. Change the seed for different data; the same seed and end date give the same data.
export const history = {
  seed: 20261228,
  days: 365, // ends on the walker's local "today"
  timeZone: "America/Chicago", // has daylight saving changes, which milestone 3 must display
  label: "Simulated walker",

  // THE KNOWN TREND. Average weight while walking (left + right back leg, pounds) is aimed at
  //   target(day) = startLb + (endLb - startLb) * day / (days - 1),  day = 0 .. days - 1
  // a straight fall from 124.0 lb on the first day to 106.0 lb on the last (about -0.0495 lb a day).
  // The numbers follow the plan's own examples ("Average 118 lb this week", "Last week: 124 lb").
  trend: { startLb: 124, endLb: 106 },
  dayNoiseSdLb: 2, // each day's own level differs from the target (plan: "changes of 2 lb are normal")
  sessionNoiseSdLb: 1.5, // each session differs from the day's level
  secondNoiseSdLb: 5, // second-to-second scatter while walking
  standingFactor: 1.15, // standing reads higher than walking (plan section 12)
  liftChance: 0.002, // share of walking seconds with the back legs lifted (about zero or slightly negative)
  stalledSecondChance: 0.01, // share of walking seconds in which neither wheel happened to count

  // Day kinds.
  missingDayShare: 0.03, // scattered days with no data at all
  missingBlockDays: 14, // plus one two-week gap, so at least one whole calendar week is empty
  quietDayShare: 0.08, // days with too little walking for "enough data"
  quietWalkingSeconds: [60, 420], // total moving time on a quiet day (always under 10 minutes)

  // Normal days: 3 to 6 sessions between 07:00 and 21:00 local time, very different lengths.
  sessionsPerDay: [3, 6],
  dayWindowHours: [7, 21],
  sessionMedianSeconds: 240, // moving time per session is log-normal around this ...
  sessionSpread: 0.9, // ... so a day mixes sub-minute trips with walks of 20 minutes and more
  sessionSecondsRange: [25, 1500],
  normalDayMinWalkingSeconds: 720, // normal days are topped up to at least 12 minutes of moving

  // Size. About 25 minutes of walking a day gives roughly 0.6 million per-second samples for the year
  // (the plan's 3 hours a day would be about 4 million). Small enough for the check to run in a couple
  // of minutes and to use only a few megabytes, while every day still has realistic walks.
};

// The live fake device (`npm run sim:live`): one upload a second in real time, like firmware 0.5.0
// with UPLOAD_INTERVAL_S 1. It runs this loop again and again. The device's own rules decide when
// it sleeps (2 minutes with no use), so the hands-off phase is longer than that. [assumed] all of it
// Every stretch of use begins with a stand-up spike and ends with a sit-down spike (`spike`): the
// sit-down takes the first seconds of the hands-off phase and the stand-up its last seconds, so
// the walks and the lean are the same seconds as before.
export const live = {
  firmware: "0.5.0-sim",       // marks every upload as coming from the simulator
  loop: [
    { kind: "walk", seconds: 90 },
    { kind: "lean", seconds: 20 },   // a pause, leaning on the walker, wheels still
    { kind: "walk", seconds: 60 },
    { kind: "idle", seconds: 175 },  // hands off: awake and not in use for about 2 minutes, then asleep for about 45 s
  ],                               // the next loop's first wheel count wakes it
  walkingLb: 106,                  // left + right back leg while walking: where the simulated year ends
  standingFactor: 1.15,            // leaning reads higher than walking (plan section 12)
  scatterLb: 5,                    // second-to-second scatter while walking
  leftShare: 0.52,                 // the left leg's share of the weight
  countsPerSecond: 13,             // per wheel: about 1.45 mph at 50 mm a count
  // Sit to stand (Steven, 2026-12-30: "spike with weight right when starting and stopping usage
  // ... probably 3-8 seconds").
  spike: {
    seconds: [3, 8],               // [assumed] each spike lasts 3 to 8 whole seconds, a different length each time: Steven's "probably 3-8 seconds"
    peakFactor: [1.4, 1.8],        // [assumed] the push at its highest, as a factor of walkingLb: 148 to 191 lb on the two back legs, which keeps each cell under the 110 lb the bench test loads it to (plan section 10, milestone 6) and far under its 441 lb (200 kg, plan section 4)
    standPeakAt: 0.25,             // [assumed] a stand-up peaks a quarter of the way in: a fast rise, then an easing fall to the walking level
    sitPeakAt: 0.6,                // [assumed] a sit-down peaks past its middle: an easing rise as he lowers himself, then a fast drop to hands off
    readingsPerSecond: 10,         // a sample is the mean of that second's readings, as the firmware averages its HX711 (plan section 6)
  },
  uploadTimeoutMs: 4000,           // give up on one upload after this; its samples go with the next
  maxSamplesPerUpload: 300,        // a backlog drains 5 minutes an upload
};

// The window for the live fake device (`npm run sim:gui`). [assumed] all of it
export const gui = {
  window: { width: 860, height: 680 },     // the small app window Chrome opens
  pageGoneSeconds: 10,                     // the window was closed: stop this long after its connection ends
  openGraceSeconds: 60,                    // opened a window and no page ever connected: stop
  hostedMinutes: 15,                       // a hosted project: he stops after this long unless --minutes says otherwise
  extendMinutes: 15,                       // the "15 more minutes" button
  speedWindowSeconds: 5,                   // speed looks back this far, as the Live page does (liveSpeedWindowSeconds)
  localLiveUrl: "http://localhost:5173/#/live",   // `npm run web:dev`
  mmPerFoot: 304.8,
  mmPerMile: 1_609_344,
};

// Local login for the web app in milestone 3. The password is generated at run time.
export const login = {
  email: "simulated-user@example.test",
};

// Where the simulator writes things that must not be committed (git-ignored).
export const localDir = "simulator/.local";
