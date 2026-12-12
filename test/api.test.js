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
    await pool.query('TRUNCATE vehicle_photos, vehicle_services, vehicles, assignments, reorg_runs, preferences, desired, caps, couriers, shift_types, admins, settings RESTART IDENTITY CASCADE');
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

  let nextCode = 10000;
  async function newCourier(name, code = String(++nextCode)) {
    const r = await call('/admin/couriers', { method: 'POST', body: { name, code }, cookie: adminCookie });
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

  test('kurýr: ID zadává admin – povinné, 5 číslic, unikátní; lze upravit', async () => {
    const add = (body) => call('/admin/couriers', { method: 'POST', body, cookie: adminCookie });
    let r = await add({ name: 'Bez Kódu' });
    assert.equal(r.status, 400); assert.match(r.json.error, /ID/);
    for (const code of ['1234', '123456', '12a45', 'abcde', '']) {
      r = await add({ name: 'Špatný Kód', code });
      assert.equal(r.status, 400, code);
    }
    r = await add({ name: 'První Kurýr', code: '04217' });
    assert.equal(r.status, 201); assert.equal(r.json.courier.code, '04217');
    const first = r.json.courier;
    r = await add({ name: 'Druhý Kurýr', code: '04217' });
    assert.equal(r.status, 409); assert.match(r.json.error, /04217/);
    r = await add({ name: 'Druhý Kurýr', code: '04218' });
    assert.equal(r.status, 201);
    const second = r.json.courier;
    // úprava ID a jména se stejnou validací
    r = await call(`/admin/couriers/${second.id}`, { method: 'PATCH', body: { code: '04217' }, cookie: adminCookie });
    assert.equal(r.status, 409);
    r = await call(`/admin/couriers/${second.id}`, { method: 'PATCH', body: { code: '999' }, cookie: adminCookie });
    assert.equal(r.status, 400);
    r = await call(`/admin/couriers/${second.id}`, { method: 'PATCH', body: { code: '55501', name: 'Druhý Přejmenovaný' }, cookie: adminCookie });
    assert.equal(r.status, 200); assert.equal(r.json.courier.code, '55501'); assert.equal(r.json.courier.name, 'Druhý Přejmenovaný');
    r = await call(`/admin/couriers/${first.id}`, { method: 'PATCH', body: { code: '04217' }, cookie: adminCookie });
    assert.equal(r.status, 200, 'vlastní ID beze změny je v pořádku');
    r = await call('/login', { method: 'POST', body: { type: 'courier', name: 'Druhý Přejmenovaný', code: '55501' }, ip: '10.3.3.3' });
    assert.equal(r.status, 200);
  });

  test('kurýr: telefon a e-mail (volitelné, validované), preferované vozidlo zatím prázdné', async () => {
    const add = (body) => call('/admin/couriers', { method: 'POST', body, cookie: adminCookie });
    let r = await add({ name: 'Kontakt Kurýr', code: '70001', phone: '777 123 456', email: ' Jan@Email.CZ ' });
    assert.equal(r.status, 201);
    assert.equal(r.json.courier.phone, '+420777123456');
    assert.equal(r.json.courier.email, 'jan@email.cz');
    assert.equal(r.json.courier.preferred_vehicle, null);
    const id = r.json.courier.id;
    r = await add({ name: 'Bez Kontaktu', code: '70002' });
    assert.equal(r.status, 201); assert.equal(r.json.courier.phone, null);
    r = await add({ name: 'Špatný Telefon', code: '70003', phone: '12ab' });
    assert.equal(r.status, 400); assert.match(r.json.error, /Telefon/);
    r = await add({ name: 'Špatný Mail', code: '70004', email: 'jan@' });
    assert.equal(r.status, 400); assert.match(r.json.error, /e-mail/);
    r = await call(`/admin/couriers/${id}`, { method: 'PATCH', body: { phone: '+421 905 111 222', email: '' }, cookie: adminCookie });
    assert.equal(r.status, 200); assert.equal(r.json.courier.phone, '+421905111222'); assert.equal(r.json.courier.email, null);
    r = await call(`/admin/couriers/${id}`, { method: 'PATCH', body: { name: 'Kontakt Přejmenovaný' }, cookie: adminCookie });
    assert.equal(r.json.courier.phone, '+421905111222', 'telefon zůstane, když se nemění');
  });

  test('vozidla: SPZ unikátní, statusy, km, fotky a servisní historie', async () => {
    const A = (path, opts = {}) => call('/admin/vehicles' + path, { cookie: adminCookie, ...opts });
    let r = await A('');
    assert.equal(r.status, 200); assert.deepEqual(r.json.vehicles, []);
    r = await A('', { method: 'POST', body: { plate: '' } }); assert.equal(r.status, 400);
    r = await A('', { method: 'POST', body: { plate: '1a2 3456', model: 'Škoda Fabia', km: '120 500' } });
    assert.equal(r.status, 201);
    const v = r.json.vehicle;
    assert.equal(v.plate, '1A2 3456'); assert.equal(v.km, 120500); assert.equal(v.condition, 'ok'); assert.equal(v.usage, 'idle');
    r = await A('', { method: 'POST', body: { plate: '1A23456' } }); assert.equal(r.status, 409);
    r = await A(`/${v.id}`, { method: 'PATCH', body: { condition: 'service', usage: 'assigned', km: 121000 } });
    assert.equal(r.status, 200); assert.equal(r.json.vehicle.condition, 'service'); assert.equal(r.json.vehicle.usage, 'assigned');
    r = await A(`/${v.id}`, { method: 'PATCH', body: { condition: 'broken' } }); assert.equal(r.status, 400);
    // fotka (1×1 PNG)
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    r = await A(`/${v.id}/photos`, { method: 'POST', body: { image: 'data:text/plain;base64,aGVq' } }); assert.equal(r.status, 400);
    r = await A(`/${v.id}/photos`, { method: 'POST', body: { image: 'data:image/png;base64,' + png } });
    assert.equal(r.status, 201);
    const pid = r.json.photo.id;
    const img = await fetch(`${base}/api/admin/vehicles/${v.id}/photos/${pid}`, { headers: { Cookie: adminCookie } });
    assert.equal(img.status, 200); assert.equal(img.headers.get('content-type'), 'image/png');
    // servis
    r = await A(`/${v.id}/services`, { method: 'POST', body: { date: '2026-11-20', km: 119000, description: 'Výměna oleje', cost: '2 450' } });
    assert.equal(r.status, 201); assert.equal(r.json.service.cost, 2450);
    r = await A(`/${v.id}/services`, { method: 'POST', body: { date: 'x', description: 'a' } }); assert.equal(r.status, 400);
    r = await A(`/${v.id}`);
    assert.equal(r.json.vehicle.photos.length, 1); assert.equal(r.json.vehicle.services[0].date, '2026-11-20');
    r = await A('');
    assert.equal(r.json.vehicles[0].photoCount, 1); assert.equal(r.json.vehicles[0].coverPhotoId, pid); assert.equal(r.json.vehicles[0].lastService, '2026-11-20');
    // kurýr nemá přístup
    r = await call('/admin/vehicles'); assert.equal(r.status, 401);
    r = await A(`/${v.id}/photos/${pid}`, { method: 'DELETE' }); assert.equal(r.status, 200);
    r = await A(`/${v.id}`, { method: 'DELETE' }); assert.equal(r.status, 200);
  });

  test('typ směny: K jen 1–5', async () => {
    for (const k of [0, 6, 8]) {
      const r = await call('/admin/shift-types', { method: 'POST', body: { k, startTime: '6:00' }, cookie: adminCookie });
      assert.equal(r.status, 400, String(k));
    }
    const r = await call('/admin/shift-types', { method: 'POST', body: { k: 5, startTime: '6:15' }, cookie: adminCookie });
    assert.equal(r.status, 201);
  });

  test('garance: jedno číslo denně pro celý měsíc, smíšená data = nejčastější hodnota', async () => {
    const ym = '2031-02'; // 28 dní
    const t1 = (await pool.query("INSERT INTO shift_types (k, start_time) VALUES (2, '05:30') RETURNING id")).rows[0].id;
    const t2 = (await pool.query("INSERT INTO shift_types (k, start_time) VALUES (3, '07:30') RETURNING id")).rows[0].id;
    let r = await call(`/admin/caps/${ym}`, { cookie: adminCookie });
    assert.equal(r.status, 200); assert.equal(r.json.hasCaps, false);
    r = await call(`/admin/caps/${ym}/generate`, { method: 'POST', body: { daily: { [t1]: 3, [t2]: 0 } }, cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.equal(Object.keys(r.json.caps).length, 28);
    assert.ok(Object.values(r.json.caps).every(row => row[t1] === 3 && !row[t2]));
    r = await call(`/admin/caps/${ym}`, { cookie: adminCookie });
    assert.deepEqual(r.json.daily, { [t1]: 3 }); assert.equal(r.json.uniform, true); assert.equal(r.json.hasCaps, true);
    // prázdný měsíc dostane návrh z posledního uložení
    r = await call('/admin/caps/2031-04', { cookie: adminCookie });
    assert.equal(r.json.hasCaps, false); assert.equal(r.json.daily[t1], 3);
    // starší data po dnech: nejčastější hodnota
    await pool.query('UPDATE caps SET count = 5 WHERE month = $1 AND shift_type_id = $2 AND day <= 3', [ym, t1]);
    await pool.query('INSERT INTO caps (month, day, shift_type_id, count) VALUES ($1, 1, $2, 2)', [ym, t2]);
    r = await call(`/admin/caps/${ym}`, { cookie: adminCookie });
    assert.equal(r.json.daily[t1], 3); assert.equal(r.json.daily[t2], undefined); assert.equal(r.json.uniform, false);
    // neplatné hodnoty
    r = await call(`/admin/caps/${ym}/generate`, { method: 'POST', body: { daily: { [t1]: -1 } }, cookie: adminCookie });
    assert.equal(r.status, 400);
    r = await call(`/admin/caps/${ym}/generate`, { method: 'POST', body: { template: {} }, cookie: adminCookie });
    assert.equal(r.status, 400);
  });

  test('směna jen pro vybrané dny (Výběr)', async () => {
    const ym = '2031-09'; // 30 dní
    let r = await call(`/admin/caps/${ym}/generate`, { method: 'POST', body: { rows: [
      { k: 2, startTime: '5:30', count: 2, days: null },
      { k: 4, startTime: '6:00', count: 3, days: [6, 7, 13, 99, 7] },
      { k: 3, startTime: '8:00', count: 1, days: [] },
    ] }, cookie: adminCookie });
    assert.equal(r.status, 200);
    r = await call(`/admin/caps/${ym}`, { cookie: adminCookie });
    const byLabel = Object.fromEntries(r.json.rows.map(x => [x.label, x]));
    assert.equal(byLabel['2K 5:30'].days, null);
    assert.deepEqual(byLabel['4K 6:00'].days, [6, 7, 13]);
    assert.equal(byLabel['4K 6:00'].count, 3);
    assert.equal(byLabel['3K 8:00'], undefined); // výběr bez dnů = směna se nevygeneruje
    assert.equal(r.json.uniform, true);
    const t4 = r.json.types.find(t => t.label === '4K 6:00').id;
    assert.equal(r.json.caps[6][t4], 3); assert.equal(r.json.caps[5]?.[t4], undefined);
    // všechny dny vybrané = celý měsíc
    r = await call(`/admin/caps/${ym}/generate`, { method: 'POST', body: { rows: [{ k: 4, startTime: '6:00', count: 1, days: Array.from({ length: 30 }, (_, i) => i + 1) }] }, cookie: adminCookie });
    assert.equal(r.json.rows[0].days, null);
  });

  test('set směn je pro každý měsíc vlastní (rows), prázdný měsíc se předvyplní', async () => {
    const a = '2031-06', b = '2031-07';
    let r = await call(`/admin/caps/${a}/generate`, { method: 'POST', body: { rows: [{ k: 2, startTime: '5:30', count: 2 }, { k: 4, startTime: '9:00', count: 1 }] }, cookie: adminCookie });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.rows.map(x => [x.label, x.count]), [['2K 5:30', 2], ['4K 9:00', 1]]);
    // nový měsíc: návrh = set posledního vygenerovaného měsíce
    r = await call(`/admin/caps/${b}`, { cookie: adminCookie });
    assert.equal(r.json.hasCaps, false);
    assert.deepEqual(r.json.rows.map(x => x.label), ['2K 5:30', '4K 9:00']);
    // červenec dostane jiný set, červen se nezmění
    r = await call(`/admin/caps/${b}/generate`, { method: 'POST', body: { rows: [{ k: 3, startTime: '7:00', count: 3 }] }, cookie: adminCookie });
    assert.equal(r.status, 200);
    r = await call(`/admin/caps/${b}`, { cookie: adminCookie });
    assert.deepEqual(r.json.types.map(t => t.label), ['3K 7:00']);
    r = await call(`/admin/caps/${a}`, { cookie: adminCookie });
    assert.deepEqual(r.json.types.map(t => t.label), ['2K 5:30', '4K 9:00']);
    // duplicitní a neplatné řádky
    r = await call(`/admin/caps/${a}/generate`, { method: 'POST', body: { rows: [{ k: 2, startTime: '5:30', count: 1 }, { k: 2, startTime: '05:30', count: 1 }] }, cookie: adminCookie });
    assert.equal(r.status, 400);
    r = await call(`/admin/caps/${a}/generate`, { method: 'POST', body: { rows: [{ k: 6, startTime: '5:30', count: 1 }] }, cookie: adminCookie });
    assert.equal(r.status, 400);
  });
});
