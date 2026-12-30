// The live fake device's upload loop (I/O through the `post` it is given). Shared by
// `npm run sim:live` and `npm run sim:gui`: every second gets its reading, one upload is in
// flight at a time, samples are dropped only when the server confirms them, and a refused token
// stops it.

export class LiveRunner {
  /**
   * @param device      a LiveDevice
   * @param post        async (body) => {status, json}
   * @param startMs     the first second
   * @param log         (tMs, text) => void, for the terminal
   * @param skipUpload  optional (device) => boolean: true to send nothing this second
   * @param onTick      optional (device, tMs) => void, after each second's reading
   */
  constructor({ device, post, startMs, log = () => {}, skipUpload = () => false, onTick = () => {} }) {
    Object.assign(this, { device, post, log, skipUpload, onTick });
    this.lastTick = startMs - 1000;
    this.inFlight = false;
    this.sent = 0;
    this.accepted = 0;
    this.lastState = "";
    this.lastError = "";
    this.failure = null;     // the last failure, for a window to put into words: {kind, status?, code?}; null when uploads get through
    this.refused = false;    // the server said this token or address is wrong: stop
  }

  /** Every second up to `now` gets its reading, also if the timer fired late. Returns how many were new. */
  tick(now) {
    let ticks = 0;
    for (let t = this.lastTick + 1000; t <= now; t += 1000) { this.device.tick(t); this.onTick(this.device, t); ticks += 1; }
    this.lastTick = Math.max(this.lastTick, now);
    const state = this.device.state();
    if (state !== this.lastState) { this.log(now, state); this.lastState = state; }
    return ticks;
  }

  /** One upload, if none is on its way and the device has something to say. */
  async upload(now) {
    if (this.inFlight || this.refused) return;   // one upload at a time; samples wait and go with the next
    if (this.skipUpload(this.device)) return;
    const body = this.device.takeUpload(now);
    if (!body) return;
    const { device } = this;
    this.inFlight = true;
    try {
      const res = await this.post(body);
      this.sent += 1;
      if (res.status === 200 && res.json?.accepted === body.samples.length) {
        device.confirm(body);
        this.accepted += body.samples.length;
        if (this.lastError) { this.log(now, "uploads are getting through again"); this.lastError = ""; }
        this.failure = null;
      } else {
        device.failedUpload();
        const why = res.status === 401 ? "401: the token is not this project's walker token" : `status ${res.status}${res.json?.error ? `: ${res.json.error}` : ""}`;
        if (why !== this.lastError) { this.log(now, `upload refused (${why}). Samples are kept and sent again.`); this.lastError = why; }
        this.failure = { kind: "status", status: res.status };
        if (res.status === 401 || res.status === 404) this.refused = true;
      }
    } catch (e) {
      device.failedUpload();
      const why = e.name === "TimeoutError" ? "no answer in time" : (e.cause?.code ?? e.message);
      if (why !== this.lastError) { this.log(now, `upload failed (${why}). Samples are kept and sent again.`); this.lastError = why; }
      this.failure = e.name === "TimeoutError" ? { kind: "timeout" } : { kind: "network", code: e.cause?.code ?? null };
    } finally {
      this.inFlight = false;
    }
  }

  /** One second of the loop. */
  async second(now) {
    this.tick(now);
    await this.upload(now);
  }

  /** "12 uploads sent, ..." for the last line in the terminal. */
  summary() {
    return `${this.sent} uploads sent, ${this.accepted} samples confirmed, ${this.device.failed} uploads failed, ${this.device.queue.length} samples not yet confirmed.`;
  }
}

/** The `post` both commands use: one upload to an ingest address with the walker's token. */
export function ingestPoster(url, token, timeoutMs) {
  return async (body) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-walker-token": token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch { /* leave null */ }
    return { status: res.status, json };
  };
}
