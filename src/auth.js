'use strict';
const crypto = require('crypto');
const { pool } = require('./db');

const COOKIE = 'lsid';
const MAX_AGE = 30 * 24 * 3600 * 1000;
const SECRET = process.env.SESSION_SECRET || (() => {
  console.warn('SESSION_SECRET není nastaveno – používám náhodný (sezení nepřežijí restart).');
  return crypto.randomBytes(32).toString('hex');
})();

const b64 = (s) => Buffer.from(s).toString('base64url');
const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');

function sign(payload) {
  const body = b64(JSON.stringify({ ...payload, exp: Date.now() + MAX_AGE }));
  return `${body}.${hmac(body)}`;
}

function verify(token) {
  if (typeof token !== 'string') return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = hmac(body);
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!p.exp || p.exp < Date.now()) return null;
    return p;
  } catch { return null; }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setSession(req, res, payload) {
  res.cookie(COOKIE, sign(payload), {
    httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: MAX_AGE, path: '/',
  });
}

function clearSession(res) {
  res.clearCookie(COOKIE, { path: '/' });
}

/** Otisk hashe hesla – po změně hesla se staré sezení zneplatní. */
const hashTag = (hash) => crypto.createHash('sha256').update(hash).digest('base64url').slice(0, 12);

async function loadUser(req, _res, next) {
  req.user = null;
  const p = verify(parseCookies(req.headers.cookie)[COOKIE]);
  if (!p) return next();
  try {
    if (p.role === 'admin') {
      const { rows } = await pool.query('SELECT id, username, password_hash FROM admins WHERE id = $1', [p.id]);
      if (rows[0] && hashTag(rows[0].password_hash) === p.hv) req.user = { role: 'admin', id: rows[0].id, name: rows[0].username };
    } else if (p.role === 'courier') {
      const { rows } = await pool.query('SELECT id, name, code FROM couriers WHERE id = $1 AND active', [p.id]);
      if (rows[0]) req.user = { role: 'courier', id: rows[0].id, name: rows[0].name, code: rows[0].code };
    }
    next();
  } catch (e) { next(e); }
}

const requireAuth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Nepřihlášen' });
const requireAdmin = (req, res, next) => req.user?.role === 'admin' ? next() : res.status(req.user ? 403 : 401).json({ error: 'Pouze pro administrátora' });
const requireCourier = (req, res, next) => req.user?.role === 'courier' ? next() : res.status(req.user ? 403 : 401).json({ error: 'Pouze pro kurýry' });

module.exports = { setSession, clearSession, loadUser, requireAuth, requireAdmin, requireCourier, hashTag };
