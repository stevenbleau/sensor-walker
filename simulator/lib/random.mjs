// Seeded random numbers (pure). The same seed string always gives the same sequence.

function hashSeed(text) {
  // xmur3
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A generator for one named stream, e.g. makeRandom(`${seed}:day:${index}`). */
export function makeRandom(seedText) {
  let a = hashSeed(String(seedText));
  const uniform = () => {
    // mulberry32
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = (mean = 0, sd = 1) => {
    const u = Math.max(uniform(), 1e-12);
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * uniform());
  };
  /** Whole number from lo to hi, both included. */
  const int = (lo, hi) => lo + Math.floor(uniform() * (hi - lo + 1));
  const between = (lo, hi) => lo + uniform() * (hi - lo);
  return { uniform, normal, int, between };
}
