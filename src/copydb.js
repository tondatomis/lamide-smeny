'use strict';
// Jednorázový přenos dat ze staré databáze (MIGRATE_FROM_URL) do nové (DATABASE_URL).
// Spustí se jen tehdy, když je nová databáze prázdná (žádný admin, kurýr ani typ směny).
const { Pool } = require('pg');

const TABLES = ['admins', 'couriers', 'shift_types', 'caps', 'preferences', 'desired', 'reorg_runs', 'assignments', 'settings'];

function sslFor(u) {
  try {
    const h = new URL(u).hostname;
    return ['localhost', '127.0.0.1', '::1', ''].includes(h) || /sslmode=disable/.test(u) ? false : { rejectUnauthorized: false };
  } catch { return false; }
}

async function copyFromOld(pool) {
  const from = process.env.MIGRATE_FROM_URL;
  if (!from || from === process.env.DATABASE_URL) return;
  const { rows: [c] } = await pool.query(
    'SELECT (SELECT count(*) FROM admins) + (SELECT count(*) FROM couriers) + (SELECT count(*) FROM shift_types) AS n');
  if (Number(c.n) > 0) { console.log('Migrace: nová databáze už obsahuje data, přeskakuji.'); return; }
  const old = new Pool({ connectionString: from, ssl: sslFor(from), max: 2 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const t of TABLES) {
      const exists = await old.query('SELECT to_regclass($1) AS r', [t]);
      if (!exists.rows[0].r) continue;
      const { rows } = await old.query(`SELECT row_to_json(x)::text AS j FROM ${t} x`);
      for (const r of rows) {
        await client.query(`INSERT INTO ${t} SELECT * FROM json_populate_record(NULL::${t}, $1::json)`, [r.j]);
      }
      console.log(`Migrace: ${t} – ${rows.length} řádků`);
    }
    // srovnat sekvence SERIAL sloupců
    const { rows: seqs } = await client.query(`
      SELECT table_name, column_name, pg_get_serial_sequence(table_name, column_name) AS seq
      FROM information_schema.columns
      WHERE table_schema = 'public' AND column_default LIKE 'nextval(%'`);
    for (const s of seqs) {
      if (!s.seq) continue;
      await client.query(`SELECT setval($1, COALESCE((SELECT MAX(${s.column_name}) FROM ${s.table_name}), 0) + 1, false)`, [s.seq]);
    }
    await client.query('COMMIT');
    console.log('Migrace ze staré databáze dokončena.');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Migrace selhala:', e);
    throw e;
  } finally {
    client.release();
    await old.end();
  }
}

module.exports = { copyFromOld };
