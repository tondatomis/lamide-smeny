'use strict';
/**
 * Vozový park (jen admin): vozidla, fotky (uložené v DB) a servisní historie.
 * Stav „Pojízdné / Servis“ = condition (ok | service), „Přiděleno / Ladem“ = usage (assigned | idle).
 */
const express = require('express');
const { pool } = require('./db');

const router = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const MAX_PHOTOS = 40;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const MIME_OK = new Set(['image/jpeg', 'image/png', 'image/webp']);

/** SPZ: velká písmena a číslice, mezery/pomlčky povolené; 5–10 znaků bez mezer. */
function cleanPlate(v) {
  const plate = String(v ?? '').toUpperCase().replace(/\s+/g, ' ').trim();
  const key = plate.replace(/[\s-]/g, '');
  if (!key) return { error: 'Zadejte SPZ vozidla' };
  if (!/^[A-Z0-9 -]+$/.test(plate) || key.length < 5 || key.length > 10) return { error: 'SPZ může obsahovat jen písmena a číslice (5–10 znaků)' };
  return { plate, key };
}
function cleanKm(v) {
  if (v === null || v === undefined || v === '') return { value: null };
  const n = Number(String(v).replace(/\s+/g, ''));
  if (!Number.isInteger(n) || n < 0 || n > 9999999) return { error: 'Stav km musí být celé číslo 0–9 999 999' };
  return { value: n };
}
const cleanModel = (v) => {
  const m = String(v ?? '').trim().replace(/\s+/g, ' ');
  return m ? m.slice(0, 80) : null;
};

const vehicleOut = (r) => ({
  id: r.id, plate: r.plate, model: r.model, km: r.km, condition: r.condition, usage: r.usage, createdAt: r.created_at,
  photoCount: r.photo_count !== undefined ? Number(r.photo_count) : undefined,
  coverPhotoId: r.cover_photo_id ?? null,
  lastService: r.last_service ?? null,
});
const serviceOut = (r) => ({ id: r.id, date: r.date instanceof Date ? isoDate(r.date) : r.date, km: r.km, description: r.description, cost: r.cost });
const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const LIST_SQL = `
  SELECT v.*,
    (SELECT count(*) FROM vehicle_photos p WHERE p.vehicle_id = v.id) AS photo_count,
    (SELECT p.id FROM vehicle_photos p WHERE p.vehicle_id = v.id ORDER BY p.id LIMIT 1) AS cover_photo_id,
    (SELECT to_char(max(s.date), 'YYYY-MM-DD') FROM vehicle_services s WHERE s.vehicle_id = v.id) AS last_service
  FROM vehicles v`;

async function loadVehicle(id) {
  const v = (await pool.query(`${LIST_SQL} WHERE v.id = $1`, [id])).rows[0];
  if (!v) return null;
  const [photos, services] = await Promise.all([
    pool.query('SELECT id, created_at FROM vehicle_photos WHERE vehicle_id = $1 ORDER BY id', [id]),
    pool.query('SELECT * FROM vehicle_services WHERE vehicle_id = $1 ORDER BY date DESC, id DESC', [id]),
  ]);
  return { ...vehicleOut(v), photos: photos.rows.map(p => ({ id: p.id, createdAt: p.created_at })), services: services.rows.map(serviceOut) };
}

router.get('/', wrap(async (_req, res) => {
  const { rows } = await pool.query(`${LIST_SQL} ORDER BY v.plate_key`);
  res.json({ vehicles: rows.map(vehicleOut) });
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body || {};
  const p = cleanPlate(b.plate); if (p.error) return bad(res, p.error);
  const km = cleanKm(b.km); if (km.error) return bad(res, km.error);
  const r = await pool.query(`INSERT INTO vehicles (plate, plate_key, model, km) VALUES ($1, $2, $3, $4)
                              ON CONFLICT (plate_key) DO NOTHING RETURNING id`, [p.plate, p.key, cleanModel(b.model), km.value]);
  if (!r.rows[0]) return bad(res, `Vozidlo se SPZ ${p.plate} už existuje`, 409);
  res.status(201).json({ vehicle: await loadVehicle(r.rows[0].id) });
}));

router.get('/:id', wrap(async (req, res) => {
  const v = await loadVehicle(Number(req.params.id));
  if (!v) return bad(res, 'Vozidlo nenalezeno', 404);
  res.json({ vehicle: v });
}));

router.patch('/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = (await pool.query('SELECT * FROM vehicles WHERE id = $1', [id])).rows[0];
  if (!cur) return bad(res, 'Vozidlo nenalezeno', 404);
  const b = req.body || {};
  let plate = cur.plate, key = cur.plate_key;
  if (b.plate !== undefined) {
    const p = cleanPlate(b.plate); if (p.error) return bad(res, p.error);
    plate = p.plate; key = p.key;
    if (key !== cur.plate_key && (await pool.query('SELECT 1 FROM vehicles WHERE plate_key = $1 AND id <> $2', [key, id])).rows.length) {
      return bad(res, `Vozidlo se SPZ ${plate} už existuje`, 409);
    }
  }
  const km = b.km !== undefined ? cleanKm(b.km) : { value: cur.km };
  if (km.error) return bad(res, km.error);
  const model = b.model !== undefined ? cleanModel(b.model) : cur.model;
  const condition = b.condition !== undefined ? b.condition : cur.condition;
  if (!['ok', 'service'].includes(condition)) return bad(res, 'Neplatný stav vozidla');
  const usage = b.usage !== undefined ? b.usage : cur.usage;
  if (!['assigned', 'idle'].includes(usage)) return bad(res, 'Neplatné přidělení vozidla');
  await pool.query(`UPDATE vehicles SET plate = $2, plate_key = $3, model = $4, km = $5, condition = $6, usage = $7 WHERE id = $1`,
    [id, plate, key, model, km.value, condition, usage]);
  res.json({ vehicle: await loadVehicle(id) });
}));

router.delete('/:id', wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM vehicles WHERE id = $1', [Number(req.params.id)]);
  if (!r.rowCount) return bad(res, 'Vozidlo nenalezeno', 404);
  res.json({ ok: true });
}));

/* ---------- Fotky ---------- */
/** body: { image: "data:image/jpeg;base64,..." } (klient fotku předem zmenší) */
router.post('/:id/photos', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!(await pool.query('SELECT 1 FROM vehicles WHERE id = $1', [id])).rows.length) return bad(res, 'Vozidlo nenalezeno', 404);
  const m = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.image || ''));
  if (!m || !MIME_OK.has(m[1])) return bad(res, 'Fotka musí být JPG, PNG nebo WebP');
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_PHOTO_BYTES) return bad(res, 'Fotka je příliš velká (max. 4 MB)');
  const n = Number((await pool.query('SELECT count(*) AS n FROM vehicle_photos WHERE vehicle_id = $1', [id])).rows[0].n);
  if (n >= MAX_PHOTOS) return bad(res, `Vozidlo už má maximum ${MAX_PHOTOS} fotek`);
  const r = await pool.query('INSERT INTO vehicle_photos (vehicle_id, mime, data) VALUES ($1, $2, $3) RETURNING id, created_at', [id, m[1], buf]);
  res.status(201).json({ photo: { id: r.rows[0].id, createdAt: r.rows[0].created_at } });
}));

router.get('/:id/photos/:pid', wrap(async (req, res) => {
  const r = (await pool.query('SELECT mime, data FROM vehicle_photos WHERE id = $1 AND vehicle_id = $2', [Number(req.params.pid), Number(req.params.id)])).rows[0];
  if (!r) return bad(res, 'Fotka nenalezena', 404);
  res.set({ 'Content-Type': r.mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  res.send(r.data);
}));

router.delete('/:id/photos/:pid', wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM vehicle_photos WHERE id = $1 AND vehicle_id = $2', [Number(req.params.pid), Number(req.params.id)]);
  if (!r.rowCount) return bad(res, 'Fotka nenalezena', 404);
  res.json({ ok: true });
}));

/* ---------- Servisní historie ---------- */
function cleanService(b) {
  const date = String(b.date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) return { error: 'Zadejte datum servisu' };
  const description = String(b.description || '').trim().replace(/\s+/g, ' ');
  if (description.length < 2) return { error: 'Popište, co se dělalo' };
  if (description.length > 500) return { error: 'Popis může mít nejvýše 500 znaků' };
  const km = cleanKm(b.km); if (km.error) return { error: km.error };
  let cost = null;
  if (b.cost !== undefined && b.cost !== null && b.cost !== '') {
    cost = Number(String(b.cost).replace(/\s+/g, ''));
    if (!Number.isInteger(cost) || cost < 0 || cost > 99999999) return { error: 'Cena musí být celé číslo v Kč' };
  }
  return { date, description, km: km.value, cost };
}

router.post('/:id/services', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!(await pool.query('SELECT 1 FROM vehicles WHERE id = $1', [id])).rows.length) return bad(res, 'Vozidlo nenalezeno', 404);
  const s = cleanService(req.body || {}); if (s.error) return bad(res, s.error);
  const r = await pool.query('INSERT INTO vehicle_services (vehicle_id, date, km, description, cost) VALUES ($1, $2, $3, $4, $5) RETURNING *',
    [id, s.date, s.km, s.description, s.cost]);
  res.status(201).json({ service: serviceOut(r.rows[0]) });
}));

router.delete('/:id/services/:sid', wrap(async (req, res) => {
  const r = await pool.query('DELETE FROM vehicle_services WHERE id = $1 AND vehicle_id = $2', [Number(req.params.sid), Number(req.params.id)]);
  if (!r.rowCount) return bad(res, 'Záznam nenalezen', 404);
  res.json({ ok: true });
}));

module.exports = router;
