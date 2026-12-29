// Runs the fake device scenario against the local stack (I/O).

import { definitions, device as deviceCfg, history } from "../config.mjs";
import { buildOfflineResendScenario } from "../scenarios/offline-resend.mjs";
import { FakeDevice, makeNetwork } from "./device.mjs";
import { createSimulatedWalker, postIngest } from "./stack.mjs";

export const DEVICE_WALKER_LABEL = "Simulated device walker";

export async function runOfflineResend(db, { nowMs = Date.now() } = {}) {
  const walker = await createSimulatedWalker(db, {
    label: `${DEVICE_WALKER_LABEL} ${new Date(nowMs).toISOString()}`,
    timeZone: history.timeZone,
    distancePerCountMm: deviceCfg.distancePerCountMm,
  });
  const scenario = buildOfflineResendScenario({ nowMs, timeZone: walker.timeZone, motionCfg: history });
  const network = makeNetwork({
    send: (body) => postIngest(walker.token, body),
    offline: scenario.offline,
    loseReplyAfter: scenario.loseReplyAfter,
  });
  const device = new FakeDevice({ cfg: deviceCfg, defs: definitions, physical: scenario.physical, transport: network.transport });

  // The app asking for a zero: a row in `commands`, as the web app will insert it.
  const commands = {};
  const askForZero = (name) => async () => {
    const { rows } = await db.query("insert into public.commands (walker_id, type) values ($1, 'zero') returning id", [walker.id]);
    commands[name] = rows[0].id;
  };
  await device.run(scenario.startMs, scenario.endMs, [
    { at: scenario.zeroWhileInUseAt, run: askForZero("whileInUse") },
    { at: scenario.zeroWhileIdleAt, run: askForZero("whileIdle") },
  ]);
  return { walker, scenario, device, ledger: device.ledger, network: network.log, commands };
}
