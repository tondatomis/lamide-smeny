'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { pool, getSetting, setSetting, tx } = require('./db');
const { setSession, clearSession, requireAuth, requireAdmin, requireCourier, hashTag } = require('./auth');
const T = require('./time');
const { reorganize, computeStats, maxCoverage } = require('./reorg');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

/* ---------------- Přihlášení ---------------- */
// Omezení pokusů: hlavní limit je na dvojici IP + účet (jméno kurýra / uživatelské jméno admina),
// takže kurýři za společnou IP (sklad, mobilní operátor) se navzájem neblokují. Úspěšné přihlášení
// limit účtu vynuluje. Globální limit na IP je jen pojistka proti plošnému zkoušení.
const WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 10;
const IP_LIMIT = 100;
const attempts = new Map(); // klíč -> { n, reset }
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
function over(key, limit) {
  const a = attempts.get(key);
  return !!a && a.reset > Date.now() && a.n >= limit;
}
function bump(key) {
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || a.reset <= now) attempts.set(key, { n: 1, reset: now + WINDOW_MS });
  else a.n++;
}
function loginKeys(req) {
  const ip = req.ip;
  const b = req.body || {};
  const account = b.type === 'admin' ? `a:${norm(b.username)}` : `c:${norm(b.name)}`;
  return { ipKey: `ip:${ip}`, accKey: `acc:${ip}:${account}` };
}
function throttled(keys) { return over(keys.ipKey, IP_LIMIT) || over(keys.accKey, ACCOUNT_LIMIT); }
function fail(keys) { bump(keys.ipKey); bump(keys.accKey); }
function succeed(keys) { attempts.delete(keys.accKey); }
// úklid prošlých záznamů, ať mapa neroste donekonečna
setInterval(() => { const now = Date.now(); for (const [k, a] of attempts) if (a.reset <= now) attempts.delete(k); }, WINDOW_MS).unref();

router.post('/login', wrap(async (req, res) => {
  const keys = loginKeys(req);
  if (throttled(keys)) return bad(res, 'Příliš mnoho pokusů. Zkuste to za chvíli.', 429);
  const { type } = req.body || {};
  if (type === 'admin') {
    const { username, password } = req.body;
    const { rows } = await pool.query('SELECT * FROM admins WHERE lower(username) = lower($1)', [String(username || '').trim()]);
    const a = rows[0];
    if (!a || !(await bcrypt.compare(String(password || ''), a.password_hash))) { fail(keys); return bad(res, 'Nesprávné jméno nebo heslo', 401); }
    succeed(keys);
    setSession(req, res, { role: 'admin', id: a.id, hv: hashTag(a.password_hash) });
    return res.json({ user: { role: 'admin', id: a.id, name: a.username } });
  }
  if (type === 'courier') {
    const code = String(req.body.code || '').trim();
    if (!/^\d{5}$/.test(code)) { fail(keys); return bad(res, 'ID musí mít 5 číslic', 401); }
    const { rows } = await pool.query('SELECT * FROM couriers WHERE code = $1 AND active', [code]);
    const c = rows[0];
    if (!c || norm(c.name) !== norm(req.body.name)) { fail(keys); return bad(res, 'Nesprávné jméno nebo ID', 401); }
    succeed(keys);
    setSession(req, res, { role: 'courier', id: c.id });
    return res.json({ user: { role: 'courier', id: c.id, name: c.name, code: c.code } });
  }
  return bad(res, 'Neplatný typ přihlášení');
}));

router.post('/logout', (req, res) => { clearSession(res); res.json({ ok: true }); });

router.get('/me', (req, res) => {
  res.json({ user: req.user, today: T.pragueToday(), currentMonth: T.currentMonth() });
});

/* ---------------- Data měsíce ---------------- */
const fmtTime = (t) => { const m = T.timeToMin(t); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const typeOut = (r) => ({ id: r.id, k: r.k, startTime: r.start_time, startMin: T.timeToMin(r.start_time), label: `${r.k}K ${fmtTime(r.start_time)}`, active: r.active });

async function loadMonth(ym) {
  const [types, caps, prefs, desired, run, assigns, overrides] = await Promise.all([
    // každý měsíc má vlastní set typů směn = typy s garancí v tomto měsíci (+ typy, na které tu ještě odkazují volby/přidělení)
    pool.query(`SELECT * FROM shift_types WHERE id IN (SELECT shift_type_id FROM caps WHERE month = $1 AND count > 0)
                OR id IN (SELECT shift_type_id FROM preferences WHERE month = $1)
                OR id IN (SELECT shift_type_id FROM assignments WHERE month = $1)
                ORDER BY k, start_time, id`, [ym]),
    pool.query('SELECT day, shift_type_id, count FROM caps WHERE month = $1 AND count > 0', [ym]),
    pool.query(`SELECT p.courier_id, p.day, p.shift_type_id FROM preferences p JOIN couriers c ON c.id = p.courier_id
                WHERE p.month = $1 AND c.active ORDER BY p.day, p.courier_id`, [ym]),
    pool.query('SELECT d.courier_id, d.count FROM desired d JOIN couriers c ON c.id = d.courier_id WHERE d.month = $1 AND c.active', [ym]),
    pool.query('SELECT * FROM reorg_runs WHERE month = $1', [ym]),
    // deaktivovaný kurýr je vyřazen všude stejně (preference, kýžený počet i přidělení → statistiky,
    // pokrytí, graf, rozpis); data se nemažou, po opětovné aktivaci se vrátí
    pool.query(`SELECT a.day, a.courier_id, a.shift_type_id, a.manual FROM assignments a JOIN couriers c ON c.id = a.courier_id
                WHERE a.month = $1 AND c.active ORDER BY a.day, a.courier_id`, [ym]),
    getSetting('override_months', []),
  ]);
  const capMap = {};
  for (const r of caps.rows) (capMap[r.day] ||= {})[r.shift_type_id] = r.count;
  return {
    month: ym,
    days: T.daysInMonth(ym),
    firstWeekday: T.weekdayIndex(ym, 1),
    status: T.windowStatus(ym, overrides),
    types: types.rows.map(typeOut),
    caps: capMap,
    prefs: prefs.rows.map(r => ({ courierId: r.courier_id, day: r.day, typeId: r.shift_type_id })),
    // kýžený počet = vždy počet navolených směn (ruční zadání kurýrem bylo zrušeno)
    desired: {},
    run: run.rows[0] ? { createdAt: run.rows[0].created_at, published: run.rows[0].published, publishedAt: run.rows[0].published_at } : null,
    assignments: assigns.rows.map(r => ({ courierId: r.courier_id, day: r.day, typeId: r.shift_type_id, manual: r.manual })),
  };
}

function aggregatePrefs(prefs) {
  const agg = {};
  for (const p of prefs) { const row = (agg[p.day] ||= {}); row[p.typeId] = (row[p.typeId] || 0) + 1; }
  return agg;
}

function offeredOnly(caps) {
  const out = {};
  for (const [d, row] of Object.entries(caps)) {
    for (const [t, c] of Object.entries(row)) if (c > 0) (out[d] ||= {})[t] = 1;
  }
  return out;
}

async function monthForCourier(ym, user) {
  const m = await loadMonth(ym);
  const mine = {};
  for (const p of m.prefs) if (p.courierId === user.id) mine[p.day] = p.typeId;
  const myAssigned = {};
  if (m.run?.published) for (const a of m.assignments) if (a.courierId === user.id) myAssigned[a.day] = a.typeId;
  return {
    month: m.month, days: m.days, firstWeekday: m.firstWeekday, status: m.status,
    // kurýr vidí jen, které směny jsou vypsané (1 = vypsaná), ne počty garancí ani obsazenost
    types: m.types, caps: offeredOnly(m.caps),
    prefCounts: {},
    mine, desired: m.desired[user.id] ?? null,
    published: !!m.run?.published, assigned: myAssigned,
  };
}

async function monthForAdmin(ym) {
  const m = await loadMonth(ym);
  const couriers = (await pool.query('SELECT id, name, code, active FROM couriers ORDER BY name, id')).rows;
  const statsInput = { types: m.types, caps: m.caps, prefs: m.prefs, desired: m.desired };
  return {
    ...m,
    prefCounts: aggregatePrefs(m.prefs),
    couriers,
    stats: m.run ? computeStats(statsInput, m.assignments) : null,
    // původní stav: maxCovered = kolik míst lze nejvýš pokrýt (s downgrady a kýženými počty) – totéž, co dá reorganizace
    original: { ...computeStats(statsInput, []), maxCovered: maxCoverage(statsInput) },
  };
}

const monthParam = (req, res) => {
  const ym = req.params.ym;
  if (!T.isValidMonth(ym)) { bad(res, 'Neplatný měsíc'); return null; }
  return ym;
};

router.get('/month/:ym', requireAuth, wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  res.json(req.user.role === 'admin' ? await monthForAdmin(ym) : await monthForCourier(ym, req.user));
}));

/* ---------------- Kurýr: preference ---------------- */
async function assertOpen(ym) {
  const overrides = await getSetting('override_months', []);
  return T.windowStatus(ym, overrides).state === 'open';
}

async function isPublished(ym) {
  const { rows } = await pool.query('SELECT published FROM reorg_runs WHERE month = $1', [ym]);
  return !!rows[0]?.published;
}
const LOCKED_MSG = 'Rozpis je zveřejněn – volba je uzavřena';

router.put('/my/pref', requireCourier, wrap(async (req, res) => {
  const { month, day, shiftTypeId } = req.body || {};
  if (!T.isValidMonth(month)) return bad(res, 'Neplatný měsíc');
  const d = Number(day);
  if (!Number.isInteger(d) || d < 1 || d > T.daysInMonth(month)) return bad(res, 'Neplatný den');
  if (!(await assertOpen(month))) return bad(res, 'Volba pro tento měsíc není otevřená', 403);
  if (await isPublished(month)) return bad(res, LOCKED_MSG, 403);
  if (shiftTypeId === null || shiftTypeId === undefined || shiftTypeId === '') {
    await pool.query('DELETE FROM preferences WHERE courier_id = $1 AND month = $2 AND day = $3', [req.user.id, month, d]);
  } else {
    const { rows } = await pool.query(
      `SELECT c.count FROM caps c JOIN shift_types t ON t.id = c.shift_type_id
       WHERE c.month = $1 AND c.day = $2 AND c.shift_type_id = $3 AND c.count > 0`, [month, d, Number(shiftTypeId)]);
    if (!rows.length) return bad(res, 'Tato směna v daný den není vypsaná');
    await pool.query(
      `INSERT INTO preferences (courier_id, month, day, shift_type_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (courier_id, month, day) DO UPDATE SET shift_type_id = EXCLUDED.shift_type_id, updated_at = now()`,
      [req.user.id, month, d, Number(shiftTypeId)]);
  }
  res.json(await monthForCourier(month, req.user));
}));

router.put('/my/desired', requireCourier, wrap(async (req, res) => {
  const { month, count } = req.body || {};
  if (!T.isValidMonth(month)) return bad(res, 'Neplatný měsíc');
  if (!(await assertOpen(month))) return bad(res, 'Volba pro tento měsíc není otevřená', 403);
  if (await isPublished(month)) return bad(res, LOCKED_MSG, 403);
  if (count === null || count === undefined || count === '') {
    await pool.query('DELETE FROM desired WHERE courier_id = $1 AND month = $2', [req.user.id, month]);
  } else {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 0 || n > 31) return bad(res, 'Počet musí být 0–31');
    await pool.query(
      `INSERT INTO desired (courier_id, month, count) VALUES ($1, $2, $3)
       ON CONFLICT (courier_id, month) DO UPDATE SET count = EXCLUDED.count`, [req.user.id, month, n]);
  }
  res.json(await monthForCourier(month, req.user));
}));

/* ---------------- Admin: typy směn ---------------- */
const admin = express.Router();
admin.use(requireAdmin);

function validType(body) {
  const k = Number(body.k);
  const t = String(body.startTime || '').trim();
  if (!Number.isInteger(k) || k < 1 || k > 5) return { error: 'Počet kol K musí být 1–5' };
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return { error: 'Čas nástupu ve formátu HH:MM' };
  return { k, startTime: `${m[1].padStart(2, '0')}:${m[2]}` };
}

admin.get('/shift-types', wrap(async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM shift_types ORDER BY active DESC, k, start_time, id');
  res.json({ types: rows.map(typeOut) });
}));

admin.post('/shift-types', wrap(async (req, res) => {
  const v = validType(req.body || {}); if (v.error) return bad(res, v.error);
  const dup = await pool.query('SELECT id, active FROM shift_types WHERE k = $1 AND start_time = $2', [v.k, v.startTime]);
  if (dup.rows[0]?.active) return bad(res, 'Tento typ směny už existuje');
  let row;
  if (dup.rows[0]) row = (await pool.query('UPDATE shift_types SET active = true WHERE id = $1 RETURNING *', [dup.rows[0].id])).rows[0];
  else row = (await pool.query('INSERT INTO shift_types (k, start_time) VALUES ($1, $2) RETURNING *', [v.k, v.startTime])).rows[0];
  res.status(201).json({ type: typeOut(row) });
}));

admin.patch('/shift-types/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = (await pool.query('SELECT * FROM shift_types WHERE id = $1', [id])).rows[0];
  if (!cur) return bad(res, 'Typ nenalezen', 404);
  // jen změna aktivity (obnovení archivovaného typu) – K a čas se nevalidují znovu
  const onlyActive = req.body.k === undefined && req.body.startTime === undefined;
  const v = onlyActive ? { k: cur.k, startTime: cur.start_time } : validType({ k: req.body.k ?? cur.k, startTime: req.body.startTime ?? cur.start_time });
  if (v.error) return bad(res, v.error);
  const active = typeof req.body.active === 'boolean' ? req.body.active : cur.active;
  const row = (await pool.query('UPDATE shift_types SET k = $2, start_time = $3, active = $4 WHERE id = $1 RETURNING *', [id, v.k, v.startTime, active])).rows[0];
  res.json({ type: typeOut(row) });
}));

admin.delete('/shift-types/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const used = await pool.query(`SELECT (SELECT count(*) FROM caps WHERE shift_type_id = $1) + (SELECT count(*) FROM preferences WHERE shift_type_id = $1)
                                  + (SELECT count(*) FROM assignments WHERE shift_type_id = $1) AS n`, [id]);
  if (Number(used.rows[0].n) > 0) {
    await pool.query('UPDATE shift_types SET active = false WHERE id = $1', [id]);
    return res.json({ ok: true, archived: true });
  }
  await pool.query('DELETE FROM shift_types WHERE id = $1', [id]);
  res.json({ ok: true, deleted: true });
}));

/* ---------------- Admin: garance ---------------- */
/**
 * Garance jsou po celý měsíc stejné: pro každý typ jedno číslo „směn denně“. V DB se dál ukládají
 * po dnech (kalendář a reorganizace beze změny). Starší data s různými hodnotami po dnech se zobrazí
 * jako nejčastější hodnota daného typu v měsíci (dny bez garance = 0).
 */
function dailyFromCaps(caps, days) {
  const ids = new Set();
  for (const row of Object.values(caps)) for (const t of Object.keys(row)) ids.add(Number(t));
  const out = {};
  for (const tid of ids) {
    const freq = new Map();
    for (let d = 1; d <= days; d++) { const v = caps[d]?.[tid] || 0; freq.set(v, (freq.get(v) || 0) + 1); }
    let best = 0, bestN = -1;
    for (const [v, n] of freq) if (n > bestN || (n === bestN && v > best)) { best = v; bestN = n; }
    if (best > 0) out[tid] = best;
  }
  return out;
}
function capsUniform(caps, days) {
  const ids = new Set();
  for (const row of Object.values(caps)) for (const t of Object.keys(row)) ids.add(t);
  for (const t of ids) {
    let v = 0;
    for (let d = 1; d <= days; d++) { const x = caps[d]?.[t] || 0; if (!x) continue; if (!v) v = x; else if (x !== v) return false; }
  }
  return true;
}

admin.get('/caps/:ym', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const m = await loadMonth(ym);
  const has = Object.keys(m.caps).length > 0;
  const out = {
    month: ym, days: m.days, firstWeekday: m.firstWeekday, types: m.types, caps: m.caps,
    hasCaps: has,
    // denní počet pro každý typ; měsíc bez garancí = naposledy uložené hodnoty jako návrh
    daily: has ? dailyFromCaps(m.caps, m.days) : await getSetting('caps_daily', {}),
    uniform: capsUniform(m.caps, m.days),
  };
  // řádky setu směn měsíce; měsíc bez garancí = set posledního vygenerovaného měsíce jako návrh
  out.rows = has ? await monthRows({}, m.caps, m.days) : await monthRows(out.daily);
  res.json(out);
}));

admin.put('/caps/:ym', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const list = Array.isArray(req.body?.caps) ? req.body.caps : null;
  if (!list) return bad(res, 'Chybí seznam garancí');
  const days = T.daysInMonth(ym);
  await tx(async (c) => {
    for (const it of list) {
      const day = Number(it.day), tid = Number(it.typeId), n = Number(it.count);
      if (!Number.isInteger(day) || day < 1 || day > days || !Number.isInteger(tid) || !Number.isInteger(n) || n < 0 || n > 999) continue;
      if (n === 0) await c.query('DELETE FROM caps WHERE month = $1 AND day = $2 AND shift_type_id = $3', [ym, day, tid]);
      else await c.query(`INSERT INTO caps (month, day, shift_type_id, count) VALUES ($1, $2, $3, $4)
                          ON CONFLICT (month, day, shift_type_id) DO UPDATE SET count = EXCLUDED.count`, [ym, day, tid, n]);
    }
  });
  const m = await loadMonth(ym);
  res.json({ ok: true, caps: m.caps });
}));

/** Řádky setu směn měsíce: [{ k, startTime, label, count }] seřazené podle K a času. */
async function monthRows(daily, caps = null, days = 0) {
  const ids = new Set(Object.keys(daily).map(Number));
  if (caps) for (const row of Object.values(caps)) for (const t of Object.keys(row)) ids.add(Number(t));
  if (!ids.size) return [];
  const { rows } = await pool.query('SELECT * FROM shift_types WHERE id = ANY($1::int[]) ORDER BY k, start_time', [[...ids]]);
  return rows.map(r => {
    const t = typeOut(r);
    let count = daily[r.id] || 0, sel = null;
    if (caps) {
      // dny, kdy má typ garanci; počet = nejčastější nenulová hodnota
      const on = [], freq = new Map();
      for (let d = 1; d <= days; d++) { const v = caps[d]?.[r.id] || 0; if (v > 0) { on.push(d); freq.set(v, (freq.get(v) || 0) + 1); } }
      let best = 0, bestN = -1;
      for (const [v, n] of freq) if (n > bestN || (n === bestN && v > best)) { best = v; bestN = n; }
      count = best;
      if (on.length < days) sel = on;
    }
    return { k: t.k, startTime: t.startTime, label: t.label, count, days: sel };
  }).filter(r => r.count > 0);
}

/**
 * body: { rows: [{ k, startTime, count }] } – set typů směn měsíce s počtem směn denně.
 * Přepíše garance celého měsíce (každý den stejně). Typ, který v setu není, z měsíce zmizí
 * i s volbami kurýrů a přidělením. Typy směn (K + čas) se zakládají a sdílí na pozadí.
 * Starší tvar { daily: { [typeId]: n }, removed: [ids] } funguje dál.
 */
admin.post('/caps/:ym/generate', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const body = req.body || {};
  const clean = {};
  const dayset = {}; // typeId -> [dny] (jen u „Výběr“)
  const days = T.daysInMonth(ym);
  const okCount = (n) => Number.isInteger(n) && n >= 0 && n <= 999;
  if (Array.isArray(body.rows)) {
    const seen = new Set();
    for (const r of body.rows) {
      const v = validType(r || {}); if (v.error) return bad(res, v.error);
      const n = Number(r.count);
      if (!okCount(n)) return bad(res, 'Počet směn denně musí být celé číslo 0–999');
      const key = `${v.k}|${v.startTime}`;
      if (seen.has(key)) return bad(res, `Směna ${v.k}K ${v.startTime} je v seznamu dvakrát`);
      seen.add(key);
      let sel = null;
      if (Array.isArray(r.days)) {
        sel = [...new Set(r.days.map(Number))].filter(d => Number.isInteger(d) && d >= 1 && d <= days).sort((a, b) => a - b);
        if (sel.length === days) sel = null;
        else if (!sel.length) continue;
      }
      if (!n) continue;
      const found = (await pool.query('SELECT id FROM shift_types WHERE k = $1 AND start_time = $2 ORDER BY id LIMIT 1', [v.k, v.startTime])).rows[0];
      const id = found ? found.id : (await pool.query('INSERT INTO shift_types (k, start_time) VALUES ($1, $2) RETURNING id', [v.k, v.startTime])).rows[0].id;
      clean[id] = n;
      if (sel) dayset[id] = sel;
    }
  } else {
    const daily = body.daily;
    if (!daily || typeof daily !== 'object' || Array.isArray(daily)) return bad(res, 'Chybí počty směn');
    const known = new Set((await pool.query('SELECT id FROM shift_types')).rows.map(r => r.id));
    for (const [k, v] of Object.entries(daily)) {
      const tid = Number(k), n = Number(v);
      if (!known.has(tid)) continue;
      if (!okCount(n)) return bad(res, 'Počet směn denně musí být celé číslo 0–999');
      if (n > 0) clean[tid] = n;
    }
    for (const id of (Array.isArray(body.removed) ? body.removed : []).map(Number)) delete clean[id];
  }
  const keep = Object.keys(clean).map(Number);
  await tx(async (c) => {
    // typy mimo set měsíce: pryč i volby kurýrů a přidělení v tomto měsíci
    await c.query('DELETE FROM preferences WHERE month = $1 AND NOT (shift_type_id = ANY($2::int[]))', [ym, keep]);
    await c.query('DELETE FROM assignments WHERE month = $1 AND NOT (shift_type_id = ANY($2::int[]))', [ym, keep]);
    await c.query('DELETE FROM caps WHERE month = $1', [ym]);
    // volby a přidělení na dny, kdy typ nově nemá garanci
    for (const [tid, sel] of Object.entries(dayset)) {
      await c.query('DELETE FROM preferences WHERE month = $1 AND shift_type_id = $2 AND NOT (day = ANY($3::int[]))', [ym, Number(tid), sel]);
      await c.query('DELETE FROM assignments WHERE month = $1 AND shift_type_id = $2 AND NOT (day = ANY($3::int[]))', [ym, Number(tid), sel]);
    }
    const vals = [], params = [ym];
    for (let d = 1; d <= days; d++) for (const [tid, n] of Object.entries(clean)) {
      if (dayset[tid] && !dayset[tid].includes(d)) continue;
      params.push(d, Number(tid), n);
      vals.push(`($1, $${params.length - 2}, $${params.length - 1}, $${params.length})`);
    }
    if (vals.length) await c.query(`INSERT INTO caps (month, day, shift_type_id, count) VALUES ${vals.join(',')}`, params);
    // úklid na pozadí: „aktivní“ je typ použitý v aktuálním či budoucím měsíci
    await c.query('UPDATE shift_types SET active = EXISTS (SELECT 1 FROM caps WHERE caps.shift_type_id = shift_types.id AND caps.month >= $1)', [T.currentMonth()]);
  });
  await setSetting('caps_daily', clean);
  const m = await loadMonth(ym);
  res.json({ ok: true, caps: m.caps, daily: clean, rows: await monthRows({}, m.caps, m.days), hasCaps: Object.keys(m.caps).length > 0, uniform: true });
}));

/* ---------------- Admin: kurýři ---------------- */
const COURIER_COLS = 'id, name, code, active, created_at, phone, email, preferred_vehicle';
/** Telefon: číslice, mezery, +; 9 číslic = české číslo → +420. Vrací { value } nebo { error }. Prázdné = null. */
function cleanPhone(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return { value: null };
  if (!/^\+?[\d\s\-()/]+$/.test(raw)) return { error: 'Telefon může obsahovat jen číslice, mezery a +' };
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  if (/^\d{9}$/.test(d)) d = '+420' + d;
  if (!/^\+\d{9,15}$/.test(d)) return { error: 'Zadejte platné telefonní číslo (např. 777 123 456)' };
  return { value: d };
}
function cleanEmail(v) {
  const e = String(v ?? '').trim().toLowerCase();
  if (!e) return { value: null };
  if (e.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return { error: 'Zadejte platný e-mail (např. jan@email.cz)' };
  return { value: e };
}
admin.get('/couriers', wrap(async (_req, res) => {
  const { rows } = await pool.query(`SELECT ${COURIER_COLS} FROM couriers ORDER BY active DESC, name, id`);
  res.json({ couriers: rows });
}));

const CODE_MSG = 'ID musí mít přesně 5 číslic (např. 04217)';
const DUP_MSG = (code) => `ID ${code} už má jiný kurýr – zvolte jiné`;
const cleanName = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
const cleanCode = (v) => String(v ?? '').replace(/\s+/g, '');

admin.post('/couriers', wrap(async (req, res) => {
  const name = cleanName(req.body?.name);
  if (name.length < 2 || name.length > 80) return bad(res, 'Zadejte jméno (2–80 znaků)');
  const code = cleanCode(req.body?.code);
  if (!code) return bad(res, 'Zadejte 5místné ID kurýra');
  if (!/^\d{5}$/.test(code)) return bad(res, CODE_MSG);
  const phone = cleanPhone(req.body?.phone); if (phone.error) return bad(res, phone.error);
  const email = cleanEmail(req.body?.email); if (email.error) return bad(res, email.error);
  const r = await pool.query(`INSERT INTO couriers (name, code, phone, email) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING RETURNING ${COURIER_COLS}`, [name, code, phone.value, email.value]);
  if (!r.rows[0]) return bad(res, DUP_MSG(code), 409);
  res.status(201).json({ courier: r.rows[0] });
}));

admin.patch('/couriers/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = (await pool.query('SELECT * FROM couriers WHERE id = $1', [id])).rows[0];
  if (!cur) return bad(res, 'Kurýr nenalezen', 404);
  const b = req.body || {};
  const name = b.name !== undefined ? cleanName(b.name) : cur.name;
  if (name.length < 2 || name.length > 80) return bad(res, 'Zadejte jméno (2–80 znaků)');
  const code = b.code !== undefined ? cleanCode(b.code) : cur.code;
  if (!/^\d{5}$/.test(code)) return bad(res, code ? CODE_MSG : 'Zadejte 5místné ID kurýra');
  const active = typeof b.active === 'boolean' ? b.active : cur.active;
  const phone = b.phone !== undefined ? cleanPhone(b.phone) : { value: cur.phone };
  if (phone.error) return bad(res, phone.error);
  const email = b.email !== undefined ? cleanEmail(b.email) : { value: cur.email };
  if (email.error) return bad(res, email.error);
  if (code !== cur.code) {
    const dup = await pool.query('SELECT 1 FROM couriers WHERE code = $1 AND id <> $2', [code, id]);
    if (dup.rows.length) return bad(res, DUP_MSG(code), 409);
  }
  try {
    const row = (await pool.query(`UPDATE couriers SET name = $2, code = $3, active = $4, phone = $5, email = $6 WHERE id = $1 RETURNING ${COURIER_COLS}`, [id, name, code, active, phone.value, email.value])).rows[0];
    res.json({ courier: row });
  } catch (e) {
    if (e.code === '23505') return bad(res, DUP_MSG(code), 409);
    throw e;
  }
}));

admin.delete('/couriers/:id', wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM couriers WHERE id = $1', [Number(req.params.id)]);
  if (!r.rowCount) return bad(res, 'Kurýr nenalezen', 404);
  res.json({ ok: true });
}));

/* ---------------- Admin: reorganizace ---------------- */
admin.post('/reorg/:ym', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const m = await loadMonth(ym);
  const t0 = Date.now();
  const result = reorganize({ types: m.types, caps: m.caps, prefs: m.prefs, desired: m.desired });
  const ms = Date.now() - t0;
  await tx(async (c) => {
    await c.query('DELETE FROM assignments WHERE month = $1', [ym]);
    const a = result.assignments;
    for (let i = 0; i < a.length; i += 500) {
      const chunk = a.slice(i, i + 500);
      const vals = []; const params = [];
      chunk.forEach((x, j) => { vals.push(`($1, $${j * 3 + 2}, $${j * 3 + 3}, $${j * 3 + 4})`); params.push(x.day, x.courierId, x.typeId); });
      await c.query(`INSERT INTO assignments (month, day, courier_id, shift_type_id) VALUES ${vals.join(',')}`, [ym, ...params]);
    }
    await c.query(`INSERT INTO reorg_runs (month, created_at, published, published_at) VALUES ($1, now(), false, NULL)
                   ON CONFLICT (month) DO UPDATE SET created_at = now(), published = false, published_at = NULL`, [ym]);
  });
  res.json({ ...(await monthForAdmin(ym)), computeMs: ms });
}));

admin.put('/assignments/:ym', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const run = (await pool.query('SELECT 1 FROM reorg_runs WHERE month = $1', [ym])).rows[0];
  if (!run) return bad(res, 'Nejdřív spusťte reorganizaci');
  const day = Number(req.body?.day), cid = Number(req.body?.courierId);
  if (!Number.isInteger(day) || day < 1 || day > T.daysInMonth(ym)) return bad(res, 'Neplatný den');
  const courier = (await pool.query('SELECT id, active FROM couriers WHERE id = $1', [cid])).rows[0];
  if (!courier) return bad(res, 'Kurýr nenalezen', 404);
  if (!courier.active && req.body.shiftTypeId != null && req.body.shiftTypeId !== '') return bad(res, 'Kurýr je deaktivovaný');
  const tid = req.body.shiftTypeId;
  if (tid === null || tid === undefined || tid === '') {
    await pool.query('DELETE FROM assignments WHERE month = $1 AND day = $2 AND courier_id = $3', [ym, day, cid]);
  } else {
    const t = (await pool.query('SELECT id FROM shift_types WHERE id = $1', [Number(tid)])).rows[0];
    if (!t) return bad(res, 'Typ směny nenalezen', 404);
    await pool.query(`INSERT INTO assignments (month, day, courier_id, shift_type_id, manual) VALUES ($1, $2, $3, $4, true)
                      ON CONFLICT (month, day, courier_id) DO UPDATE SET shift_type_id = EXCLUDED.shift_type_id, manual = true`, [ym, day, cid, t.id]);
  }
  res.json(await monthForAdmin(ym));
}));

admin.post('/reorg/:ym/publish', wrap(async (req, res) => {
  const ym = monthParam(req, res); if (!ym) return;
  const published = req.body?.published !== false;
  const r = await pool.query('UPDATE reorg_runs SET published = $2, published_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE month = $1', [ym, published]);
  if (!r.rowCount) return bad(res, 'Nejdřív spusťte reorganizaci');
  res.json(await monthForAdmin(ym));
}));

/* ---------------- Admin: nastavení ---------------- */
admin.get('/settings', wrap(async (_req, res) => {
  res.json({ overrides: await getSetting('override_months', []), today: T.pragueToday() });
}));

admin.put('/settings/override', wrap(async (req, res) => {
  const { month, open } = req.body || {};
  if (!T.isValidMonth(month)) return bad(res, 'Neplatný měsíc');
  const cur = new Set(await getSetting('override_months', []));
  if (open) cur.add(month); else cur.delete(month);
  const list = [...cur].sort();
  await setSetting('override_months', list);
  res.json({ overrides: list });
}));

admin.post('/password', wrap(async (req, res) => {
  const { current, next } = req.body || {};
  const a = (await pool.query('SELECT * FROM admins WHERE id = $1', [req.user.id])).rows[0];
  if (!a || !(await bcrypt.compare(String(current || ''), a.password_hash))) return bad(res, 'Současné heslo nesouhlasí', 403);
  if (typeof next !== 'string' || next.length < 8) return bad(res, 'Nové heslo musí mít alespoň 8 znaků');
  const hash = await bcrypt.hash(next, 10);
  await pool.query('UPDATE admins SET password_hash = $2 WHERE id = $1', [a.id, hash]);
  setSession(req, res, { role: 'admin', id: a.id, hv: hashTag(hash) });
  res.json({ ok: true });
}));

admin.use('/vehicles', require('./vehicles'));
router.use('/admin', admin);

router.use((req, res) => bad(res, 'Nenalezeno', 404));

module.exports = router;
