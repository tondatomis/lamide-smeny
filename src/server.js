'use strict';
const path = require('path');
const express = require('express');
const { pool, migrate, seedAdmin } = require('./db');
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
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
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

app.use('/api', express.json({ limit: '1mb' }), loadUser, (req, res, next) => {
  // jednoduchá ochrana proti CSRF: zápisové požadavky musí být JSON
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.is('application/json') && req.path !== '/logout') {
    return res.status(415).json({ error: 'Očekáván JSON' });
  }
  next();
}, api);

app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html', maxAge: '1h' }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

app.use((err, _req, res, _next) => {
  console.error(err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Neplatný JSON' });
  res.status(500).json({ error: 'Chyba serveru' });
});

const PORT = Number(process.env.PORT) || 3000;

(async () => {
  await migrate();
  await seedAdmin();
  app.listen(PORT, () => console.log(`LAMIDE Směny běží na http://localhost:${PORT}`));
})().catch((e) => {
  console.error('Start selhal:', e);
  process.exit(1);
});
