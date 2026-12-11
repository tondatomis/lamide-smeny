'use strict';
/**
 * Integrační testy API proti skutečnému PostgreSQL.
 * Spouští se jen s TEST_DATABASE_URL (databáze se během testu promaže!), např.:
 *   TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/smeny_test npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = process.env.TEST_DATABASE_URL;
const skip = DB ? false : 'nastavte TEST_DATABASE_URL pro integrační testy API';

let base, server, pool;
const ADMIN_PW = 'test-heslo-123';

async function call(path, { method = 'GET', body, cookie, ip = '10.0.0.1', raw } = {}) {
  const headers = { 'X-Forwarded-For': ip };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + '/api' + path, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const json = await r.json().catch(() => null);
  return { status: r.status, json, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}

test.describe('API', { skip }, () => {
  let adminCookie;

  test.before(async () => {
    process.env.DATABASE_URL = DB;
    process.env.ADMIN_PASSWORD = ADMIN_PW;
    process.env.ADMIN_USERNAME = 'admin';
    process.env.SESSION_SECRET ||= 'test-secret';
    ({ pool } = require('../src/db'));
    const { migrate } = require('../src/db');
    await migrate();
    await pool.query('TRUNCATE assignments, reorg_runs, preferences, desired, caps, couriers, shift_types, admins, settings RESTART IDENTITY CASCADE');
    ({ server } = { server: await require('../src/server').start(0) });
    base = `http://127.0.0.1:${server.address().port}`;
    const r = await call('/login', { method: 'POST', body: { type: 'admin', username: 'admin', password: ADMIN_PW }, ip: '10.9.9.9' });
    assert.equal(r.status, 200);
    adminCookie = r.cookie;
  });

  test.after(async () => {
    await new Promise((r) => server.close(r));
    await pool.end();
  });

  async function newCourier(name) {
    const r = await call('/admin/couriers', { method: 'POST', body: { name }, cookie: adminCookie });
    assert.equal(r.status, 201);
    return r.json.courier;
  }

  test('throttle je per IP + účet, úspěch ho vynuluje', async () => {
    const jan = await newCourier('Jan Novák');
    const eva = await newCourier('Eva Malá');
    const ip = '10.0.0.2';
    const wrong = jan.code === '11111' ? '22222' : '11111';
    for (let i = 0; i < 10; i++) {
      const r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'Jan Novák', code: wrong }, ip });
      assert.equal(r.status, 401);
    }
    // Jan je z této IP zablokovaný (i se správným ID) …
    let r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'jan novak', code: jan.code }, ip });
    assert.equal(r.status, 429);
    // … ale Eva ze stejné IP se přihlásí
    r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'Eva Malá', code: eva.code }, ip });
    assert.equal(r.status, 200);
    // a Jan z jiné IP také
    r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'Jan Novák', code: jan.code }, ip: '10.0.0.3' });
    assert.equal(r.status, 200);

    // úspěšné přihlášení vynuluje počítadlo účtu
    const ip2 = '10.0.0.4';
    for (let i = 0; i < 9; i++) await call('/login', { method: 'POST', body: { type: 'courier', name: 'Eva Malá', code: wrong }, ip: ip2 });
    assert.equal((await call('/login', { method: 'POST', body: { type: 'courier', name: 'Eva Malá', code: eva.code }, ip: ip2 })).status, 200);
    for (let i = 0; i < 9; i++) {
      assert.equal((await call('/login', { method: 'POST', body: { type: 'courier', name: 'Eva Malá', code: wrong }, ip: ip2 })).status, 401);
    }
    assert.equal((await call('/login', { method: 'POST', body: { type: 'courier', name: 'Eva Malá', code: eva.code }, ip: ip2 })).status, 200);
  });

  test('globální limit na IP (100 / 15 min) jako pojistka', async () => {
    const ip = '10.0.0.5';
    for (let i = 0; i < 100; i++) {
      const r = await call('/login', { method: 'POST', body: { type: 'courier', name: `Někdo ${i}`, code: '00000' }, ip });
      assert.equal(r.status, 401);
    }
    const r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'Úplně jiný', code: '00000' }, ip });
    assert.equal(r.status, 429);
  });

  test('DELETE bez těla projde (žádné 415), POST bez JSON stále 415', async () => {
    const c = await newCourier('Smazatelný Kurýr');
    const r = await fetch(`${base}/api/admin/couriers/${c.id}`, { method: 'DELETE', headers: { Cookie: adminCookie } });
    assert.equal(r.status, 200);
    const p = await fetch(`${base}/api/admin/couriers`, { method: 'POST', headers: { Cookie: adminCookie, 'Content-Type': 'text/plain' }, body: 'name=x' });
    assert.equal(p.status, 415);
  });

  test('deaktivovaný kurýr se nepočítá do přidělení, statistik ani pokrytí', async () => {
    const ym = '2031-03';
    const t = (await pool.query("INSERT INTO shift_types (k, start_time) VALUES (4, '05:00') RETURNING id")).rows[0].id;
    const a = await newCourier('Aktivní Kurýr');
    const b = await newCourier('Odchází Kurýr');
    await pool.query('INSERT INTO caps (month, day, shift_type_id, count) VALUES ($1, 1, $2, 2), ($1, 2, $2, 2)', [ym, t]);
    for (const c of [a, b]) {
      await pool.query('INSERT INTO preferences (courier_id, month, day, shift_type_id) VALUES ($1, $2, 1, $3), ($1, $2, 2, $3)', [c.id, ym, t]);
    }
    let r = await call(`/admin/reorg/${ym}`, { method: 'POST', body: {}, cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.stats.covered, 4);

    r = await call(`/admin/couriers/${b.id}`, { method: 'PATCH', body: { active: false }, cookie: adminCookie });
    assert.equal(r.json.courier.active, false);
    r = await call(`/month/${ym}`, { cookie: adminCookie });
    assert.ok(r.json.assignments.every(x => x.courierId !== b.id), 'přidělení neaktivního kurýra se nevrací');
    assert.ok(r.json.prefs.every(x => x.courierId !== b.id));
    assert.equal(r.json.stats.covered, 2);
    assert.equal(r.json.stats.assigned, 2);
    assert.ok(r.json.stats.perCourier.every(p => p.courierId !== b.id));
    // ruční přidání neaktivního kurýra je odmítnuto
    r = await call(`/admin/assignments/${ym}`, { method: 'PUT', body: { day: 1, courierId: b.id, shiftTypeId: t }, cookie: adminCookie });
    assert.equal(r.status, 400);

    // po opětovné aktivaci se data vrátí (nic se nemaže)
    await call(`/admin/couriers/${b.id}`, { method: 'PATCH', body: { active: true }, cookie: adminCookie });
    r = await call(`/month/${ym}`, { cookie: adminCookie });
    assert.equal(r.json.stats.covered, 4);
  });

  test('po zveřejnění rozpisu je volba kurýra zamčená i v otevřeném okně', async () => {
    const ym = '2031-05';
    const t = (await pool.query("INSERT INTO shift_types (k, start_time) VALUES (3, '08:00') RETURNING id")).rows[0].id;
    const c = await newCourier('Zamčený Kurýr');
    await pool.query('INSERT INTO caps (month, day, shift_type_id, count) VALUES ($1, 1, $2, 1), ($1, 2, $2, 1)', [ym, t]);
    await call('/admin/settings/override', { method: 'PUT', body: { month: ym, open: true }, cookie: adminCookie });
    const login = await call('/login', { method: 'POST', body: { type: 'courier', name: c.name, code: c.code }, ip: '10.7.7.7' });
    const ck = login.cookie;
    let r = await call('/my/pref', { method: 'PUT', body: { month: ym, day: 1, shiftTypeId: t }, cookie: ck });
    assert.equal(r.status, 200);
    await call(`/admin/reorg/${ym}`, { method: 'POST', body: {}, cookie: adminCookie });
    await call(`/admin/reorg/${ym}/publish`, { method: 'POST', body: { published: true }, cookie: adminCookie });
    r = await call('/my/pref', { method: 'PUT', body: { month: ym, day: 2, shiftTypeId: t }, cookie: ck });
    assert.equal(r.status, 403);
    r = await call('/my/desired', { method: 'PUT', body: { month: ym, count: 1 }, cookie: ck });
    assert.equal(r.status, 403);
    // po skrytí rozpisu lze znovu volit
    await call(`/admin/reorg/${ym}/publish`, { method: 'POST', body: { published: false }, cookie: adminCookie });
    r = await call('/my/pref', { method: 'PUT', body: { month: ym, day: 2, shiftTypeId: t }, cookie: ck });
    assert.equal(r.status, 200);
  });
});
