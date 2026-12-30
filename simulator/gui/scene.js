// Puts the drawing and the walker into the page and moves them (the DOM half; the arithmetic is rig.js).

import { GAIT, WALKER, pose, transformOf } from "./rig.js";

const SVG = "http://www.w3.org/2000/svg";

async function loadSvg(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`could not load ${url}`);
  const doc = new DOMParser().parseFromString(await res.text(), "image/svg+xml");
  return document.importNode(doc.documentElement, true);
}

/**
 * Builds the scene inside `host` and returns {draw(motion), setAsleep(bool)}.
 * Drawing order, back to front: floor, the walker's far side, far arm, far leg, near leg, head,
 * torso, the walker's near side, near arm. So each hand is drawn over its own grip.
 */
export async function createScene(host) {
  const [man, walkerFile] = await Promise.all([loadSvg("man.svg"), loadSvg("walker.svg")]);
  man.removeAttribute("id");
  man.setAttribute("role", "img");
  man.querySelector("title").textContent = "A man with a two-wheel walker, seen from the side";
  const part = (id) => man.querySelector(`#${id}`);

  // The far arm: the drawing has one lower arm with its hand, so the far one is a copy of it.
  const farUpper = part("L_upper_arm_copy");
  const farLower = part("R_lower_arm").cloneNode(true);
  farLower.id = "L_lower_arm";
  farLower.querySelector("#R_hand").id = "L_hand";
  farUpper.after(farLower);

  const side = walkerFile.querySelector("#walker_side");
  const walkerSide = (id, offset) => {
    const g = side.cloneNode(true);
    g.id = id;
    g.setAttribute("transform", `translate(${offset[0]} ${offset[1]})`);
    return g;
  };
  const far = walkerSide("walker_far", WALKER.farOffset), near = walkerSide("walker_near", [0, 0]);
  // The far side is a shade darker, as the far leg is in the drawing.
  for (const el of far.querySelectorAll("[stroke='#a7a8a7']")) el.setAttribute("stroke", "#999");
  for (const el of far.querySelectorAll("[stroke='#999'], [fill='#999']")) if (el.getAttribute("stroke-width") === "30") el.setAttribute("stroke", "#8c8c8c");
  part("Floor").after(far);
  part("torso").after(near);

  // Marks on the floor that go by at the floor's speed.
  const marks = document.createElementNS(SVG, "g");
  marks.id = "floor_marks";
  const SPACING = GAIT.strideUnits / 4, FROM = 1452, TO = 2307;
  const dashes = [];
  for (let x = FROM; x < TO + SPACING; x += SPACING) {
    const dash = document.createElementNS(SVG, "line");
    for (const [k, v] of Object.entries({ y1: 1921, y2: 1921, stroke: "#94780d", "stroke-width": 8, "stroke-linecap": "round" })) dash.setAttribute(k, v);
    marks.append(dash);
    dashes.push(dash);
  }
  part("Floor").append(marks);

  const elements = {
    L_upper_arm: farUpper, L_lower_arm: farLower, L_hand: farLower.querySelector("#L_hand"),
    R_upper_arm: part("R_upper_arm"), R_lower_arm: part("R_lower_arm"), R_hand: part("R_hand"),
    head: part("head"), torso: part("torso"), R_ankle: part("R_ankle"),
  };
  for (const s of ["L", "R"]) for (const bone of ["thigh", "calf", "foot"]) elements[`${s}_${bone}`] = part(`${s}_${bone}`);
  const wheels = [far, near].map((g) => g.querySelector(".wheel"));

  host.replaceChildren(man);
  return {
    svg: man,
    draw(motion) {
      const { parts } = pose(motion);
      for (const [id, el] of Object.entries(elements)) el.setAttribute("transform", transformOf(parts[id]));
      for (const w of wheels) w.setAttribute("transform", `rotate(${motion.wheelDeg.toFixed(1)} ${WALKER.wheel[0]} ${WALKER.wheel[1]})`);
      const shift = ((motion.floor % SPACING) + SPACING) % SPACING;
      dashes.forEach((dash, i) => {
        const x = FROM + (i + 1) * SPACING - shift;
        // Short where they come in and go out, so nothing pops.
        const edge = Math.min(1, (x - FROM) / 90, (TO - x) / 90);
        dash.setAttribute("x1", (x - 22 * Math.max(0, edge)).toFixed(1));
        dash.setAttribute("x2", (x + 22 * Math.max(0, edge)).toFixed(1));
        dash.setAttribute("opacity", (0.4 * Math.max(0, edge)).toFixed(2));
      });
    },
    setAsleep(asleep) {
      far.setAttribute("opacity", asleep ? 0.35 : 1);
      near.setAttribute("opacity", asleep ? 0.35 : 1);
    },
  };
}
