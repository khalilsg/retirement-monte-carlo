// Age-restricted accounts: the stretch between retiring and being able to touch the
// 401(k). What's worth defending is that the lock changes nothing it shouldn't (the
// total, any plan with no bridge) and that a failure it does cause is a real one —
// money needed, money present, money out of reach.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIndex, getIndex, MAXY } from "../src/engine/rng.js";
import { RS, RB } from "../src/data/history.js";
import { simSuccess, simFull, simSequence } from "../src/engine/simulate.js";
import { solveAge, solveSpend } from "../src/engine/ladder.js";
import { solveFan } from "../src/engine/arrival.js";
import { solveCorridor } from "../src/engine/corridor.js";
import { lockOf } from "../src/engine/model.js";
import { encodeScenario, decodeScenario } from "../src/config/codec.js";
import { BUILTIN } from "../src/config/presets.js";

const N = 2000;
buildIndex(N, 1);
const plan = (over = {}) => ({
  curAge: 45, retAge: 50, endAge: 90, start: 1500000, spend: 60000, contribution: 40000,
  fee: 0.002, tax: 0.1, spendMode: "fixed", gBand: 0.2, gStep: 0.1, gFloor: 0.8,
  gCeiling: 1.2, allocMode: "fixed", stock: 0.7, blockLen: 1, streams: [],
  lockMode: "locked", lockShare: 0.7, lockContrib: 0.8, lockAge: 60, ...over,
});
const open = (over = {}) => plan({ lockMode: "open", ...over });

// The model written the long way: two accounts with their own balances, spent in order.
// The engine never does this — it tracks one total and a locked slice of it — so this is
// the independent statement of what that shortcut is supposed to be equal to.
function twoPots(p) {
  const IDX = getIndex(), A = p.retAge - p.curAge, T = p.endAge - p.curAge;
  let succ = 0;
  for (let s = 0; s < N; s++) {
    let free = p.start * (1 - p.lockShare), locked = p.start * p.lockShare, alive = true;
    for (let y = 0; y < T && alive; y++) {
      if (p.curAge + y >= p.lockAge) { free += locked; locked = 0; }
      if (y < A) {
        const k = p.curAge + y >= p.lockAge ? 0 : p.lockContrib;
        free += p.contribution * (1 - k); locked += p.contribution * k;
      } else {
        free -= p.spend / (1 - p.tax);
        if (free <= 0) alive = false;
      }
      const j = IDX[s * MAXY + y], g = 1 + p.stock * RS[j] + (1 - p.stock) * RB[j] - p.fee;
      free *= g; locked *= g;
    }
    if (alive) succ++;
  }
  return succ / N * 100;
}

test("the locked slice agrees with simulating two accounts outright", () => {
  for (const over of [{}, { lockShare: 0.4 }, { lockShare: 0.9, lockContrib: 0 }, { lockAge: 55 }, { retAge: 45 }, { retAge: 62 }]) {
    assert.equal(simSuccess(plan(over), N), twoPots(plan(over)), JSON.stringify(over));
  }
  assert.ok(simSuccess(plan(), N) < simSuccess(open(), N) - 5, "and the case tested is one where the lock bites");
});

test("a plan with no bridge is untouched by the lock", () => {
  const same = (a, b, why) => assert.equal(simSuccess(a, N), simSuccess(b, N), why);
  same(plan({ retAge: 60 }), open({ retAge: 60 }), "retiring the year the accounts open");
  same(plan({ curAge: 61, retAge: 63 }), open({ curAge: 61, retAge: 63 }), "accounts already open");
  same(plan({ lockShare: 0, lockContrib: 0 }), open(), "nothing locked");
  for (const p of [open(), plan({ retAge: 60 }), plan({ lockShare: 0, lockContrib: 0 })]) {
    assert.equal(lockOf(p).L, 0);
    assert.equal(simFull(p, N).bridge, null, "and there is no bridge to report on");
  }
});

test("the three simulators agree under a lock", () => {
  for (const over of [{}, { spendMode: "guardrails" }]) {
    const p = plan(over), a = simSuccess(p, N);
    assert.equal(simFull(p, N).successPct, a);
    const s = simSequence(p, N);
    assert.equal(s.successPct, a);
    assert.ok(Math.abs(s.seqFail + s.magFail - s.failActual) < 1e-9, "every failure still attributed");
  }
});

test("success without the restriction is exactly the unlocked plan", () => {
  // simFull reports this without a second run, by letting the total carry on past the
  // point the bridge broke. Guardrails are the case that could make that a lie.
  for (const over of [{}, { spendMode: "guardrails" }]) {
    const b = simFull(plan(over), N).bridge;
    assert.ok(Math.abs(b.openPct - simSuccess(open(over), N)) < 1e-9);
    assert.ok(b.costPct > 0 && b.costPct <= b.shortPct, `cost ${b.costPct} is a subset of shortfalls ${b.shortPct}`);
  }
});

test("income that covers spending means the bridge is never needed", () => {
  const job = amount => [{ label: "Job", amount, from: 0, to: 9, cola: true, basis: "ret" }];
  const all = { lockShare: 1, lockContrib: 1 };
  const p = plan({ ...all, streams: job(60000) });
  assert.equal(simSuccess(p, N), simSuccess(open({ streams: job(60000) }), N), "nothing withdrawn, nothing missed");
  assert.equal(simSuccess(plan({ ...all, streams: job(50000) }), N), 0, "short by anything, with nothing reachable");
});

test("reachable money starts at the unlocked share and never exceeds the total", () => {
  const r = simFull(plan(), N), b = r.bridge;
  assert.equal(b.unlockAge, 60);
  assert.equal(b.p50.length, 16, "today through the year it opens");
  assert.ok(Math.abs(b.p50[0] - 450000) < 1e-6);
  assert.ok(Math.abs(b.dryBy.at(-1) - b.shortPct) < 1e-9 && b.dryBy[5] === 0, "none dry before retiring, all counted by the end");
  b.p50.forEach((v, y) => assert.ok(v <= r.pcts.p50[y] + 1e-6 && b.p10[y] <= v));
});

test("more locked, or locked for longer, never helps", () => {
  const falls = xs => xs.forEach((v, i) => assert.ok(!i || v <= xs[i - 1], xs.join(" ")));
  falls([0, 0.25, 0.5, 0.75, 1].map(lockShare => simSuccess(plan({ lockShare }), N)));
  falls([50, 55, 60, 65].map(lockAge => simSuccess(plan({ lockAge }), N)));
});

test("the ladder answers for the bridge too", () => {
  const max = 200000;
  assert.ok(solveAge(plan(), N, 85, 60000).value > solveAge(open(), N, 85, 60000).value, "a later earliest age");
  assert.ok(solveSpend(plan(), N, 85, 50, max).value < solveSpend(open(), N, 85, 50, max).value, "a lower top spend");
});

test("an arrival re-solve splits the balance as it stands at the date", () => {
  // Nothing locked today, every contribution locked: carrying today's 0% forward would
  // re-solve the date as though the bridge were whole.
  const p = plan({ lockShare: 0, lockContrib: 1, start: 150000, contribution: 150000, retAge: 52 });
  const tier = { anchor: "age", age: 52, spend: 0 }, cfg = { target: 85, maxSpend: 300000 }, v = { useplan: true };
  const at = q => { const c = solveSpend(q, N, 85, 52, 300000); return solveFan(q, N, cfg, tier, v, c).points; };
  const locked = at(p), free = at({ ...p, lockMode: "open" });
  locked.forEach((pt, i) => {
    assert.equal(pt.balance, free[i].balance, "the total arriving is the same money");
    assert.ok(pt.value < free[i].value, `less of it is spendable: ${pt.value} against ${free[i].value}`);
  });
});

test("the corridor asks for more when part of the balance is out of reach", () => {
  const cell = { status: "solved", solvedFor: "age", value: 52 }, tier = { anchor: "spend", spend: 60000 };
  const c = p => solveCorridor(p, N, { target: 85 }, tier, { useplan: true }, cell).points;
  const locked = c(plan()), free = c(open());
  locked.forEach((pt, i) => assert.ok(pt.status === "solved" && pt.value > free[i].value, `age ${pt.age}`));
  // Unlocked today, but fed only by locked contributions: by the date a good part of the
  // balance is out of reach, and the requirement there has to know it.
  const drift = plan({ lockShare: 0, lockContrib: 1, start: 300000, contribution: 100000 });
  const last = p => c(p).at(-1).value;
  assert.ok(last(drift) > last({ ...drift, lockMode: "open" }) * 1.05, "the split is the one at that age, not today's");
});

test("the lock round-trips through a code, and older codes stay unlocked", () => {
  const back = decodeScenario(encodeScenario({ ...BUILTIN, lm: "locked", ls: 72, lc: 90, la: 55 }));
  assert.deepEqual([back.lm, back.ls, back.lc, back.la], ["locked", 72, 90, 55]);
  assert.equal(decodeScenario("3~ca-55").lm, "open");
  assert.equal(encodeScenario({ ...BUILTIN, lm: "open", ls: 50, lc: 50, la: 60 }), encodeScenario(BUILTIN),
    "an unused lock costs a shared code nothing");
});
