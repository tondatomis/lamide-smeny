'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { reorganize, targetFor, maxCoverage: maxCoverageSrc } = require('../src/reorg');

const T2 = { id: 1, k: 2, startMin: 5 * 60 + 30 };  // 2K 5:30
const T3 = { id: 2, k: 3, startMin: 8 * 60 };       // 3K 8:00
const T4 = { id: 3, k: 4, startMin: 5 * 60 };       // 4K 5:00
const T4b = { id: 4, k: 4, startMin: 6 * 60 + 30 }; // 4K 6:30
const T2b = { id: 5, k: 2, startMin: 10 * 60 };     // 2K 10:00
const T5 = { id: 6, k: 5, startMin: 4 * 60 + 30 };  // 5K 4:30

// deterministický PRNG
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// nezávislý max-flow (Edmonds–Karp) pro ověření maximálního pokrytí
function maxCoverage(input) {
  const typeById = new Map(input.types.map(t => [t.id, t]));
  const edges = []; const adj = [];
  let n = 2; const S = 0, T = 1;
  const node = () => { adj.push([]); return n++; };
  adj.push([], []);
  const add = (u, v, c) => { edges.push({ v, c }); adj[u].push(edges.length - 1); edges.push({ v: u, c: 0 }); adj[v].push(edges.length - 1); };
  const slots = new Map();
  for (const [d, row] of Object.entries(input.caps)) for (const [t, c] of Object.entries(row)) if (c > 0) { const s = node(); slots.set(`${d}:${t}`, s); add(s, T, c); }
  const byC = new Map();
  for (const p of input.prefs) { if (!byC.has(p.courierId)) byC.set(p.courierId, []); byC.get(p.courierId).push(p); }
  for (const [cid, ps] of byC) {
    const cn = node(); add(S, cn, targetFor(ps.length, input.desired[cid]));
    for (const p of ps) {
      const cd = node(); add(cn, cd, 1);
      const pk = typeById.get(p.typeId).k;
      for (const [t, c] of Object.entries(input.caps[p.day] || {})) if (c > 0 && (typeById.get(Number(t)).k <= pk || (pk === 3 && typeById.get(Number(t)).k === 4))) add(cd, slots.get(`${p.day}:${t}`), 1);
    }
  }
  let flow = 0;
  for (;;) {
    const prev = new Array(n).fill(-1); prev[S] = -2; const q = [S];
    while (q.length && prev[T] === -1) { const u = q.shift(); for (const e of adj[u]) if (edges[e].c > 0 && prev[edges[e].v] === -1) { prev[edges[e].v] = e; q.push(edges[e].v); } }
    if (prev[T] === -1) break;
    for (let v = T; v !== S; v = edges[prev[v] ^ 1].v) { edges[prev[v]].c--; edges[prev[v] ^ 1].c++; }
    flow++;
  }
  return flow;
}

function checkInvariants(input, res) {
  const typeById = new Map(input.types.map(t => [t.id, t]));
  const prefOf = new Map(input.prefs.map(p => [`${p.courierId}:${p.day}`, p.typeId]));
  const perDay = new Set(); const slotUse = {}; const perCourier = {};
  for (const a of res.assignments) {
    const key = `${a.courierId}:${a.day}`;
    assert.ok(!perDay.has(key), `kurýr ${a.courierId} má víc směn v den ${a.day}`);
    perDay.add(key);
    assert.ok(prefOf.has(key), `kurýr ${a.courierId} dostal směnu v den ${a.day} bez preference`);
    { const gk = typeById.get(a.typeId).k, pk = typeById.get(prefOf.get(key)).k;
      assert.ok(gk <= pk || (pk === 3 && gk === 4), 'upgrade je povolen jen 3K → 4K'); }
    slotUse[`${a.day}:${a.typeId}`] = (slotUse[`${a.day}:${a.typeId}`] || 0) + 1;
    perCourier[a.courierId] = (perCourier[a.courierId] || 0) + 1;
  }
  for (const [k, n] of Object.entries(slotUse)) {
    const [d, t] = k.split(':');
    assert.ok(n <= (input.caps[d]?.[t] || 0), `překročena garance ${k}: ${n}`);
  }
  const selected = {};
  for (const p of input.prefs) selected[p.courierId] = (selected[p.courierId] || 0) + 1;
  for (const [cid, n] of Object.entries(perCourier)) {
    assert.ok(n <= targetFor(selected[cid], input.desired[cid]), `kurýr ${cid} dostal víc než kýžený počet`);
  }
  assert.equal(res.assignments.length, maxCoverage(input), 'pokrytí není maximální');
}

test('příklad ze specifikace (jeden den)', () => {
  const prefs = [];
  let id = 1;
  for (let i = 0; i < 4; i++) prefs.push({ courierId: id++, day: 1, typeId: T2.id });
  for (let i = 0; i < 3; i++) prefs.push({ courierId: id++, day: 1, typeId: T3.id });
  for (let i = 0; i < 8; i++) prefs.push({ courierId: id++, day: 1, typeId: T4.id });
  const input = { types: [T2, T3, T4], caps: { 1: { [T2.id]: 2, [T3.id]: 4, [T4.id]: 6 } }, prefs, desired: {} };
  const res = reorganize(input);
  checkInvariants(input, res);
  const pref = new Map(prefs.map(p => [p.courierId, p.typeId]));
  const count = (p, g) => res.assignments.filter(a => pref.get(a.courierId) === p && a.typeId === g).length;
  assert.equal(count(T2.id, T2.id), 2, '2 ze 2K dostanou 2K');
  assert.equal(count(T3.id, T3.id), 3, 'všichni 3 z 3K dostanou 3K');
  assert.equal(count(T4.id, T3.id), 1, '1 ze 4K jde na 3K');
  assert.equal(count(T4.id, T4.id), 6, '6 ze 4K dostane 4K');
  assert.equal(count(T4.id, T2.id), 0, 'nikdo ze 4K nejde na 2K');
  assert.equal(res.assignments.length, 12);
  assert.equal(res.stats.downgrades, 1);
  assert.equal(res.stats.coverage, 1);
});

test('nikdy neupgraduje, ani když je volno', () => {
  const input = { types: [T2, T4], caps: { 1: { [T4.id]: 5 } }, prefs: [{ courierId: 1, day: 1, typeId: T2.id }], desired: {} };
  const res = reorganize(input);
  assert.equal(res.assignments.length, 0);
});

test('kýžený počet omezuje přidělení', () => {
  const prefs = [];
  for (let d = 1; d <= 10; d++) prefs.push({ courierId: 1, day: d, typeId: T3.id });
  const caps = {}; for (let d = 1; d <= 10; d++) caps[d] = { [T3.id]: 3 };
  const input = { types: [T3], caps, prefs, desired: { 1: 4 } };
  const res = reorganize(input);
  assert.equal(res.assignments.length, 4);
  checkInvariants(input, res);
});

test('férovost: poměr přidělené/cíl je vyrovnaný', () => {
  // 2 kurýři chtějí stejné dny, garance 1 → mají se střídat
  const prefs = []; const caps = {};
  for (let d = 1; d <= 10; d++) { prefs.push({ courierId: 1, day: d, typeId: T4.id }, { courierId: 2, day: d, typeId: T4.id }); caps[d] = { [T4.id]: 1 }; }
  const input = { types: [T4], caps, prefs, desired: {} };
  const res = reorganize(input);
  checkInvariants(input, res);
  const c1 = res.assignments.filter(a => a.courierId === 1).length;
  assert.equal(c1, 5);
});

test('downgrady jsou rozložené férově', () => {
  // každý den: 2 kurýři chtějí 4K, je 1× 4K a 1× 3K → downgrade se má střídat
  const prefs = []; const caps = {};
  for (let d = 1; d <= 8; d++) { prefs.push({ courierId: 1, day: d, typeId: T4.id }, { courierId: 2, day: d, typeId: T4.id }); caps[d] = { [T4.id]: 1, [T3.id]: 1 }; }
  const input = { types: [T3, T4], caps, prefs, desired: {} };
  const res = reorganize(input);
  checkInvariants(input, res);
  const s = res.stats.perCourier;
  assert.equal(s[0].downgrades, 4); assert.equal(s[1].downgrades, 4);
});

test('deterministický výsledek', () => {
  const input = randomInput(rng(42), 30, 30);
  assert.deepEqual(reorganize(input).assignments, reorganize(input).assignments);
});

function randomInput(r, couriers, days) {
  const types = [T2, T3, T4, T4b, T2b, T5];
  const caps = {};
  for (let d = 1; d <= days; d++) {
    caps[d] = {};
    for (const t of types) { const c = Math.floor(r() * 7) - 1; if (c > 0) caps[d][t.id] = c; }
  }
  const prefs = []; const desired = {};
  for (let c = 1; c <= couriers; c++) {
    const activity = 0.2 + r() * 0.7;
    let n = 0;
    for (let d = 1; d <= days; d++) if (r() < activity) {
      // preferovat silnější K (realistický převis)
      const t = types[Math.floor(Math.pow(r(), 0.7) * types.length)];
      prefs.push({ courierId: c, day: d, typeId: t.id }); n++;
    }
    const mode = r();
    desired[c] = mode < 0.4 ? null : mode < 0.8 ? Math.floor(r() * (n + 1)) : n + 5;
  }
  return { types, caps, prefs, desired };
}

for (const [seed, couriers, days] of [[1, 20, 28], [2, 35, 30], [3, 50, 31], [4, 80, 31], [5, 100, 31], [6, 10, 31], [7, 60, 29], [8, 100, 30]]) {
  test(`náhodný případ seed=${seed} (${couriers} kurýrů × ${days} dní)`, () => {
    const input = randomInput(rng(seed), couriers, days);
    const t0 = Date.now();
    const res = reorganize(input);
    const ms = Date.now() - t0;
    checkInvariants(input, res);
    // maxCoverage ze src (pro kartu „Naplnění“) = nezávislý max-flow = výsledek reorganizace
    assert.equal(maxCoverageSrc(input), maxCoverage(input));
    assert.ok(ms < 5000, `příliš pomalé: ${ms} ms`);
  });
}

/* ---------- férovost: malé cíle nesmí prohrávat remízy ani strádat ---------- */

// optimum max-min poměru: největší λ, pro které jde každému dát ceil(λ·cíl) současně
function optMaxMin(input) {
  const typeById = new Map(input.types.map(t => [t.id, t]));
  const byC = new Map();
  for (const p of input.prefs) { if (!byC.has(p.courierId)) byC.set(p.courierId, []); byC.get(p.courierId).push(p); }
  const tg = new Map([...byC].map(([c, ps]) => [c, targetFor(ps.length, input.desired[c])]));
  const feasible = (lam) => {
    const lim = {}; let need = 0;
    for (const [c, t] of tg) { lim[c] = Math.ceil(lam * t - 1e-9); need += lim[c]; }
    const sub = { ...input, desired: lim };
    // pokrytí s cílem = požadované minimum; feasible ⇔ všechna minima splněna najednou
    return maxCoverage({ ...sub, prefs: input.prefs.filter(p => lim[p.courierId] > 0) }) === need;
  };
  const cands = [...new Set([0, ...[...tg.values()].flatMap(t => Array.from({ length: t + 1 }, (_, a) => (t ? a / t : 0)))])].sort((a, b) => a - b);
  let lo = 0, hi = cands.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (feasible(cands[mid])) lo = mid; else hi = mid - 1; }
  return cands[lo];
}
function ratios(input, res) {
  const sel = {}; for (const p of input.prefs) sel[p.courierId] = (sel[p.courierId] || 0) + 1;
  const got = {}; for (const a of res.assignments) got[a.courierId] = (got[a.courierId] || 0) + 1;
  const out = {};
  for (const c of Object.keys(sel)) { const t = targetFor(sel[c], input.desired[c]); if (t > 0) out[c] = (got[c] || 0) / t; }
  return out;
}

test('regrese: Jan (cíl 4) neprohraje sporný slot s Karlem (cíl 25)', () => {
  // Karel chce dny 1–25, Jan dny 1–4; dny 1–3 mají 2 místa, den 4 jen 1 → sporný slot
  const prefs = []; const caps = {};
  for (let d = 1; d <= 25; d++) { prefs.push({ courierId: 2, day: d, typeId: T4.id }); caps[d] = { [T4.id]: d <= 3 ? 2 : 1 }; }
  for (let d = 1; d <= 4; d++) prefs.push({ courierId: 1, day: d, typeId: T4.id });
  const input = { types: [T4], caps, prefs, desired: {} };
  const res = reorganize(input);
  checkInvariants(input, res);
  const r = ratios(input, res);
  assert.equal(r[1], 1, 'Jan má dostat 4/4');
  assert.equal(r[2], 24 / 25, 'Karel 24/25');
});

test('při stejném poměru má přednost menší cíl', () => {
  // kurýr 1: cíl 1, kurýr 2: cíl 3 (dny 2,3 má jisté) → sporný den 1 → oba by měli poměr ≥ 2/3, menší cíl vyhraje
  const prefs = [{ courierId: 1, day: 1, typeId: T4.id }, { courierId: 2, day: 1, typeId: T4.id }, { courierId: 2, day: 2, typeId: T4.id }, { courierId: 2, day: 3, typeId: T4.id }];
  const caps = { 1: { [T4.id]: 1 }, 2: { [T4.id]: 1 }, 3: { [T4.id]: 1 } };
  const input = { types: [T4], caps, prefs, desired: {} };
  const r = ratios(input, reorganize(input));
  assert.equal(r[1], 1);
  assert.equal(r[2], 2 / 3);
});

test('silný převis: kurýři s cílem 1–2 nestrádají, min. poměr je max-min optimální', () => {
  const r = rng(99);
  let positive = 0;
  for (let run = 0; run < 6; run++) {
    const days = 31; const types = [T2, T3, T4];
    const caps = {}; for (let d = 1; d <= days; d++) { caps[d] = {}; for (const t of types) { const c = Math.floor(r() * 3); if (c) caps[d][t.id] = c; } }
    const prefs = []; const desired = {};
    for (let c = 1; c <= 60; c++) {
      const n = [1, 2, 4, 12, 25][c % 5];
      const days_ = new Set(); while (days_.size < n) days_.add(1 + Math.floor(r() * days));
      for (const d of days_) { const t = types[Math.floor(r() * types.length)]; if (caps[d][t.id]) prefs.push({ courierId: c, day: d, typeId: t.id }); }
    }
    const input = { types, caps, prefs, desired };
    const res = reorganize(input);
    checkInvariants(input, res);
    const rs = ratios(input, res);
    const min = Math.min(...Object.values(rs));
    const opt = optMaxMin(input);
    assert.equal(min, opt, `run ${run}: min poměr ${min} není max-min optimum ${opt}`);
    if (opt > 0) positive++;
  }
  assert.ok(positive >= 4, 'test má pokrývat hlavně případy, kde nikdo nemusí dostat 0');
});

test('upgrade 3K → 4K je povolen, 2K se neupgraduje', () => {
  const types = [
    { id: 1, k: 2, startMin: 330, label: '2K 5:30' },
    { id: 2, k: 3, startMin: 480, label: '3K 8:00' },
    { id: 3, k: 4, startMin: 300, label: '4K 5:00' },
  ];
  // den 1: garance jen 4K ×2; chtějí: 1× 3K, 1× 2K
  const r = reorganize({ types, caps: { 1: { 3: 2 } }, prefs: [
    { courierId: 1, day: 1, typeId: 2 }, { courierId: 2, day: 1, typeId: 1 },
  ], desired: {} });
  const a = r.assignments;
  assert.equal(a.length, 1);
  assert.equal(a[0].courierId, 1);
  assert.equal(a[0].typeId, 3);
});
