// The window's page: shows what the device says and sends the button presses. The state comes
// from the simulator once a second (server-sent events); nothing here works anything out about
// the device. Every address is relative, so each request carries the run's key in its path.

import { Motion } from "./rig.js";
import { createScene } from "./scene.js";

const $ = (id) => document.getElementById(id);
const el = {
  state: $("state"), note: $("state-note"), caption: $("caption"), toggle: $("toggle"), auto: $("auto"),
  speed: $("speed"), left: $("left"), right: $("right"), session: $("session"), sessionLabel: $("session-label"),
  assumed: $("assumed"), where: $("where"), sent: $("sent"), failed: $("failed"), error: $("error"),
  limit: $("limit"), timeLeft: $("time-left"), extend: $("extend"), liveLink: $("live-link"),
  stopped: $("stopped"), stoppedWhy: $("stopped-why"),
};
const DASH = "–";
const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

const STATES = {
  walking: ["Walking", "In use, with the wheels turning. A reading goes up every second."],
  "in use, not moving": ["In use, not moving", (v) => v.handsOn
    ? "Weight on the back legs, wheels still."
    : `Hands off. It still counts as in use for ${v.inUseSeconds} seconds after the last wheel count.`],
  "awake, not in use": ["Awake, not in use", (v) => `Hands off. The walker goes to sleep after ${v.idleMinutes} idle minutes.`],
  asleep: ["Walker asleep", "It sends nothing while it sleeps and wakes when it is used."],
  starting: ["Starting", "Waiting for the first reading."],
};

// What the simulator says he is doing during a spike. The device knows only its readings.
const SPIKES = {
  stand: (v) => v.asleep
    ? `Standing up: he pushes down on the walker, wheels still. The walker is asleep until its next check for weight, every ${v.loadPollSeconds} seconds.`
    : "Standing up: he pushes down on the walker, wheels still. Then he walks.",
  sit: () => "Sitting down: he lowers himself with his weight on the walker, wheels still. Then hands off.",
};

const set = (node, text) => { if (node.textContent !== text) node.textContent = text; };

let view = null, scene = null, lastFrame = null, over = false;
const motion = new Motion();

function render(v) {
  view = v;
  const [title, note] = STATES[v.state] ?? STATES.starting;
  const ended = v.limit?.expired;
  set(el.state, title);
  // During a sit-to-stand spike the note is the simulator's: what he is doing. The title stays the device's own word.
  const spike = SPIKES[v.doing];
  set(el.note, v.stopped ? "The uploads have stopped. Close this window, fix what is below, and start it again." : ended
    ? (v.asleep ? "Time is up. The walker is asleep and the uploads have stopped." : "Time is up. He has stopped. The walker goes to sleep after its idle time, then the uploads stop.")
    : spike ? spike(v)
      : typeof note === "function" ? note(v) : note);
  document.body.dataset.doing = v.doing ?? "";
  set(el.caption, v.asleep ? "Walker asleep" : "");
  document.body.dataset.state = v.state;
  document.body.dataset.mode = v.mode;

  set(el.toggle, v.walkingAsked ? "Stop walking" : "Start walking");
  el.toggle.disabled = !!ended || v.stopped;
  el.auto.checked = v.mode === "auto";
  el.auto.disabled = !!ended || v.stopped;

  set(el.speed, v.speedMph === null ? DASH : v.speedMph.toFixed(1));
  set(el.left, v.leftLb === null ? DASH : v.leftLb.toFixed(1));
  set(el.right, v.rightLb === null ? DASH : v.rightLb.toFixed(1));
  set(el.session, v.sessionFeet.toLocaleString("en-US"));
  set(el.sessionLabel, v.sessionLabel);
  el.assumed.hidden = v.assumedCountMm === null;
  if (v.assumedCountMm !== null) set(el.assumed, `Speed and distance here assume ${v.assumedCountMm} mm for each wheel count.`);

  set(el.where, v.where.address);
  set(el.sent, v.uploads.sent.toLocaleString("en-US"));
  set(el.failed, v.uploads.failed.toLocaleString("en-US"));
  el.error.hidden = !v.error;
  set(el.error, v.error ?? "");
  el.limit.hidden = !v.limit;
  if (v.limit) {
    set(el.timeLeft, v.limit.words);
    // No limit: nothing to add to, so no button.
    el.extend.hidden = !!v.limit.none;
    if (!v.limit.none) set(el.extend, `${v.limit.extendMinutes} more minutes`);
  }
  el.liveLink.hidden = !v.liveUrl;
  if (v.liveUrl && el.liveLink.getAttribute("href") !== v.liveUrl) el.liveLink.setAttribute("href", v.liveUrl);

  scene?.setAsleep(v.asleep);
  if (scene && reduced.matches) scene.draw(motion.still(v));   // no movement: one still pose for each state
}

function frame(ms) {
  requestAnimationFrame(frame);
  if (!scene || !view || reduced.matches) { lastFrame = null; return; }
  const dt = lastFrame === null ? 0 : (ms - lastFrame) / 1000;
  lastFrame = ms;
  scene.draw(motion.step(dt, view));
  document.body.dataset.phase = motion.phase.toFixed(3);
}

async function send(action) {
  if (over) return;
  try {
    const res = await fetch("control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    if (res.ok) render(await res.json());
  } catch { /* the stream says so if the simulator is gone */ }
}

const toggle = () => { if (view && !el.toggle.disabled) void send(view.walkingAsked ? "stop" : "start"); };
el.toggle.addEventListener("click", toggle);
el.auto.addEventListener("change", () => void send(el.auto.checked ? "auto" : (view?.walkingAsked ? "start" : "stop")));
el.extend.addEventListener("click", () => void send("extend"));
// The space bar is the button, wherever the focus is, unless it is on another control.
document.addEventListener("keydown", (e) => {
  if (e.key !== " " || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest("button, a, input, select, textarea")) return;
  e.preventDefault();
  toggle();
});
reduced.addEventListener("change", () => { if (view) render(view); });

function stopped(why, close) {
  over = true;
  el.stoppedWhy.textContent = why;
  el.stopped.hidden = false;
  el.toggle.disabled = el.auto.disabled = el.extend.disabled = true;
  if (close) window.close();   // works for the window the command opened; a browser tab stays and says so
}

const events = new EventSource("events");
events.addEventListener("state", (e) => render(JSON.parse(e.data)));
events.addEventListener("bye", (e) => {
  events.close();
  const { reason } = JSON.parse(e.data);
  stopped(reason, reason === "Interrupted.");
});
// The stream reconnects by itself after a hiccup. Only when it stays down is the simulator gone.
let down = null;
events.onopen = () => { clearTimeout(down); down = null; };
events.onerror = () => {
  if (over || down !== null) return;
  down = setTimeout(() => { events.close(); stopped("It is no longer running in the terminal.", false); }, 4000);
};

scene = await createScene($("scene"));
if (view) render(view);
scene.draw(reduced.matches && view ? motion.still(view) : motion);
requestAnimationFrame(frame);
