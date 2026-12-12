'use strict';
const path = require('path');
const express = require('express');
const { pool, migrate, seedAdmin } = require('./db');
const { copyFromOld } = require('./copydb');
const { loadUser } = require('./auth');
const api = require('./api');

process.env.TZ = process.env.TZ || 'Europe/Prague';

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  next();
});

app.get('/healthz', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true });
  } catch (e) {
    res.status(503).json({ ok: false, error: 'db' });
  }
});

app.use('/api', express.json({ limit: '8mb' }), loadUser, (req, res, next) => {
  // jednoduchá ochrana proti CSRF: zápisové požadavky musí být JSON.
  // DELETE bez těla je v pořádku – cross-site formulář DELETE poslat neumí a fetch vyžaduje preflight.
  const noBody = !req.headers['transfer-encoding'] && (req.headers['content-length'] === undefined || req.headers['content-length'] === '0');
  if (req.method === 'DELETE' && noBody) return next();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.is('application/json') && req.path !== '/logout') {
    return res.status(415).json({ error: 'Očekáván JSON' });
  }
  next();
}, api);

app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', etag: true, lastModified: true, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, _req, res, _next) => {
  console.error(err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Neplatný JSON' });
  res.status(500).json({ error: 'Chyba serveru' });
});

async function start(port = Number(process.env.PORT) || 3000) {
  await migrate();
  await copyFromOld(pool);
  await seedAdmin();
  return new Promise((resolve) => {
    const server = app.listen(port, () => { console.log(`LAMIDE Směny běží na http://localhost:${server.address().port}`); resolve(server); });
  });
}

module.exports = { app, start };

if (require.main === module) {
  start().catch((e) => {
    console.error('Start selhal:', e);
    process.exit(1);
  });
}
