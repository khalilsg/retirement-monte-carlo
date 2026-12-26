// Deriving the fixed, per-plan shape of a simulation from a params object:
// the timeline phases, the year-by-year equity allocation, and flattened income
// streams. These are cheap, pure helpers the hot simulation loops build on.
import { MAXY } from "./rng.js";

// Timeline phases on an age basis.
//   A = accumulation years (until retirement); retirement runs years A..T-1.
//   T = total years modeled (capped at MAXY).
export function phaseOf(p) {
  const ca = p.curAge;
  const ra = Math.max(ca, p.retAge);
  const ea = Math.max(ra + 1, p.endAge);
  const T = Math.max(1, Math.min(MAXY, ea - ca));
  const A = Math.min(Math.max(0, ra - ca), T - 1);
  return { ca, A, T };
}

// Equity share for each modeled year. A glide path moves linearly from start to
// end across the whole lifecycle; otherwise the fixed mix is held throughout.
export function allocFor(p) {
  const T = phaseOf(p).T;
  const a = new Float64Array(T);
  if (p.allocMode === "glide") {
    for (let y = 0; y < T; y++) a[y] = T <= 1 ? p.glideStart : p.glideStart + (p.glideEnd - p.glideStart) * (y / (T - 1));
  } else {
    a.fill(p.stock);
  }
  return a;
}

// Flatten income streams into typed arrays keyed to year offsets from today, ready
// for the hot loop. `sf` holds the per-stream inflation snapshot captured when a
// non-COLA stream begins (so its real value can erode thereafter).
//
// A stream's from/to are read on one of two bases. "age" is a fixed age, so the
// stream sits still while everything else moves. "ret" measures years from
// retirement (0 = the year you retire, negative = before it), so the stream slides
// with retAge — which is what makes "retire at X and take a job paying Y" a single
// heatmap rather than one chart per retirement age.
export function streamArrays(p) {
  const st = p.streams || [];
  const n = st.length;
  const ca = p.curAge;
  // The same retirement offset the simulation loops use for `retired = y >= A`, so
  // a stream anchored at retirement starts exactly when retirement does.
  const A = phaseOf(p).A;
  const amt = new Float64Array(n);
  const from = new Int32Array(n);
  const to = new Int32Array(n);
  const cola = new Uint8Array(n);
  const sf = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = st[i], rel = s.basis === "ret";
    const f = rel ? A + (s.from || 0) : (s.from == null ? ca : s.from) - ca;
    const t = s.to == null ? 1e9 : (rel ? A + s.to : s.to - ca);
    amt[i] = s.amount || 0;
    // A window that opened before today starts today instead. One that already
    // closed pays nothing — clamping its end up to 0 as well would squeeze a
    // finished pension into a single payment in year 0.
    from[i] = Math.max(0, f);
    to[i] = t < 0 ? -1 : t;
    cola[i] = s.cola ? 1 : 0;
  }
  return { n, amt, from, to, cola, sf };
}

// The age-restricted slice of the portfolio: 401(k)s, IRAs, anything a penalty-free
// withdrawal can't reach until a given age.
//
// This is deliberately not a second portfolio. Both pots hold the same mix and earn
// the same sampled year, and once the lock lifts they are spent interchangeably, so
// the total balance follows exactly the path it always did. All that has to be carried
// alongside it is how much of that total can't be touched yet — and the plan now has a
// second way to fail: spending that exceeds the rest while the locked part is still
// sitting there. `total - locked` is the bridge.
//
//   L       = modeled years during which the lock holds AND can matter. 0 means there
//             is no bridge at all: the option is off, the accounts are already open, or
//             retirement starts after they are (a paycheck covers every locked year).
//             Folding all of those into 0 lets the hot loops test one thing, `y < L`.
//   start   = locked dollars today
//   contrib = locked dollars added per working year
//
// Shares rather than dollar amounts so that anything varying the balance — a sweep, the
// tornado, the corridor's bisection — scales both pots together instead of quietly
// changing the split as well.
export function lockOf(p) {
  const { ca, A } = phaseOf(p);
  const share = p.lockShare || 0, cShare = p.lockContrib || 0;
  const L = p.lockMode === "locked" && (share > 0 || cShare > 0) ? p.lockAge - ca : 0;
  if (!(L > A)) return { L: 0, start: 0, contrib: 0 };
  return { L, start: p.start * share, contrib: (p.contribution || 0) * cShare };
}
