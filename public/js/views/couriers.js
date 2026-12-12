import { icon } from '../icons.js';
import { api, esc, toast, sheet, confirmDialog, normText } from '../ui.js';

// řazení podle příjmení (poslední slovo jména), pak celého jména – česká abeceda (Č za C, Ch za H…)
const surname = (n) => n.trim().split(/\s+/).slice(-1)[0];
const bySurname = (a, b) => surname(a.name).localeCompare(surname(b.name), 'cs') || a.name.localeCompare(b.name, 'cs');

/** Telefon pro zobrazení: +420 777 123 456 */
export function fmtPhone(p) {
  if (!p) return '';
  const m = /^\+420(\d{3})(\d{3})(\d{3})$/.exec(p);
  if (m) return `+420 ${m[1]} ${m[2]} ${m[3]}`;
  return p.replace(/^(\+\d{1,3})(\d+)$/, (_, cc, rest) => `${cc} ${rest.replace(/(\d{3})(?=\d)/g, '$1 ')}`);
}
const PHONE_RE = /^\+?[\d\s\-()/]+$/;
function checkPhone(v) {
  const raw = String(v || '').trim();
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('00')) d = '+' + d.slice(2);
  if (/^\d{9}$/.test(d)) d = '+420' + d;
  return PHONE_RE.test(raw) && /^\+\d{9,15}$/.test(d) ? null : 'Zadejte platné telefonní číslo (např. 777 123 456).';
}
function checkEmail(v) {
  const e = String(v || '').trim();
  if (!e) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) ? null : 'Zadejte platný e-mail (např. jan@email.cz).';
}

/** Kontrola údajů (stejná pravidla jako server). Vrací { field, msg } nebo null. */
function validateCourier({ name, code, phone, email }, couriers, selfId = null) {
  const n = String(name || '').trim().replace(/\s+/g, ' ');
  const c = String(code || '').replace(/\s+/g, '');
  if (n.length < 2) return { field: 'name', msg: 'Zadejte jméno kurýra (alespoň 2 znaky).' };
  if (!c) return { field: 'code', msg: 'Zadejte 5místné ID kurýra.' };
  if (!/^\d{5}$/.test(c)) return { field: 'code', msg: 'ID musí mít přesně 5 číslic (např. 04217).' };
  const dup = couriers.find(x => x.code === c && x.id !== selfId);
  if (dup) return { field: 'code', msg: `ID ${c} už má kurýr ${dup.name} – zvolte jiné.` };
  const pe = checkPhone(phone); if (pe) return { field: 'phone', msg: pe };
  const ee = checkEmail(email); if (ee) return { field: 'email', msg: ee };
  return null;
}
const errField = (m) => /telefon/i.test(m) ? 'phone' : /e-mail/i.test(m) ? 'email' : /ID/.test(m) ? 'code' : 'name';
const showErr = (form, errEl, e) => {
  form.querySelectorAll('input').forEach(i => i.classList.toggle('invalid', !!e && i.name === e.field));
  errEl.textContent = e ? e.msg : '';
  if (e) form.querySelector(`[name=${e.field}]`)?.focus();
};

export async function renderCouriers(view) {
  const list = await api('/admin/couriers');
  let couriers = list.couriers.sort(bySurname);
  let filter = '';

  const initials = (n) => n.split(' ').filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();

  function listHtml() {
    const q = normText(filter);
    const qd = q.replace(/\s+/g, '');
    const rows = couriers.filter(c => !q || normText(c.name).includes(q) || c.code.includes(q)
      || (qd && (c.phone || '').includes(qd)) || normText(c.email || '').includes(q));
    if (!couriers.length) return `<div class="empty-sm">${icon('users', 32)}<p>Zatím žádní kurýři. Přidejte prvního výše.</p></div>`;
    if (!rows.length) return `<p class="muted center pad">Nic nenalezeno.</p>`;
    return `<ul class="list">${rows.map(c => `
      <li class="list-row clickable ${c.active ? '' : 'inactive'}" data-open="${c.id}" tabindex="0" aria-label="Otevřít profil – ${esc(c.name)}">
        <span class="avatar" aria-hidden="true">${esc(initials(c.name))}</span>
        <div class="list-main">
          <span class="list-title">${esc(c.name)}${c.active ? '' : ' <span class="tag">neaktivní</span>'}</span>
          <span class="list-sub">ID <button class="code-btn mono" data-copy="${c.code}" title="Kopírovat ID">${c.code}${icon('copy', 13)}</button></span>
          <span class="list-contacts">
            ${c.phone ? `<a class="contact" href="tel:${esc(c.phone)}">${icon('phone', 14)}<span>${esc(fmtPhone(c.phone))}</span></a>` : `<span class="contact none">${icon('phone', 14)}<span>bez telefonu</span></span>`}
            ${c.email ? `<a class="contact" href="mailto:${esc(c.email)}">${icon('mail', 14)}<span>${esc(c.email)}</span></a>` : `<span class="contact none">${icon('mail', 14)}<span>bez e-mailu</span></span>`}
          </span>
        </div>
        <div class="list-actions">
          <button class="icon-btn sm" data-menu="${c.id}" aria-haspopup="menu" aria-expanded="false" aria-label="Akce pro ${esc(c.name)}" title="Další akce">${icon('more', 20)}</button>
        </div>
      </li>`).join('')}</ul>`;
  }

  function draw() {
    const activeN = couriers.filter(c => c.active).length;
    view.innerHTML = `
      <div class="page narrow">
        <div class="page-head">
          <div><h1>Kurýři</h1><p class="muted">${activeN} aktivních · ${couriers.length} celkem</p></div>
        </div>
        <section class="card section">
          <div class="section-head"><div><h2>Nový kurýr</h2><p class="muted small">Kurýr se přihlásí svým jménem a 5místným ID.</p></div></div>
          <form class="add-courier-grid" id="add-form" novalidate>
            <label class="field f-name"><span>Jméno a příjmení</span><input name="name" required minlength="2" maxlength="80" placeholder="např. Jan Novák" autocomplete="off"></label>
            <label class="field f-code"><span>ID (5 číslic)</span><input name="code" class="mono" required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" placeholder="12345" autocomplete="off"></label>
            <label class="field f-phone"><span>Telefon</span><input name="phone" type="tel" inputmode="tel" maxlength="20" placeholder="777 123 456" autocomplete="off"></label>
            <label class="field f-email"><span>E-mail</span><input name="email" type="email" inputmode="email" maxlength="120" placeholder="jan@email.cz" autocomplete="off"></label>
            <button class="btn btn-primary f-btn" type="submit">${icon('plus', 18)}Přidat kurýra</button>
          </form>
          <p class="form-error" id="add-err" role="alert"></p>
        </section>
        <section class="card section flush with-menu">
          <div class="search-wrap"><input type="search" id="search" placeholder="Hledat jméno, ID, telefon nebo e-mail" value="${esc(filter)}" aria-label="Hledat kurýra"></div>
          <div id="list">${listHtml()}</div>
        </section>
      </div>`;
    bind();
  }

  function bindList() {
    const root = view.querySelector('#list');
    root.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(b.dataset.copy); toast('ID zkopírováno', 'success', 1400); } catch { toast(b.dataset.copy); }
    }));
    root.querySelectorAll('[data-menu]').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      openMenu(b, couriers.find(x => x.id === Number(b.dataset.menu)));
    }));
    root.querySelectorAll('[data-open]').forEach(li => {
      const open = () => openProfile(couriers.find(x => x.id === Number(li.dataset.open)));
      li.addEventListener('click', (e) => { if (!e.target.closest('a, button, .menu')) open(); });
      li.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === li) { e.preventDefault(); open(); } });
    });
  }

  /* ---------- Profil kurýra (celá obrazovka) ---------- */
  let profile = null; // { el, c, close }
  function profileHtml(c) {
    const row = (ic, label, value, href) => `
      <div class="pf-row">
        <span class="pf-ic">${icon(ic, 18)}</span>
        <div class="pf-main"><span class="pf-label">${label}</span>
          ${value ? (href ? `<a class="pf-value" href="${href}">${esc(value)}</a>` : `<span class="pf-value">${esc(value)}</span>`) : '<span class="pf-value none">Nezadáno</span>'}</div>
      </div>`;
    return `
      <header class="pf-head">
        <button class="pf-back" data-pf-close aria-label="Zpět na seznam kurýrů">${icon('chevronLeft', 20)}<span>Kurýři</span></button>
        <button class="btn btn-secondary btn-sm" data-pf-edit>${icon('edit', 16)}Upravit</button>
      </header>
      <div class="pf-body">
        <div class="pf-hero">
          <div class="pf-photo" aria-hidden="true">${esc(initials(c.name))}</div>
          <h2 id="pf-title">${esc(c.name)}</h2>
          <div class="pf-badges">
            <span class="tag ${c.active ? 'tag-green' : ''}">${c.active ? 'Aktivní' : 'Neaktivní'}</span>
            <button class="code-btn mono" data-copy="${c.code}" title="Kopírovat ID">ID ${c.code}${icon('copy', 13)}</button>
          </div>
        </div>
        <section class="pf-card">
          <h3>Kontakt</h3>
          ${row('phone', 'Telefon', fmtPhone(c.phone), c.phone ? `tel:${c.phone}` : '')}
          ${row('mail', 'E-mail', c.email, c.email ? `mailto:${c.email}` : '')}
        </section>
        <section class="pf-card">
          <h3>Vozidlo</h3>
          ${row('car', 'Preferované vozidlo', c.preferred_vehicle, '')}
        </section>
      </div>`;
  }
  function openProfile(c) {
    if (!c) return;
    closeMenu?.();
    const prevFocus = document.activeElement;
    const el = document.createElement('div');
    el.className = 'profile-wrap';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'pf-title');
    document.body.appendChild(el);
    document.body.classList.add('no-scroll');
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.sheet-wrap')) close(); };
    const close = () => {
      if (!el.isConnected) return;
      document.removeEventListener('keydown', onKey);
      el.classList.remove('open');
      setTimeout(() => { el.remove(); if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('no-scroll'); prevFocus?.focus?.(); }, 240);
      profile = null;
    };
    profile = { el, c, close, paint: () => {
      el.innerHTML = profileHtml(profile.c);
      el.querySelector('[data-pf-close]').addEventListener('click', close);
      el.querySelector('[data-pf-edit]').addEventListener('click', () => openEdit(profile.c));
      el.querySelector('[data-copy]').addEventListener('click', async (e) => {
        try { await navigator.clipboard.writeText(e.currentTarget.dataset.copy); toast('ID zkopírováno', 'success', 1400); } catch { toast(e.currentTarget.dataset.copy); }
      });
    } };
    profile.paint();
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => el.classList.add('open'));
    setTimeout(() => el.querySelector('[data-pf-close]').focus(), 60);
  }

  let closeMenu = null;
  function openMenu(btn, c) {
    const wasOpen = btn.getAttribute('aria-expanded') === 'true';
    closeMenu?.();
    if (wasOpen) return;
    const m = document.createElement('div');
    m.className = 'menu';
    m.setAttribute('role', 'menu');
    m.innerHTML = `
      <button role="menuitem" data-act="edit">${icon('edit', 18)}Upravit údaje</button>
      <button role="menuitem" data-act="toggle">${icon(c.active ? 'archive' : 'restore', 18)}${c.active ? 'Deaktivovat' : 'Aktivovat'}</button>
      <button role="menuitem" data-act="delete" class="danger">${icon('trash', 18)}Smazat</button>`;
    btn.closest('.list-actions').appendChild(m);
    btn.setAttribute('aria-expanded', 'true');
    m.querySelector('button').focus();
    const onDoc = (e) => { if (!m.contains(e.target)) closeMenu(); };
    const onKey = (e) => { if (e.key === 'Escape') { closeMenu(); btn.focus(); } };
    closeMenu = () => { m.remove(); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey); closeMenu = null; };
    setTimeout(() => document.addEventListener('click', onDoc, true));
    document.addEventListener('keydown', onKey);
    m.querySelector('[data-act=edit]').addEventListener('click', () => { closeMenu(); openEdit(c); });
    m.querySelector('[data-act=toggle]').addEventListener('click', async () => {
      closeMenu();
      try {
        const r = await api(`/admin/couriers/${c.id}`, { method: 'PATCH', body: { active: !c.active } });
        Object.assign(c, r.courier);
        toast(c.active ? 'Kurýr aktivován' : 'Kurýr deaktivován – jeho volby a směny se do přehledů nepočítají', 'success');
        draw();
      } catch (e) { toast(e.message, 'error'); }
    });
    m.querySelector('[data-act=delete]').addEventListener('click', async () => {
      closeMenu();
      const ok = await confirmDialog({ title: `Smazat kurýra ${c.name}?`, text: 'Smažou se i jeho preference a přidělené směny. Pro dočasné vyřazení raději použijte Deaktivovat.', ok: 'Smazat', danger: true });
      if (!ok) return;
      try {
        await api(`/admin/couriers/${c.id}`, { method: 'DELETE' });
        couriers = couriers.filter(x => x.id !== c.id);
        toast('Kurýr smazán', 'success'); draw();
      } catch (e) { toast(e.message, 'error'); }
    });
  }

  function openEdit(c) {
    const s = sheet({
      title: 'Upravit kurýra',
      body: `<form class="stack" id="edit-form" novalidate>
          <label class="field"><span>Jméno a příjmení</span><input name="name" value="${esc(c.name)}" required minlength="2" maxlength="80" autocomplete="off"></label>
          <label class="field"><span>ID (5 číslic)</span><input name="code" class="mono" value="${esc(c.code)}" required inputmode="numeric" pattern="[0-9]{5}" maxlength="5" autocomplete="off"></label>
          <p class="muted small">Po změně ID se kurýr přihlásí novým ID.</p>
          <label class="field"><span>Telefon</span><input name="phone" type="tel" inputmode="tel" maxlength="20" value="${esc(fmtPhone(c.phone))}" placeholder="777 123 456" autocomplete="off"></label>
          <label class="field"><span>E-mail</span><input name="email" type="email" inputmode="email" maxlength="120" value="${esc(c.email || '')}" placeholder="jan@email.cz" autocomplete="off"></label>
          <label class="field"><span>Preferované vozidlo</span><input name="preferred_vehicle" value="${esc(c.preferred_vehicle || '')}" disabled placeholder="SPZ – doplníme později"></label>
          <p class="form-error" id="edit-err" role="alert"></p>
        </form>`,
      footer: `<button class="btn btn-secondary" data-close>Zrušit</button><button class="btn btn-primary" type="submit" form="edit-form">${icon('check', 18)}Uložit</button>`,
    });
    const form = s.wrap.querySelector('#edit-form'), err = s.wrap.querySelector('#edit-err');
    setTimeout(() => form.querySelector('[name=name]').focus(), 60);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      const v = validateCourier(fd, couriers, c.id);
      showErr(form, err, v);
      if (v) return;
      try {
        const r = await api(`/admin/couriers/${c.id}`, { method: 'PATCH', body: { name: fd.name, code: fd.code, phone: fd.phone, email: fd.email } });
        Object.assign(c, r.courier);
        couriers.sort(bySurname);
        s.close();
        toast('Kurýr upraven', 'success');
        draw();
        if (profile && profile.c.id === c.id) profile.paint();
      } catch (ex) { showErr(form, err, { field: errField(ex.message), msg: ex.message }); }
    });
  }

  function bind() {
    const form = view.querySelector('#add-form'), err = view.querySelector('#add-err');
    form.querySelector('[name=code]').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5); });
    form.querySelectorAll('input').forEach(i => i.addEventListener('input', () => { if (i.classList.contains('invalid')) { i.classList.remove('invalid'); err.textContent = ''; } }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      const v = validateCourier(fd, couriers);
      showErr(form, err, v);
      if (v) return;
      try {
        const r = await api('/admin/couriers', { method: 'POST', body: { name: fd.name, code: fd.code, phone: fd.phone, email: fd.email } });
        couriers = (await api('/admin/couriers')).couriers.sort(bySurname);
        draw();
        toast(`Kurýr ${r.courier.name} přidán (ID ${r.courier.code})`, 'success');
        view.querySelector('#add-form [name=name]').focus();
      } catch (ex) { showErr(form, err, { field: errField(ex.message), msg: ex.message }); }
    });
    view.querySelector('#search').addEventListener('input', (e) => {
      filter = e.target.value;
      view.querySelector('#list').innerHTML = listHtml();
      bindList();
    });
    bindList();
  }

  draw();
}
