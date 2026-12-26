// The Monte Carlo engine: three pure simulators over the CRN sampling matrix.
//   simSuccess  — just the headline probability (cheap; used for sweeps/tornado).
//   simFull     — percentile bands + summary stats for the balance fan chart.
//   simSequence — sequence-of-returns attribution + conditional survival.
// All three share one accumulation/withdrawal recurrence; they differ only in what
// they record. Callers must ensure the sampling matrix is built (see rng.js).
//
// A retired year fails in one of two ways. Either the whole balance is gone, or — while
// `y < L`, the years an age restriction still holds (see lockOf in model.js) — the part
// of it you can reach is gone. The second is only a failure when something had to be
// withdrawn (`net > 0`): a plan whose income covers its spending can sit at zero
// reachable dollars for a decade without missing a bill.
//
// It is treated as a hard stop, not as an early withdrawal with a penalty. A 10%
// penalty is survivable, so this reads as the stricter answer on purpose: the question
// is whether the plan needs one, and simFull reports how often it would have been fine
// had the money been reachable.
import { RS, RB, INF } from "../data/history.js";
import { getIndex, MAXY } from "./rng.js";
import { phaseOf, allocFor, streamArrays, lockOf } from "./model.js";

// Linear-interpolated quantile of a pre-sorted array.
export function q(a, p) {
  const i = p * (a.length - 1), lo = i | 0, f = i - lo;
  return lo + 1 < a.length ? a[lo] * (1 - f) + a[lo + 1] * f : a[lo];
}

// Headline success probability only.
export function simSuccess(p, nSims) {
  const IDX = getIndex();
  const w = allocFor(p), fee = p.fee, start = p.start, base = p.spend, txf = 1 - (p.tax || 0), contrib = p.contribution || 0;
  const ph = phaseOf(p), A = ph.A, T = ph.T;
  const guard = p.spendMode === "guardrails", gBand = p.gBand, step = p.gStep, floor = base * p.gFloor, ceil = base * p.gCeiling;
  const S = streamArrays(p), sn = S.n, sAmt = S.amt, sFrom = S.from, sTo = S.to, sCola = S.cola, sf = S.sf;
  const K = lockOf(p), L = K.L;
  let succ = 0;
  for (let s = 0; s < nSims; s++) {
    let bal = start, lock = K.start, spend = base, alive = true, cumInf = 1, upper = Infinity, lower = 0;
    const bx = s * MAXY;
    for (let y = 0; y < T; y++) {
      const retired = y >= A;
      if (retired) {
        if (y === A) { const iwr = bal > 0 ? base / bal : 0; upper = iwr * (1 + gBand); lower = iwr * (1 - gBand); }
        else if (guard) {
          const wr = bal > 0 ? spend / bal : Infinity;
          if (wr > upper) { spend *= (1 - step); if (spend < floor) spend = floor; }
          else if (wr < lower) { spend *= (1 + step); if (spend > ceil) spend = ceil; }
        }
      }
      let inc = 0;
      for (let i = 0; i < sn; i++) if (y >= sFrom[i] && y <= sTo[i]) {
        if (sCola[i]) inc += sAmt[i];
        else { if (y === sFrom[i]) sf[i] = cumInf; inc += sAmt[i] * sf[i] / cumInf; }
      }
      const net = (retired ? spend : 0) - inc - (retired ? 0 : contrib);
      bal -= net > 0 ? net / txf : net;
      if (y < L && !retired) lock += K.contrib;
      if (retired && (bal <= 0 || (y < L && net > 0 && bal <= lock))) { alive = false; break; }
      const j = IDX[bx + y], ww = w[y], g = 1 + (ww * RS[j] + (1 - ww) * RB[j] - fee);
      bal *= g; lock *= g;
      cumInf *= INF[j];
    }
    if (alive && bal > 0) succ++;
  }
  return (succ / nSims) * 100;
}

// Full run: percentile bands over time plus end-balance / nest-egg / spend stats.
export function simFull(p, nSims) {
  const IDX = getIndex();
  const w = allocFor(p), fee = p.fee, start = p.start, base = p.spend, txf = 1 - (p.tax || 0), contrib = p.contribution || 0;
  const ph = phaseOf(p), A = ph.A, T = ph.T, ca = ph.ca;
  const guard = p.spendMode === "guardrails", gBand = p.gBand, step = p.gStep, floor = base * p.gFloor, ceil = base * p.gCeiling;
  const S = streamArrays(p), sn = S.n, sAmt = S.amt, sFrom = S.from, sTo = S.to, sCola = S.cola, sf = S.sf;
  // B counts the start-of-year columns for which "reachable" is still a separate figure,
  // running up to and including the year the lock lifts.
  const K = lockOf(p), L = K.L, B = Math.min(L, T);
  const cols = new Array(T + 1);
  for (let y = 0; y <= T; y++) cols[y] = new Float64Array(nSims);
  const depYear = [], minSpendArr = new Float64Array(nSims), nestArr = new Float64Array(nSims);
  const reach = [];
  if (L) for (let y = 0; y <= B; y++) reach[y] = new Float64Array(nSims);
  const sumLock = new Float64Array(A + 1), sumBal = new Float64Array(A + 1);
  const dryBy = new Float64Array(B + 1);   // counted by year here, accumulated below
  let succ = 0, short = 0, shortOnly = 0;
  for (let s = 0; s < nSims; s++) {
    let bal = start, lock = K.start, spend = base, minSpend = base, alive = true, broke = false, depY = 0, cumInf = 1, upper = Infinity, lower = 0;
    cols[0][s] = start;
    if (L) { reach[0][s] = bal - lock; sumLock[0] += lock; sumBal[0] += bal; }
    const bx = s * MAXY;
    for (let y = 0; y < T; y++) {
      const retired = y >= A;
      if (retired) {
        if (y === A) { const iwr = bal > 0 ? base / bal : 0; upper = iwr * (1 + gBand); lower = iwr * (1 - gBand); }
        else if (guard) {
          const wr = bal > 0 ? spend / bal : Infinity;
          if (wr > upper) { spend *= (1 - step); if (spend < floor) spend = floor; }
          else if (wr < lower) { spend *= (1 + step); if (spend > ceil) spend = ceil; }
          if (!broke && spend < minSpend) minSpend = spend;
        }
      }
      let inc = 0;
      for (let i = 0; i < sn; i++) if (y >= sFrom[i] && y <= sTo[i]) {
        if (sCola[i]) inc += sAmt[i];
        else { if (y === sFrom[i]) sf[i] = cumInf; inc += sAmt[i] * sf[i] / cumInf; }
      }
      const net = (retired ? spend : 0) - inc - (retired ? 0 : contrib);
      bal -= net > 0 ? net / txf : net;
      if (y < L && !retired) lock += K.contrib;
      if (retired && bal <= 0) { for (let k = y + 1; k <= T; k++) cols[k][s] = 0; alive = false; if (!broke) depY = y + 1; break; }
      // The bridge ran dry. The plan has failed and is recorded that way — zero from here
      // on, like any other failure — but the loop keeps going, because the total was never
      // told about the lock: from this point `bal` is exactly the path you'd have had with
      // every account open. Whether it reaches the end is what separates a plan that is
      // short of money from one that merely has it in the wrong place, and it costs no
      // second run. (Even guardrails agree: they read the total, so they never diverge.)
      if (!broke && retired && y < L && net > 0 && bal <= lock) { broke = true; depY = y + 1; dryBy[y + 1]++; }
      const j = IDX[bx + y], ww = w[y], g = 1 + (ww * RS[j] + (1 - ww) * RB[j] - fee);
      bal *= g; lock *= g;
      cumInf *= INF[j];
      if (broke) continue;   // cols and reach are zero-filled already
      cols[y + 1][s] = bal;
      if (y + 1 <= B && L) reach[y + 1][s] = bal - lock;
      if (L && y + 1 <= A) { sumLock[y + 1] += lock; sumBal[y + 1] += bal; }
    }
    nestArr[s] = cols[A][s];
    minSpendArr[s] = minSpend;
    const lasted = alive && bal > 0;
    if (broke) { short++; if (lasted) shortOnly++; }
    if (lasted && !broke) succ++; else depYear.push(depY || T);
  }
  const pcts = { p10: [], p25: [], p50: [], p75: [], p90: [] };
  let ymax = 0;
  for (let y = 0; y <= T; y++) {
    const arr = cols[y]; arr.sort();
    pcts.p10.push(q(arr, 0.10)); pcts.p25.push(q(arr, 0.25)); pcts.p50.push(q(arr, 0.50));
    pcts.p75.push(q(arr, 0.75)); pcts.p90.push(q(arr, 0.90));
    if (pcts.p90[y] > ymax) ymax = pcts.p90[y];
  }
  const ending = cols[T];
  const medEnd = q(ending, 0.50), p10End = q(ending, 0.10), worst = ending[0];
  const medLowSpend = q(Float64Array.from(minSpendArr).sort(), 0.50);
  const medNest = q(Float64Array.from(nestArr).sort(), 0.50);
  let medDep = null;
  if (depYear.length) { depYear.sort((a, b) => a - b); medDep = depYear[(depYear.length * 0.5) | 0]; }
  // null when there is no bridge to report on, so a caller can't mistake "nothing is
  // locked" for "the bridge never fails".
  //   shortPct  — paths that ran out of reachable money with the lock still on
  //   costPct   — the subset that would otherwise have lasted, i.e. the points of success
  //               the restriction itself is costing; openPct is success without it
  //   dryBy     — shortPct as it accrues, year by year
  //   lockedAt  — locked share of the average balance at each year up to retirement,
  //               which corridor.js needs to split a balance at a future age
  let bridge = null;
  if (L) {
    const p10 = [], p50 = [], p90 = [];
    for (let y = 1; y <= B; y++) dryBy[y] += dryBy[y - 1];
    for (let y = 0; y <= B; y++) { const arr = reach[y].sort(); p10.push(q(arr, 0.10)); p50.push(q(arr, 0.50)); p90.push(q(arr, 0.90)); }
    bridge = { years: B, unlockAge: ca + L, shortPct: short / nSims * 100, costPct: shortOnly / nSims * 100,
      openPct: (succ + shortOnly) / nSims * 100, p10, p50, p90, dryBy: Array.from(dryBy, v => v / nSims * 100),
      lockedAt: Array.from(sumLock, (v, y) => sumBal[y] > 0 ? v / sumBal[y] : 0) };
  }
  return { bridge, successPct: (succ / nSims) * 100, pcts, ymax, medEnd, p10End, worst, medDep, medLowSpend, medNest, guard, h: T, A, ca, retAge: ca + A, retYears: T - A };
}

// Sequence-of-returns analysis: a smoothed-returns counterfactual attributes each
// failure to bad ordering vs. inadequate magnitude, and tracks conditional survival
// for paths still at or above their retirement-date nest egg.
export function simSequence(p, nSims) {
  const IDX = getIndex();
  const w = allocFor(p), fee = p.fee, start = p.start, base = p.spend, txf = 1 - (p.tax || 0), contrib = p.contribution || 0;
  const ph = phaseOf(p), A = ph.A, T = ph.T, ca = ph.ca;
  const guard = p.spendMode === "guardrails", gBand = p.gBand, step = p.gStep, floor = base * p.gFloor, ceil = base * p.gCeiling;
  const St = streamArrays(p), sn = St.n, sAmt = St.amt, sFrom = St.from, sTo = St.to, sCola = St.cola;
  const K = lockOf(p), L = K.L;
  const sfA = new Float64Array(sn), sfS = new Float64Array(sn), balN = new Float64Array(T + 1);
  const onCnt = new Float64Array(T + 1), onSucc = new Float64Array(T + 1);
  let failActual = 0, magFail = 0, seqFail = 0, lucky = 0, succCount = 0;
  for (let s = 0; s < nSims; s++) {
    const bx = s * MAXY;
    // --- actual ordered path ---
    let bal = start, lock = K.start, spend = base, cumInf = 1, aliveA = true, prod = 1, upper = Infinity, lower = 0, nest = start;
    balN[0] = start;
    for (let y = 0; y < T; y++) {
      const j = IDX[bx + y], r = w[y] * RS[j] + (1 - w[y]) * RB[j] - fee, retired = y >= A;
      prod *= (1 + r);
      if (aliveA) {
        if (retired) {
          if (y === A) { nest = bal; const iwr = bal > 0 ? base / bal : 0; upper = iwr * (1 + gBand); lower = iwr * (1 - gBand); }
          else if (guard) { const wr = bal > 0 ? spend / bal : Infinity; if (wr > upper) { spend *= (1 - step); if (spend < floor) spend = floor; } else if (wr < lower) { spend *= (1 + step); if (spend > ceil) spend = ceil; } }
        }
        let inc = 0;
        for (let i = 0; i < sn; i++) if (y >= sFrom[i] && y <= sTo[i]) { if (sCola[i]) inc += sAmt[i]; else { if (y === sFrom[i]) sfA[i] = cumInf; inc += sAmt[i] * sfA[i] / cumInf; } }
        const net = (retired ? spend : 0) - inc - (retired ? 0 : contrib);
        bal -= net > 0 ? net / txf : net;
        if (y < L && !retired) lock += K.contrib;
        if (retired && (bal <= 0 || (y < L && net > 0 && bal <= lock))) { aliveA = false; balN[y + 1] = 0; } else { bal *= (1 + r); lock *= (1 + r); cumInf *= INF[j]; balN[y + 1] = bal; }
      } else balN[y + 1] = 0;
    }
    const successA = aliveA && bal > 0;
    if (successA) succCount++;
    // on-track during retirement, referenced to that path's nest egg at retirement
    for (let Nn = A; Nn <= T; Nn++) if (balN[Nn] >= nest && balN[Nn] > 0) { onCnt[Nn]++; if (successA) onSucc[Nn]++; }
    // --- smoothed counterfactual ---
    const gmean = T > 0 ? Math.pow(prod, 1 / T) - 1 : 0;
    let bals = start, lockS = K.start, spends = base, cumInfS = 1, aliveS = true, upS = Infinity, loS = 0;
    for (let y = 0; y < T; y++) {
      const j = IDX[bx + y], retired = y >= A;
      if (retired) {
        if (y === A) { const iwr = bals > 0 ? base / bals : 0; upS = iwr * (1 + gBand); loS = iwr * (1 - gBand); }
        else if (guard) { const wr = bals > 0 ? spends / bals : Infinity; if (wr > upS) { spends *= (1 - step); if (spends < floor) spends = floor; } else if (wr < loS) { spends *= (1 + step); if (spends > ceil) spends = ceil; } }
      }
      let inc = 0;
      for (let i = 0; i < sn; i++) if (y >= sFrom[i] && y <= sTo[i]) { if (sCola[i]) inc += sAmt[i]; else { if (y === sFrom[i]) sfS[i] = cumInfS; inc += sAmt[i] * sfS[i] / cumInfS; } }
      const net = (retired ? spends : 0) - inc - (retired ? 0 : contrib);
      bals -= net > 0 ? net / txf : net;
      // Same lock on the smoothed path, so a bridge that is too thin even in average
      // markets lands under magnitude and one sunk by a bad early stretch under sequence.
      if (y < L && !retired) lockS += K.contrib;
      if (retired && (bals <= 0 || (y < L && net > 0 && bals <= lockS))) { aliveS = false; break; }
      bals *= (1 + gmean); lockS *= (1 + gmean); cumInfS *= INF[j];
    }
    const successS = aliveS && bals > 0;
    if (!successA) { failActual++; if (successS) seqFail++; else magFail++; } else if (!successS) lucky++;
  }
  const cond = new Float64Array(T + 1), onFrac = new Float64Array(T + 1);
  for (let Nn = 0; Nn <= T; Nn++) { cond[Nn] = onCnt[Nn] > 0 ? onSucc[Nn] / onCnt[Nn] * 100 : NaN; onFrac[Nn] = onCnt[Nn] / nSims * 100; }
  return { h: T, A, ca, nSims, start, successPct: succCount / nSims * 100, failActual: failActual / nSims * 100,
    magFail: magFail / nSims * 100, seqFail: seqFail / nSims * 100, lucky: lucky / nSims * 100,
    seqShare: failActual > 0 ? seqFail / failActual * 100 : NaN, cond, onFrac };
}

// First retirement year from which conditional success stays at/above `target`.
export function safeYearFrom(cond, target) {
  const h = cond.length - 1;
  for (let N = 1; N <= h; N++) {
    let ok = !isNaN(cond[N]) && cond[N] >= target;
    for (let k = N; k <= h && ok; k++) if (!isNaN(cond[k]) && cond[k] < target) ok = false;
    if (ok) return N;
  }
  return null;
}
