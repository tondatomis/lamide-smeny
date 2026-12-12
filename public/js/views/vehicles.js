import { icon } from '../icons.js';
import { api, esc, toast, sheet, confirmDialog, normText, plural } from '../ui.js';

/* Vozový park (admin). Každé vozidlo má profil přes celou obrazovku:
 * statusy Pojízdné/Servis + Přiděleno/Ladem, stav km, fotky, servisní historie. */

const COND = { ok: { label: 'Pojízdné', cls: 'tag-green' }, service: { label: 'Servis', cls: 'tag-red' } };
const USAGE = { assigned: { label: 'Přiděleno', cls: 'tag-blue' }, idle: { label: 'Ladem', cls: '' } };
const fmtKm = (n) => (n === null || n === undefined) ? '' : `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} km`;
const fmtCzk = (n) => (n === null || n === undefined) ? '' : `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} Kč`;
const fmtDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d}. ${m}. ${y}`; };
const photoUrl = (vid, pid) => `/api/admin/vehicles/${vid}/photos/${pid}`;
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const plateHtml = (plate, cls = '') => `<span class="plate ${cls}"><span class="plate-cz" aria-hidden="true">CZ</span><span class="plate-txt">${esc(plate)}</span></span>`;

/** Zmenší fotku v prohlížeči (max. 1600 px, JPEG) a vrátí data URL – šetří místo v databázi i data na mobilu. */
async function shrinkPhoto(file, max = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('Soubor není obrázek')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

export async function renderVehicles(view) {
  let vehicles = (await api('/admin/vehicles')).vehicles;
  let filter = '';

  const reload = async () => { vehicles = (await api('/admin/vehicles')).vehicles; };

  function listHtml() {
    if (!vehicles.length) return `<div class="empty-sm">${icon('car', 32)}<p>Zatím žádná vozidla. Přidejte první výše.</p></div>`;
    const q = normText(filter).replace(/\s+/g, '');
    const rows = vehicles.filter(v => !q || normText(v.plate).replace(/\s+/g, '').includes(q) || normText(v.model || '').replace(/\s+/g, '').includes(q));
    if (!rows.length) return `<p class="muted center pad">Nic nenalezeno.</p>`;
    return `<ul class="list">${rows.map(v => `
      <li class="list-row clickable veh-row" data-open="${v.id}" tabindex="0" aria-label="Otevřít profil vozidla ${esc(v.plate)}">
        <span class="veh-thumb">${v.coverPhotoId ? `<img src="${photoUrl(v.id, v.coverPhotoId)}" alt="" loading="lazy">` : icon('car', 22)}</span>
        <div class="list-main">
          <span class="list-title">${plateHtml(v.plate, 'sm')}</span>
          <span class="list-sub">${[v.model ? esc(v.model) : '', v.km !== null ? esc(fmtKm(v.km)) : ''].filter(Boolean).join('<span class="sep" aria-hidden="true">·</span>') || '<span class="muted">bez údajů</span>'}</span>
        </div>
        <div class="veh-tags">
          <span class="tag ${COND[v.condition].cls}">${COND[v.condition].label}</span>
          <span class="tag ${USAGE[v.usage].cls}">${USAGE[v.usage].label}</span>
        </div>
        <span class="veh-go" aria-hidden="true">${icon('chevronRight', 18)}</span>
      </li>`).join('')}</ul>`;
  }

  function draw() {
    const okN = vehicles.filter(v => v.condition === 'ok').length;
    const n = vehicles.length;
    view.innerHTML = `
      <div class="page narrow">
        <div class="page-head">
          <div><h1>Vozidla</h1><p class="muted">${n ? `${n} ${plural(n, 'vozidlo', 'vozidla', 'vozidel')} · ${okN} ${plural(okN, 'pojízdné', 'pojízdná', 'pojízdných')}` : 'Vozový park'}</p></div>
        </div>
        <section class="card section">
          <div class="section-head"><div><h2>Nové vozidlo</h2><p class="muted small">Fotky, servis a stavy doplníte v profilu vozidla.</p></div></div>
          <form class="add-vehicle-grid" id="add-form" novalidate>
            <label class="field f-plate"><span>SPZ</span><input name="plate" class="plate-input" required maxlength="12" placeholder="1AB 2345" autocomplete="off" autocapitalize="characters"></label>
            <label class="field f-model"><span>Model <span class="muted">(nepovinné)</span></span><input name="model" maxlength="80" placeholder="např. Škoda Fabia" autocomplete="off"></label>
            <label class="field f-km"><span>Stav km</span><input name="km" inputmode="numeric" maxlength="11" placeholder="např. 120 500" autocomplete="off"></label>
            <button class="btn btn-primary f-btn" type="submit">${icon('plus', 18)}Přidat vozidlo</button>
          </form>
          <p class="form-error" id="add-err" role="alert"></p>
        </section>
        <section class="card section flush">
          ${vehicles.length ? `<div class="search-wrap"><input type="search" id="search" placeholder="Hledat SPZ nebo model" value="${esc(filter)}" aria-label="Hledat vozidlo"></div>` : ''}
          <div id="list">${listHtml()}</div>
        </section>
      </div>`;
    bind();
  }

  function bindList() {
    view.querySelectorAll('#list [data-open]').forEach(li => {
      const open = () => openProfile(Number(li.dataset.open));
      li.addEventListener('click', open);
      li.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === li) { e.preventDefault(); open(); } });
    });
  }

  function bind() {
    const form = view.querySelector('#add-form'), err = view.querySelector('#add-err');
    form.querySelector('[name=plate]').addEventListener('input', (e) => { const p = e.target.selectionStart; e.target.value = e.target.value.toUpperCase(); e.target.setSelectionRange(p, p); });
    form.querySelectorAll('input').forEach(i => i.addEventListener('input', () => { i.classList.remove('invalid'); err.textContent = ''; }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      if (!fd.plate.trim()) { form.querySelector('[name=plate]').classList.add('invalid'); err.textContent = 'Zadejte SPZ vozidla.'; return; }
      try {
        const r = await api('/admin/vehicles', { method: 'POST', body: fd });
        await reload(); draw();
        toast(`Vozidlo ${r.vehicle.plate} přidáno`, 'success');
      } catch (ex) {
        err.textContent = ex.message;
        form.querySelector(/km/i.test(ex.message) ? '[name=km]' : '[name=plate]').classList.add('invalid');
      }
    });
    view.querySelector('#search')?.addEventListener('input', (e) => { filter = e.target.value; view.querySelector('#list').innerHTML = listHtml(); bindList(); });
    bindList();
  }

  /* ---------- Profil vozidla (celá obrazovka) ---------- */
  let prof = null;
  async function openProfile(id) {
    let v;
    try { v = (await api(`/admin/vehicles/${id}`)).vehicle; } catch (e) { toast(e.message, 'error'); return; }
    const prevFocus = document.activeElement;
    const el = document.createElement('div');
    el.className = 'profile-wrap';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'pf-title');
    document.body.appendChild(el);
    document.body.classList.add('no-scroll');
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.sheet-wrap, .lightbox')) close(); };
    const close = () => {
      if (!el.isConnected) return;
      document.removeEventListener('keydown', onKey);
      el.classList.remove('open');
      setTimeout(() => { el.remove(); if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('no-scroll'); prevFocus?.focus?.(); }, 240);
      prof = null;
    };
    prof = { el, v, close };
    paint();
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => el.classList.add('open'));
    setTimeout(() => el.querySelector('[data-pf-close]')?.focus(), 60);
  }

  async function refresh(full = true) {
    if (!prof) return;
    if (full) prof.v = (await api(`/admin/vehicles/${prof.v.id}`)).vehicle;
    paint();
    await reload();
    view.querySelector('#list') ? (view.querySelector('#list').innerHTML = listHtml(), bindList()) : null;
    const sub = view.querySelector('.page-head .muted');
    if (sub) { const n = vehicles.length, okN = vehicles.filter(x => x.condition === 'ok').length; sub.textContent = `${n} ${plural(n, 'vozidlo', 'vozidla', 'vozidel')} · ${okN} ${plural(okN, 'pojízdné', 'pojízdná', 'pojízdných')}`; }
  }

  function paint() {
    const { el, v } = prof;
    const seg = (name, opts, cur) => `
      <div class="segmented pf-seg" role="group" aria-label="${name}">
        ${Object.entries(opts).map(([k, o]) => `<button type="button" class="${k === cur ? 'active' : ''} seg-${k}" data-set="${name}" data-val="${k}" aria-pressed="${k === cur}">${o.label}</button>`).join('')}
      </div>`;
    el.innerHTML = `
      <header class="pf-head">
        <button class="pf-back" data-pf-close aria-label="Zpět na seznam vozidel">${icon('chevronLeft', 20)}<span>Vozidla</span></button>
        <button class="btn btn-secondary btn-sm" data-edit>${icon('edit', 16)}Upravit</button>
      </header>
      <div class="pf-body">
        <div class="pf-hero">
          <div class="veh-hero-photo">${v.photos.length ? `<img src="${photoUrl(v.id, v.photos[0].id)}" alt="Fotka vozidla ${esc(v.plate)}">` : icon('car', 44)}</div>
          <h2 id="pf-title" class="sr-only">Vozidlo ${esc(v.plate)}</h2>
          ${plateHtml(v.plate, 'lg')}
          ${v.model ? `<p class="pf-model">${esc(v.model)}</p>` : ''}
          <div class="pf-status">
            ${seg('condition', COND, v.condition)}
            ${seg('usage', USAGE, v.usage)}
          </div>
        </div>

        <section class="pf-card">
          <h3>Stav km</h3>
          <div class="pf-row">
            <span class="pf-ic">${icon('chart', 18)}</span>
            <div class="pf-main"><span class="pf-label">Aktuální stav tachometru</span>
              ${v.km !== null ? `<span class="pf-value big">${esc(fmtKm(v.km))}</span>` : '<span class="pf-value none">Nezadáno</span>'}</div>
            <button class="btn btn-secondary btn-sm pf-row-btn" data-km>${icon('edit', 15)}Změnit</button>
          </div>
          <p class="pf-note">${icon('info', 14)}<span>Později se bude doplňovat automaticky, když kurýr vrátí vozidlo.</span></p>
        </section>

        <section class="pf-card">
          <div class="pf-card-head"><h3>Fotky ${v.photos.length ? `<span class="pf-count">${v.photos.length}</span>` : ''}</h3>
            <label class="btn btn-secondary btn-sm pf-upload">${icon('plus', 15)}Přidat fotky<input type="file" accept="image/*" multiple data-upload hidden></label></div>
          ${v.photos.length ? `<div class="photo-grid">${v.photos.map((p, i) => `
            <button type="button" class="photo-tile" data-photo="${i}" aria-label="Zobrazit fotku ${i + 1}"><img src="${photoUrl(v.id, p.id)}" alt="" loading="lazy"></button>`).join('')}</div>`
            : `<div class="pf-empty">${icon('car', 26)}<span>Zatím žádné fotky</span></div>`}
          <div class="upload-progress" hidden></div>
        </section>

        <section class="pf-card">
          <div class="pf-card-head"><h3>Servisní historie</h3>
            <button class="btn btn-secondary btn-sm" data-add-service>${icon('plus', 15)}Přidat záznam</button></div>
          ${v.services.length ? `<ul class="svc-list">${v.services.map(s => `
            <li class="svc-row">
              <div class="svc-date"><b>${esc(fmtDate(s.date))}</b>${s.km !== null ? `<span>${esc(fmtKm(s.km))}</span>` : ''}</div>
              <div class="svc-main"><span>${esc(s.description)}</span>${s.cost !== null ? `<span class="svc-cost">${esc(fmtCzk(s.cost))}</span>` : ''}</div>
              <button class="icon-btn sm danger" data-del-service="${s.id}" aria-label="Smazat záznam" title="Smazat záznam">${icon('trash', 16)}</button>
            </li>`).join('')}</ul>`
            : `<div class="pf-empty">${icon('settings', 26)}<span>Zatím žádné servisní záznamy</span></div>`}
        </section>

        <div class="pf-danger"><button class="btn btn-danger-soft" data-delete>${icon('trash', 16)}Smazat vozidlo</button></div>
      </div>`;
    bindProfile();
  }

  function bindProfile() {
    const { el, v, close } = prof;
    el.querySelector('[data-pf-close]').addEventListener('click', close);
    el.querySelectorAll('[data-set]').forEach(b => b.addEventListener('click', async () => {
      const field = b.dataset.set, val = b.dataset.val;
      if (v[field] === val) return;
      try {
        prof.v = { ...v, ...(await api(`/admin/vehicles/${v.id}`, { method: 'PATCH', body: { [field]: val } })).vehicle };
        toast(`Stav: ${(field === 'condition' ? COND : USAGE)[val].label}`, 'success', 1400);
        await refresh(false);
      } catch (e) { toast(e.message, 'error'); }
    }));
    el.querySelector('[data-edit]').addEventListener('click', () => editVehicle());
    el.querySelector('[data-km]').addEventListener('click', () => editKm());
    el.querySelector('[data-add-service]').addEventListener('click', () => addService());
    el.querySelectorAll('[data-del-service]').forEach(b => b.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: 'Smazat servisní záznam?', text: 'Záznam zmizí ze servisní historie vozidla.', ok: 'Smazat', danger: true }))) return;
      try { await api(`/admin/vehicles/${v.id}/services/${b.dataset.delService}`, { method: 'DELETE' }); toast('Záznam smazán', 'success'); await refresh(); } catch (e) { toast(e.message, 'error'); }
    }));
    el.querySelectorAll('[data-photo]').forEach(b => b.addEventListener('click', () => lightbox(Number(b.dataset.photo))));
    el.querySelector('[data-upload]').addEventListener('change', (e) => upload([...e.target.files]));
    el.querySelector('[data-delete]').addEventListener('click', async () => {
      if (!(await confirmDialog({ title: `Smazat vozidlo ${v.plate}?`, text: 'Smažou se i všechny jeho fotky a servisní historie. Tuto akci nelze vrátit.', ok: 'Smazat vozidlo', danger: true }))) return;
      try { await api(`/admin/vehicles/${v.id}`, { method: 'DELETE' }); toast('Vozidlo smazáno', 'success'); close(); await reload(); draw(); } catch (e) { toast(e.message, 'error'); }
    });
  }

  async function upload(files) {
    if (!files.length || !prof) return;
    const box = prof.el.querySelector('.upload-progress');
    let done = 0, failed = 0;
    box.hidden = false;
    for (const f of files) {
      box.innerHTML = `<div class="spinner sm"></div><span>Nahrávám ${done + failed + 1} z ${files.length}…</span>`;
      try {
        const image = await shrinkPhoto(f);
        await api(`/admin/vehicles/${prof.v.id}/photos`, { method: 'POST', body: { image } });
        done++;
      } catch (e) { failed++; toast(e.message, 'error'); }
    }
    if (done) toast(`${done} ${plural(done, 'fotka nahrána', 'fotky nahrány', 'fotek nahráno')}`, 'success');
    await refresh();
  }

  function lightbox(start) {
    const v = prof.v;
    let i = start;
    const lb = document.createElement('div');
    lb.className = 'lightbox';
    lb.setAttribute('role', 'dialog'); lb.setAttribute('aria-modal', 'true'); lb.setAttribute('aria-label', 'Fotka vozidla');
    const paintLb = () => {
      const p = v.photos[i];
      lb.innerHTML = `
        <div class="lb-top">
          <span class="lb-count">${i + 1} / ${v.photos.length}</span>
          <div class="lb-actions">
            <button class="icon-btn lb-btn" data-lb-del aria-label="Smazat fotku" title="Smazat fotku">${icon('trash', 20)}</button>
            <button class="icon-btn lb-btn" data-lb-close aria-label="Zavřít" title="Zavřít">${icon('close', 22)}</button>
          </div>
        </div>
        <img class="lb-img" src="${photoUrl(v.id, p.id)}" alt="Fotka ${i + 1} vozidla ${esc(v.plate)}">
        ${v.photos.length > 1 ? `<button class="lb-nav prev" data-lb="-1" aria-label="Předchozí fotka">${icon('chevronLeft', 26)}</button>
        <button class="lb-nav next" data-lb="1" aria-label="Další fotka">${icon('chevronRight', 26)}</button>` : ''}`;
      lb.querySelector('[data-lb-close]').addEventListener('click', closeLb);
      lb.querySelectorAll('[data-lb]').forEach(b => b.addEventListener('click', () => step(Number(b.dataset.lb))));
      lb.querySelector('[data-lb-del]').addEventListener('click', async () => {
        if (!(await confirmDialog({ title: 'Smazat fotku?', text: 'Fotka se z profilu vozidla trvale odstraní.', ok: 'Smazat', danger: true }))) return;
        try {
          await api(`/admin/vehicles/${v.id}/photos/${p.id}`, { method: 'DELETE' });
          v.photos.splice(i, 1);
          toast('Fotka smazána', 'success');
          if (!v.photos.length) { closeLb(); } else { i = Math.min(i, v.photos.length - 1); paintLb(); }
          await refresh();
        } catch (e) { toast(e.message, 'error'); }
      });
    };
    const step = (d) => { i = (i + d + v.photos.length) % v.photos.length; paintLb(); };
    const onKey = (e) => {
      if (document.querySelector('.sheet-wrap')) return;
      if (e.key === 'Escape') closeLb(); else if (e.key === 'ArrowLeft') step(-1); else if (e.key === 'ArrowRight') step(1);
    };
    function closeLb() { document.removeEventListener('keydown', onKey); lb.remove(); }
    let sx = null;
    lb.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener('touchend', (e) => { if (sx === null || v.photos.length < 2) return; const dx = e.changedTouches[0].clientX - sx; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); sx = null; });
    lb.addEventListener('click', (e) => { if (e.target === lb) closeLb(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(lb);
    paintLb();
  }

  function formSheet({ title, fields, submit, onSubmit }) {
    const s = sheet({
      title,
      body: `<form class="stack" id="pf-form" novalidate>${fields}<p class="form-error" id="pf-err" role="alert"></p></form>`,
      footer: `<button class="btn btn-secondary" data-close>Zrušit</button><button class="btn btn-primary" type="submit" form="pf-form">${icon('check', 18)}${submit}</button>`,
    });
    const form = s.wrap.querySelector('#pf-form'), err = s.wrap.querySelector('#pf-err');
    setTimeout(() => form.querySelector('input:not([disabled]), textarea')?.focus(), 60);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await onSubmit(Object.fromEntries(new FormData(form))); s.close(); } catch (ex) { err.textContent = ex.message; }
    });
    return s;
  }

  function editVehicle() {
    const v = prof.v;
    formSheet({
      title: 'Upravit vozidlo', submit: 'Uložit',
      fields: `<label class="field"><span>SPZ</span><input name="plate" class="plate-input" value="${esc(v.plate)}" maxlength="12" autocomplete="off" autocapitalize="characters"></label>
               <label class="field"><span>Model <span class="muted">(nepovinné)</span></span><input name="model" value="${esc(v.model || '')}" maxlength="80" placeholder="např. Škoda Fabia" autocomplete="off"></label>`,
      onSubmit: async (fd) => {
        await api(`/admin/vehicles/${v.id}`, { method: 'PATCH', body: { plate: fd.plate, model: fd.model } });
        toast('Vozidlo upraveno', 'success'); await refresh();
      },
    });
  }

  function editKm() {
    const v = prof.v;
    formSheet({
      title: 'Stav km', submit: 'Uložit',
      fields: `<label class="field"><span>Aktuální stav tachometru (km)</span><input name="km" inputmode="numeric" maxlength="11" value="${v.km ?? ''}" placeholder="např. 120 500" autocomplete="off"></label>`,
      onSubmit: async (fd) => {
        await api(`/admin/vehicles/${v.id}`, { method: 'PATCH', body: { km: fd.km } });
        toast('Stav km uložen', 'success'); await refresh();
      },
    });
  }

  function addService() {
    const v = prof.v;
    formSheet({
      title: 'Nový servisní záznam', submit: 'Přidat',
      fields: `<div class="form-row2">
                 <label class="field"><span>Datum</span><input name="date" type="date" value="${todayIso()}" max="${todayIso()}"></label>
                 <label class="field"><span>Stav km <span class="muted">(nepovinné)</span></span><input name="km" inputmode="numeric" maxlength="11" value="${v.km ?? ''}" autocomplete="off"></label>
               </div>
               <label class="field"><span>Co se dělalo</span><textarea name="description" rows="3" maxlength="500" placeholder="např. Výměna oleje a filtrů"></textarea></label>
               <label class="field"><span>Cena v Kč <span class="muted">(nepovinné)</span></span><input name="cost" inputmode="numeric" maxlength="11" placeholder="např. 2 450" autocomplete="off"></label>`,
      onSubmit: async (fd) => {
        await api(`/admin/vehicles/${v.id}/services`, { method: 'POST', body: fd });
        toast('Servisní záznam přidán', 'success'); await refresh();
      },
    });
  }

  draw();
}
