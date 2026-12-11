'use strict';
/**
 * Reorganizace směn – přidělení preferencí kurýrů do garancí.
 *
 * Vstup:
 *   types:   [{ id, k, startMin }]               typy směn (k = počet kol, startMin = minuty od půlnoci)
 *   caps:    { [day]: { [typeId]: count } }      garance pro den a typ
 *   prefs:   [{ courierId, day, typeId }]        preference (max 1 na kurýra a den)
 *   desired: { [courierId]: number|null }        kýžený počet směn (null = počet navolených)
 *
 * Výstup: { assignments: [{ courierId, day, typeId, prefTypeId }], stats }
 *
 * Postup:
 *   1. Min-cost max-flow přes celý měsíc (successive shortest paths, Dijkstra s potenciály):
 *        S → kurýr          j-tá hrana kap. 1, cena fairCost(j, target) – rostoucí v poměru
 *                           (j-1)/target, tj. v poměru kurýra PŘED přidělením j-té směny
 *                           (viz fairCost níže; konvexní → férový poměr, menší cíle nestrádají)
 *        kurýr → (kurýr,den) kap. 1
 *        (kurýr,den) → slot(den,typ) pro typy s K ≤ K preference, cena = penalizace změny
 *        slot → T           kap. = garance
 *      SSP končí v maximálním toku (= max pokrytí) s minimální cenou mezi max toky.
 *      Ceny jsou škálované tak, aby férovost (FAIR) dominovala penalizacím downgradů.
 *   2. Lokální vylepšení: výměny přidělených typů mezi dvěma kurýry v témže dni, pokud
 *      nezvýší celkovou penalizaci a sníží součet čtverců počtu downgradů (férové rozložení).
 * Vše je deterministické (vstupy se řadí podle id).
 */

const FAIR = 1e11;         // škála férovosti – dominuje penalizacím (min. rozdíl dvou poměrů ≈ 3e6)
const FAIR_TIE = 1e5;      // tie-break při shodném poměru: přednost kurýr s menším cílem
const DOWNGRADE_BASE = 1000; // každý downgrade (méně kol)
const DOWNGRADE_STEP = 200;  // za každé další K navíc
const SAME_K_CHANGE = 300;   // stejné K, jiný čas nástupu
const UPGRADE_3K = 1100;     // povolený upgrade 3K → 4K (o něco dražší než downgrade o 1 K)

function penalty(pref, got) {
  if (pref.id === got.id) return 0;
  const dt = Math.round(Math.abs(pref.startMin - got.startMin) / 15); // ≤ 96
  if (got.k === pref.k) return SAME_K_CHANGE + dt;
  if (got.k > pref.k) return UPGRADE_3K + dt;
  return DOWNGRADE_BASE + DOWNGRADE_STEP * (pref.k - got.k - 1) + dt;
}

function allowed(pref, got) {
  // downgrade vždy; upgrade jen z 3K na 4K (2K a ostatní se nikdy neupgradují)
  return got.k <= pref.k || (pref.k === 3 && got.k === 4);
}

/**
 * Cena j-té směny kurýra s cílem `target`.
 *
 * Primárně x² pro x = (j-1)/target (poměr před přidělením). Tím je mezní cena kurýra
 * s nižším poměrem vždy nižší: jednotka se přesune od A k B právě když
 * a_B/t_B < (a_A-1)/t_A, což je přesně podmínka, kdy přesun zvýší minimum poměrů
 * (max-min férovost). Pouhé j/target dávalo všem poslední směnu za stejnou cenu,
 * takže kurýr s malým cílem prohrával remízy (3/4 vs 25/25).
 * Čtverec (ostře konvexní) navíc u výměn přes více kurýrů upřednostní vyrovnání.
 * Sekundárně (při stejném poměru) má přednost menší cíl – po přidělení je jeho poměr
 * vyšší, což odpovídá leximin pořadí. Rozdíl dvou různých poměrů (jmenovatel ≤ 31)
 * je v primární složce ≥ ~3e6 ≫ FAIR_TIE ≫ penalizace downgradu.
 * Ceny jsou celá čísla; součty (≤ ~1e15) jsou ve Float64 přesné.
 */
function fairCost(j, target) {
  const x = (j - 1) / target;
  return Math.round(FAIR * x * x) + Math.round(FAIR_TIE * (1 - 1 / target));
}

/* ---------------- Min-cost flow (SSP + Dijkstra s potenciály) ---------------- */
class MinCostFlow {
  constructor(n) {
    this.n = n;
    this.head = new Int32Array(n).fill(-1);
    this.to = []; this.cap = []; this.cost = []; this.nxt = [];
  }
  addEdge(u, v, cap, cost) {
    const e = this.to.length;
    this.to.push(v); this.cap.push(cap); this.cost.push(cost); this.nxt.push(this.head[u]); this.head[u] = e;
    this.to.push(u); this.cap.push(0); this.cost.push(-cost); this.nxt.push(this.head[v]); this.head[v] = e + 1;
    return e;
  }
  run(s, t) {
    const n = this.n;
    const to = Int32Array.from(this.to), cost = Float64Array.from(this.cost), nxt = Int32Array.from(this.nxt);
    const cap = Int32Array.from(this.cap);
    const h = new Float64Array(n); // všechny počáteční ceny ≥ 0 → potenciály 0 jsou platné
    const dist = new Float64Array(n);
    const prevE = new Int32Array(n);
    const done = new Uint8Array(n);
    let flow = 0, totalCost = 0;
    // binární halda (dist, uzel)
    const hk = new Float64Array(this.to.length + n + 1), hv = new Int32Array(this.to.length + n + 1);
    for (;;) {
      dist.fill(Infinity); done.fill(0); prevE.fill(-1);
      dist[s] = 0;
      let hs = 0;
      const push = (k, v) => {
        let i = hs++;
        while (i > 0) { const p = (i - 1) >> 1; if (hk[p] < k || (hk[p] === k && hv[p] <= v)) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
        hk[i] = k; hv[i] = v;
      };
      const pop = () => {
        const rv = hv[0], rk = hk[0];
        hs--;
        const k = hk[hs], v = hv[hs];
        let i = 0;
        for (;;) {
          let c = 2 * i + 1; if (c >= hs) break;
          if (c + 1 < hs && (hk[c + 1] < hk[c] || (hk[c + 1] === hk[c] && hv[c + 1] < hv[c]))) c++;
          if (hk[c] > k || (hk[c] === k && hv[c] >= v)) break;
          hk[i] = hk[c]; hv[i] = hv[c]; i = c;
        }
        hk[i] = k; hv[i] = v;
        popK = rk; return rv;
      };
      let popK = 0;
      push(0, s);
      while (hs > 0) {
        const u = pop();
        if (done[u] || popK > dist[u]) continue;
        done[u] = 1;
        for (let e = this.head[u]; e !== -1; e = nxt[e]) {
          if (cap[e] <= 0) continue;
          const v = to[e];
          const nd = dist[u] + cost[e] + h[u] - h[v];
          if (nd < dist[v] - 1e-9) { dist[v] = nd; prevE[v] = e; push(nd, v); }
        }
      }
      if (dist[t] === Infinity) break;
      for (let v = 0; v < n; v++) if (dist[v] !== Infinity) h[v] += dist[v];
      let f = Infinity;
      for (let v = t; v !== s; v = to[prevE[v] ^ 1]) f = Math.min(f, cap[prevE[v]]);
      for (let v = t; v !== s; v = to[prevE[v] ^ 1]) { cap[prevE[v]] -= f; cap[prevE[v] ^ 1] += f; totalCost += f * cost[prevE[v]]; }
      flow += f;
    }
    this.finalCap = cap;
    return { flow, cost: totalCost };
  }
}

/* ---------------- Pomocné ---------------- */
function normalize(input) {
  const typeById = new Map();
  for (const t of input.types) typeById.set(Number(t.id), { id: Number(t.id), k: Number(t.k), startMin: Number(t.startMin) || 0 });
  const caps = {};
  for (const [d, row] of Object.entries(input.caps || {})) {
    for (const [tid, c] of Object.entries(row || {})) {
      const n = Math.max(0, Math.floor(Number(c) || 0));
      if (n > 0 && typeById.has(Number(tid))) { (caps[Number(d)] ||= {})[Number(tid)] = n; }
    }
  }
  const prefMap = new Map(); // courierId -> Map(day -> typeId)
  for (const p of input.prefs || []) {
    const cid = Number(p.courierId), day = Number(p.day), tid = Number(p.typeId);
    if (!typeById.has(tid)) continue;
    if (!prefMap.has(cid)) prefMap.set(cid, new Map());
    prefMap.get(cid).set(day, tid); // max 1/den
  }
  const desired = {};
  for (const [cid, v] of Object.entries(input.desired || {})) desired[Number(cid)] = v;
  return { typeById, caps, prefMap, desired };
}

function targetFor(selected, desired) {
  const d = desired === null || desired === undefined || desired === '' ? selected : Math.max(0, Math.floor(Number(desired)));
  return Math.min(selected, Number.isFinite(d) ? d : selected);
}

/* ---------------- Hlavní funkce ---------------- */
function reorganize(input) {
  const { typeById, caps, prefMap, desired } = normalize(input);
  const courierIds = [...prefMap.keys()].sort((a, b) => a - b);
  const days = Object.keys(caps).map(Number).sort((a, b) => a - b);

  // uzly
  let nid = 2; const S = 0, T = 1;
  const slotNode = new Map(); // `${day}:${tid}` -> node
  const slotList = [];
  for (const d of days) {
    const tids = Object.keys(caps[d]).map(Number).sort((a, b) => a - b);
    for (const tid of tids) { slotNode.set(`${d}:${tid}`, nid); slotList.push({ node: nid, day: d, tid, cap: caps[d][tid] }); nid++; }
  }
  const courierNode = new Map();
  const cdEdges = []; // { e, courierId, day, prefTid, gotTid }
  const plan = [];
  for (const cid of courierIds) {
    const prefs = prefMap.get(cid);
    const target = targetFor(prefs.size, desired[cid]);
    plan.push({ cid, prefs, target });
  }
  // počet uzlů
  let count = nid + courierIds.length;
  for (const p of plan) count += p.prefs.size;
  const g = new MinCostFlow(count);
  for (const s of slotList) g.addEdge(s.node, T, s.cap, 0);
  for (const { cid, prefs, target } of plan) {
    const cn = nid++; courierNode.set(cid, cn);
    for (let j = 1; j <= target; j++) g.addEdge(S, cn, 1, fairCost(j, target));
    const pdays = [...prefs.keys()].sort((a, b) => a - b);
    for (const d of pdays) {
      const cd = nid++;
      g.addEdge(cn, cd, 1, 0);
      const pref = typeById.get(prefs.get(d));
      const row = caps[d];
      if (!row) continue;
      const cand = Object.keys(row).map(Number).map(t => typeById.get(t)).filter(t => allowed(pref, t))
        .sort((a, b) => penalty(pref, a) - penalty(pref, b) || a.id - b.id);
      for (const t of cand) {
        const e = g.addEdge(cd, slotNode.get(`${d}:${t.id}`), 1, penalty(pref, t));
        cdEdges.push({ e, courierId: cid, day: d, prefTid: pref.id, gotTid: t.id });
      }
    }
  }
  g.run(S, T);
  let assignments = [];
  for (const x of cdEdges) if (g.finalCap[x.e] === 0) assignments.push({ courierId: x.courierId, day: x.day, typeId: x.gotTid, prefTypeId: x.prefTid });

  assignments = balanceDowngrades(assignments, typeById);
  assignments.sort((a, b) => a.day - b.day || a.courierId - b.courierId);
  const stats = computeStats(input, assignments);
  return { assignments: assignments.map(({ courierId, day, typeId }) => ({ courierId, day, typeId })), stats };
}

/** Lokální výměny v rámci dne: vyrovnání počtu downgradů mezi kurýry. */
function balanceDowngrades(assignments, typeById) {
  const isDg = (a) => typeById.get(a.typeId).k < typeById.get(a.prefTypeId).k;
  const pen = (a, tid) => penalty(typeById.get(a.prefTypeId), typeById.get(tid));
  const dgCount = new Map();
  for (const a of assignments) if (isDg(a)) dgCount.set(a.courierId, (dgCount.get(a.courierId) || 0) + 1);
  const byDay = new Map();
  for (const a of assignments) { if (!byDay.has(a.day)) byDay.set(a.day, []); byDay.get(a.day).push(a); }
  for (const list of byDay.values()) list.sort((a, b) => a.courierId - b.courierId);
  const dg = (cid) => dgCount.get(cid) || 0;
  let improved = true, guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (const day of [...byDay.keys()].sort((a, b) => a - b)) {
      const list = byDay.get(day);
      for (let i = 0; i < list.length; i++) {
        for (let j = 0; j < list.length; j++) {
          const a = list[i], b = list[j];
          if (i === j || a.typeId === b.typeId) continue;
          const A = typeById.get(a.prefTypeId), B = typeById.get(b.prefTypeId);
          if (!allowed(A, typeById.get(b.typeId)) || !allowed(B, typeById.get(a.typeId))) continue;
          const before = pen(a, a.typeId) + pen(b, b.typeId);
          const after = pen(a, b.typeId) + pen(b, a.typeId);
          if (after > before) continue;
          const aDgBefore = isDg(a) ? 1 : 0, bDgBefore = isDg(b) ? 1 : 0;
          const aDgAfter = typeById.get(b.typeId).k < A.k ? 1 : 0;
          const bDgAfter = typeById.get(a.typeId).k < B.k ? 1 : 0;
          const na = dg(a.courierId) - aDgBefore + aDgAfter, nb = dg(b.courierId) - bDgBefore + bDgAfter;
          const sqBefore = dg(a.courierId) ** 2 + dg(b.courierId) ** 2;
          const sqAfter = na ** 2 + nb ** 2;
          if (after < before || sqAfter < sqBefore) {
            if (after === before && sqAfter >= sqBefore) continue;
            const t = a.typeId; a.typeId = b.typeId; b.typeId = t;
            dgCount.set(a.courierId, na); dgCount.set(b.courierId, nb);
            improved = true;
          }
        }
      }
    }
  }
  return assignments;
}

/**
 * Maximální dosažitelné pokrytí garancí (bez ohledu na ceny): stejný graf jako reorganize()
 * – kurýr nejvýše `target` směn, v den své preference jen typ se stejným nebo nižším K –
 * ale čistý max-flow (Dinic). Výsledek = počet pokrytých míst, kterého reorganizace dosáhne.
 */
function maxCoverage(input) {
  const { typeById, caps, prefMap, desired } = normalize(input);
  const head = [], to = [], cap = [], nxt = [];
  let n = 2; const S = 0, T = 1;
  const add = (u, v, c) => {
    to.push(v); cap.push(c); nxt.push(head[u] ?? -1); head[u] = to.length - 1;
    to.push(u); cap.push(0); nxt.push(head[v] ?? -1); head[v] = to.length - 1;
  };
  const slot = new Map();
  for (const [d, row] of Object.entries(caps)) for (const [tid, c] of Object.entries(row)) { slot.set(`${d}:${tid}`, n); add(n, T, c); n++; }
  for (const [cid, prefs] of prefMap) {
    const target = targetFor(prefs.size, desired[cid]);
    if (target <= 0) continue;
    const cn = n++; add(S, cn, target);
    for (const [d, tid] of prefs) {
      const row = caps[d]; if (!row) continue;
      const pref = typeById.get(tid);
      const cd = n++; add(cn, cd, 1);
      for (const t of Object.keys(row).map(Number)) if (allowed(pref, typeById.get(t))) add(cd, slot.get(`${d}:${t}`), 1);
    }
  }
  let flow = 0;
  const level = new Int32Array(n), it = new Int32Array(n);
  const bfs = () => {
    level.fill(-1); level[S] = 0; const q = [S];
    for (let i = 0; i < q.length; i++) for (let e = head[q[i]] ?? -1; e !== -1; e = nxt[e]) if (cap[e] > 0 && level[to[e]] < 0) { level[to[e]] = level[q[i]] + 1; q.push(to[e]); }
    return level[T] >= 0;
  };
  const dfs = (u, f) => {
    if (u === T) return f;
    for (; it[u] !== -1; it[u] = nxt[it[u]]) {
      const e = it[u], v = to[e];
      if (cap[e] > 0 && level[v] === level[u] + 1) {
        const got = dfs(v, Math.min(f, cap[e]));
        if (got > 0) { cap[e] -= got; cap[e ^ 1] += got; return got; }
      }
    }
    return 0;
  };
  while (bfs()) {
    for (let i = 0; i < n; i++) it[i] = head[i] ?? -1;
    let f; while ((f = dfs(S, Infinity)) > 0) flow += f;
  }
  return flow;
}

/** Statistiky pro aktuální přidělení (i po ručních úpravách). */
function computeStats(input, assignments) {
  const { typeById, caps, prefMap, desired } = normalize(input);
  let capsTotal = 0;
  for (const row of Object.values(caps)) for (const c of Object.values(row)) capsTotal += c;
  const slotUse = {};
  const per = new Map();
  const ensure = (cid) => {
    if (!per.has(cid)) {
      const prefs = prefMap.get(cid) || new Map();
      const des = desired[cid];
      const effDesired = des === null || des === undefined ? prefs.size : Number(des);
      per.set(cid, { courierId: cid, selected: prefs.size, desired: effDesired, target: targetFor(prefs.size, des), assigned: 0, downgrades: 0, upgrades: 0, changes: 0 });
    }
    return per.get(cid);
  };
  for (const cid of prefMap.keys()) ensure(cid);
  for (const a of assignments) {
    const s = ensure(Number(a.courierId));
    s.assigned++;
    const key = `${a.day}:${a.typeId}`; slotUse[key] = (slotUse[key] || 0) + 1;
    const prefTid = prefMap.get(Number(a.courierId))?.get(Number(a.day));
    const got = typeById.get(Number(a.typeId)), pref = typeById.get(prefTid);
    if (got && pref) {
      if (got.k < pref.k) s.downgrades++;
      else if (got.k > pref.k) { s.upgrades++; s.changes++; }
      else if (got.id !== pref.id) s.changes++;
    }
  }
  let covered = 0;
  for (const [key, n] of Object.entries(slotUse)) {
    const [d, t] = key.split(':').map(Number);
    covered += Math.min(n, caps[d]?.[t] || 0);
  }
  const perCourier = [...per.values()].sort((a, b) => a.courierId - b.courierId);
  for (const p of perCourier) p.ratio = p.target > 0 ? p.assigned / p.target : null;
  const totalDowngrades = perCourier.reduce((s, p) => s + p.downgrades, 0);
  const totalAssigned = perCourier.reduce((s, p) => s + p.assigned, 0);
  const totalPrefs = perCourier.reduce((s, p) => s + p.selected, 0);
  return {
    capsTotal, covered, coverage: capsTotal ? covered / capsTotal : 0,
    assigned: totalAssigned, prefsTotal: totalPrefs, downgrades: totalDowngrades,
    perCourier,
  };
}

module.exports = { reorganize, maxCoverage, fairCost, computeStats, penalty, allowed, MinCostFlow, targetFor };
