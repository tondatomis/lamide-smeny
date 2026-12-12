'use strict';
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Chybí proměnná prostředí DATABASE_URL');
  process.exit(1);
}

function needsSsl(u) {
  try {
    const h = new URL(u).hostname;
    return !['localhost', '127.0.0.1', '::1', ''].includes(h) && !/sslmode=disable/.test(u);
  } catch { return false; }
}

const pool = new Pool({
  connectionString: url,
  ssl: needsSsl(url) ? { rejectUnauthorized: false } : false,
  max: 10,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS couriers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  code CHAR(5) UNIQUE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS shift_types (
  id SERIAL PRIMARY KEY,
  k INT NOT NULL CHECK (k BETWEEN 1 AND 20),
  start_time TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS caps (
  month TEXT NOT NULL,
  day INT NOT NULL,
  shift_type_id INT NOT NULL REFERENCES shift_types(id) ON DELETE CASCADE,
  count INT NOT NULL CHECK (count >= 0),
  PRIMARY KEY (month, day, shift_type_id)
);
CREATE TABLE IF NOT EXISTS preferences (
  courier_id INT NOT NULL REFERENCES couriers(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  day INT NOT NULL,
  shift_type_id INT NOT NULL REFERENCES shift_types(id) ON DELETE CASCADE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (courier_id, month, day)
);
CREATE INDEX IF NOT EXISTS preferences_month_idx ON preferences(month);
CREATE TABLE IF NOT EXISTS desired (
  courier_id INT NOT NULL REFERENCES couriers(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  count INT NOT NULL CHECK (count >= 0),
  PRIMARY KEY (courier_id, month)
);
CREATE TABLE IF NOT EXISTS reorg_runs (
  month TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published BOOLEAN NOT NULL DEFAULT false,
  published_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS assignments (
  month TEXT NOT NULL,
  day INT NOT NULL,
  courier_id INT NOT NULL REFERENCES couriers(id) ON DELETE CASCADE,
  shift_type_id INT NOT NULL REFERENCES shift_types(id) ON DELETE CASCADE,
  manual BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (month, day, courier_id)
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
`;

async function migrate() {
  await pool.query(SCHEMA);
  // kontakty kurýra + preferované vozidlo (SPZ – doplní se později)
  await pool.query(`ALTER TABLE couriers ADD COLUMN IF NOT EXISTS phone TEXT,
                    ADD COLUMN IF NOT EXISTS email TEXT,
                    ADD COLUMN IF NOT EXISTS preferred_vehicle TEXT`);
  // vozový park
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vehicles (
      id SERIAL PRIMARY KEY,
      plate TEXT NOT NULL,
      plate_key TEXT UNIQUE NOT NULL,
      model TEXT,
      km INT,
      condition TEXT NOT NULL DEFAULT 'ok' CHECK (condition IN ('ok', 'service')),
      usage TEXT NOT NULL DEFAULT 'idle' CHECK (usage IN ('assigned', 'idle')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS vehicle_photos (
      id SERIAL PRIMARY KEY,
      vehicle_id INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      mime TEXT NOT NULL,
      data BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS vehicle_photos_vehicle ON vehicle_photos (vehicle_id);
    CREATE TABLE IF NOT EXISTS vehicle_services (
      id SERIAL PRIMARY KEY,
      vehicle_id INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      km INT,
      description TEXT NOT NULL,
      cost INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS vehicle_services_vehicle ON vehicle_services (vehicle_id);
  `);
}

async function seedAdmin() {
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  const password = process.env.ADMIN_PASSWORD;
  const { rows } = await pool.query('SELECT id FROM admins LIMIT 1');
  if (rows.length) return;
  if (!password) {
    console.warn('Admin neexistuje a ADMIN_PASSWORD není nastaveno – admin nebyl vytvořen.');
    return;
  }
  const hash = await bcrypt.hash(password, 10);
  await pool.query('INSERT INTO admins (username, password_hash) VALUES ($1, $2) ON CONFLICT (username) DO NOTHING', [username, hash]);
  console.log(`Vytvořen admin „${username}“.`);
}

async function getSetting(key, fallback) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key = $1', [key]);
  return rows.length ? rows[0].value : fallback;
}

async function setSetting(key, value) {
  await pool.query(
    'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
    [key, JSON.stringify(value)]
  );
}

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await fn(client);
    await client.query('COMMIT');
    return r;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { pool, migrate, seedAdmin, getSetting, setSetting, tx };
