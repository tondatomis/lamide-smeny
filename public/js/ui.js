import { icon } from './icons.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Normalizace pro vyhledávání: bez diakritiky, malá písmena, jednoduché mezery (stejně jako přihlášení). */
export const normText = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
export const MONTHS = ['Leden', 'Únor', 'Březen', 'Duben', 'Květen', 'Červen', 'Červenec', 'Srpen', 'Září', 'Říjen', 'Listopad', 'Prosinec'];
export const MONTHS_GEN = ['ledna', 'února', 'března', 'dubna', 'května', 'června', 'července', 'srpna', 'září', 'října', 'listopadu', 'prosince'];
export const WD_SHORT = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];
export const WD_LONG = ['Pondělí', 'Úterý', 'Středa', 'Čtvrtek', 'Pátek', 'Sobota', 'Neděle'];

export const monthTitle = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };
export const addMonths = (ym, n) => { const [y, m] = ym.split('-').map(Number); const i = y * 12 + m - 1 + n; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; };
export const fmtDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d}. ${MONTHS_GEN[m - 1]} ${y}`; };
export const fmtDateShort = (iso) => { const [, m, d] = iso.split('-').map(Number); return `${d}. ${m}.`; };
export const dayTitle = (ym, day, firstWeekday) => { const [y, m] = ym.split('-').map(Number); return `${WD_LONG[(firstWeekday + day - 1) % 7]} ${day}. ${MONTHS_GEN[m - 1]} ${y}`; };

export function plural(n, one, few, many) {
  const a = Math.abs(n);
  if (a === 1) return one;
  if (a >= 2 && a <= 4) return few;
  return many;
}

export const kClass = (k) => `k${Math.max(2, Math.min(5, k))}`;
export const chip = (t, extra = '') => t ? `<span class="chip ${kClass(t.k)} ${extra}">${esc(t.label)}</span>` : '';

/* ---------------- API ---------------- */
export async function api(path, { method = 'GET', body } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (method !== 'GET') { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body ?? {}); }
  let res;
  try { res = await fetch(`/api${path}`, opts); } catch { throw new Error('Nelze se spojit se serverem'); }
  let data = null;
  try { data = await res.json(); } catch { /* prázdné */ }
  if (!res.ok) {
    const err = new Error(data?.error || `Chyba ${res.status}`);
    err.status = res.status;
    if (res.status === 401 && path !== '/login') window.dispatchEvent(new CustomEvent('unauthorized'));
    throw err;
  }
  return data;
}

/* ---------------- Toast ---------------- */
export function toast(msg, type = 'info', ms = 2600) {
  const host = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  const ic = type === 'error' ? 'info' : type === 'success' ? 'check' : 'info';
  el.innerHTML = `${icon(ic, 18)}<span>${esc(msg)}</span>`;
  host.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, ms);
}

/* ---------------- Modal / bottom sheet ---------------- */
let openSheets = 0;
export function sheet({ title, subtitle = '', body = '', footer = '', wide = false, onClose } = {}) {
  const prevFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'sheet-wrap';
  wrap.innerHTML = `
    <div class="sheet-backdrop" data-close></div>
    <div class="sheet ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <header class="sheet-head">
        <div>
          <h2 id="sheet-title">${title}</h2>
          ${subtitle ? `<p class="sheet-sub">${subtitle}</p>` : ''}
        </div>
        <button class="icon-btn" data-close aria-label="Zavřít">${icon('close', 20)}</button>
      </header>
      <div class="sheet-body">${body}</div>
      ${footer ? `<footer class="sheet-foot">${footer}</footer>` : ''}
    </div>`;
  document.body.appendChild(wrap);
  openSheets++;
  document.body.classList.add('no-scroll');
  requestAnimationFrame(() => wrap.classList.add('open'));
  const close = () => {
    if (!wrap.isConnected || wrap.classList.contains('closing')) return;
    wrap.classList.add('closing');
    wrap.classList.remove('open');
    document.removeEventListener('keydown', onKey);
    setTimeout(() => {
      wrap.remove();
      if (--openSheets <= 0) { openSheets = 0; document.body.classList.remove('no-scroll'); }
      prevFocus?.focus?.();
      onClose?.();
    }, 260);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Tab') trapFocus(e, wrap.querySelector('.sheet'));
  };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  // swipe-down zavření na mobilu
  const sh = wrap.querySelector('.sheet');
  let startY = null, dy = 0;
  sh.addEventListener('touchstart', (e) => {
    if (sh.querySelector('.sheet-body').scrollTop > 0 && !e.target.closest('.sheet-head,.sheet-grabber')) return;
    startY = e.touches[0].clientY; dy = 0;
  }, { passive: true });
  sh.addEventListener('touchmove', (e) => {
    if (startY === null) return;
    dy = Math.max(0, e.touches[0].clientY - startY);
    if (dy > 0) sh.style.transform = `translateY(${dy}px)`;
  }, { passive: true });
  sh.addEventListener('touchend', () => {
    if (startY === null) return;
    sh.style.transform = '';
    if (dy > 110) close();
    startY = null;
  });
  setTimeout(() => (wrap.querySelector('[autofocus]') || wrap.querySelector('.sheet-head .icon-btn'))?.focus(), 50);
  return { el: wrap.querySelector('.sheet'), body: wrap.querySelector('.sheet-body'), close, wrap };
}

function trapFocus(e, root) {
  const f = [...root.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

export function confirmDialog({ title, text = '', ok = 'Potvrdit', danger = false }) {
  return new Promise((resolve) => {
    let result = false;
    const s = sheet({
      title: esc(title),
      body: `<p class="muted">${text}</p>`,
      footer: `<button class="btn btn-secondary" data-close>Zrušit</button>
               <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok autofocus>${esc(ok)}</button>`,
      onClose: () => resolve(result),
    });
    s.wrap.querySelector('[data-ok]').addEventListener('click', () => { result = true; s.close(); });
  });
}

/* ---------------- Loader overlay ---------------- */
export function loaderOverlay(title, text) {
  const el = document.createElement('div');
  el.className = 'loader-overlay';
  el.setAttribute('role', 'alertdialog');
  el.setAttribute('aria-busy', 'true');
  el.setAttribute('aria-label', title);
  el.innerHTML = `
    <div class="loader-card">
      <div class="loader-ring" aria-hidden="true">
        <svg viewBox="0 0 50 50"><circle class="track" cx="25" cy="25" r="20"/><circle class="arc" cx="25" cy="25" r="20"/></svg>
        <span class="loader-icon">${icon('sparkles', 22)}</span>
      </div>
      <div class="loader-title">${esc(title)}</div>
      <div class="loader-text">${esc(text)}</div>
      <div class="loader-steps" aria-hidden="true"><span></span><span></span><span></span></div>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add('no-scroll');
  const blocker = (e) => { e.preventDefault(); e.stopPropagation(); };
  document.addEventListener('keydown', blocker, true);
  document.activeElement?.blur?.();
  requestAnimationFrame(() => el.classList.add('show'));
  return {
    close() {
      document.removeEventListener('keydown', blocker, true);
      el.classList.remove('show');
      setTimeout(() => { el.remove(); if (!document.querySelector('.sheet-wrap')) document.body.classList.remove('no-scroll'); }, 300);
    },
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
