import { icon, logoMark } from './icons.js';
import { api, esc, toast, addMonths } from './ui.js';
import { renderCalendar } from './views/calendar.js';
import { renderShifts } from './views/shifts.js';
import { renderCouriers } from './views/couriers.js';
import { renderSettings } from './views/settings.js';
import { renderLogin } from './views/login.js';
import { renderMenu } from './views/menu.js';
import { renderVehicles } from './views/vehicles.js';

export const state = {
  user: null,
  today: null,
  month: null,
};

const app = document.getElementById('app');

const ADMIN_NAV = [
  { path: '/kalendar', label: 'Kalendář', icon: 'calendar' },
  { path: '/smeny', label: 'Generování směn', short: 'Směny', icon: 'grid' },
  { path: '/kuryri', label: 'Kurýři', icon: 'users' },
  { path: '/vozidla', label: 'Vozidla', icon: 'car' },
  { path: '/nastaveni', label: 'Nastavení', icon: 'settings' },
];

/* ---------------- Téma ---------------- */
function currentTheme() { return document.documentElement.getAttribute('data-theme') || 'light'; }
function setTheme(t) {
  const root = document.documentElement;
  root.classList.add('theme-anim');
  root.setAttribute('data-theme', t);
  try { localStorage.setItem('theme', t); } catch { /* */ }
  document.querySelectorAll('[data-theme-toggle]').forEach(updateThemeBtn);
  setTimeout(() => root.classList.remove('theme-anim'), 400);
}
function updateThemeBtn(btn) {
  const dark = currentTheme() === 'dark';
  btn.innerHTML = icon(dark ? 'sun' : 'moon', 20);
  btn.setAttribute('aria-label', dark ? 'Přepnout na světlý režim' : 'Přepnout na tmavý režim');
  btn.title = dark ? 'Světlý režim' : 'Tmavý režim';
}
export function themeButton() {
  return `<button class="icon-btn" data-theme-toggle></button>`;
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-theme-toggle]')) setTheme(currentTheme() === 'dark' ? 'light' : 'dark');
});

/* ---------------- Router ---------------- */
function route() {
  const h = location.hash.replace(/^#/, '') || '/';
  return h.split('?')[0];
}

export function navigate(path) {
  if (route() === path) render(); else location.hash = `#${path}`;
}

/** active = cesta aktivní položky; '/' = rozcestník (Menu) bez navigace sekce */
function shell(active) {
  const u = state.user;
  const isAdmin = u.role === 'admin';
  const inMenu = active === '/';
  const nav = isAdmin && !inMenu ? ADMIN_NAV.map(n => `<a href="#${n.path}" class="nav-link ${active === n.path ? 'active' : ''}" ${active === n.path ? 'aria-current="page"' : ''}>${n.label}</a>`).join('') : '';
  const tabs = isAdmin && !inMenu ? `<nav class="tabbar" aria-label="Hlavní navigace">${ADMIN_NAV.map(n => `<a href="#${n.path}" class="tab ${active === n.path ? 'active' : ''}" ${active === n.path ? 'aria-current="page"' : ''}>${icon(n.icon, 22)}<span>${n.short || n.label}</span></a>`).join('')}</nav>` : '';
  app.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        ${inMenu
          ? `<a href="#/" class="brand" aria-label="LAMIDE – menu">${logoMark(28)}<span><b>LAMIDE</b></span></a>`
          : `<a href="#/" class="menu-btn" aria-label="Zpět do menu" title="Zpět do menu">${icon('menu', 18)}<span>Menu</span></a>
             <a href="#/kalendar" class="brand section-brand" aria-label="Plánování směn – kalendář">${logoMark(28)}<span><b>LAMIDE</b> Směny</span></a>`}
        <nav class="nav" aria-label="Hlavní navigace">${nav}</nav>
        <div class="topbar-right">
          <span class="who">${icon(isAdmin ? 'lock' : 'user', 16)}<span>${esc(u.name)}</span></span>
          ${themeButton()}
          <button class="logout-btn" id="logout" aria-label="Odhlásit se" title="Odhlásit se">${icon('logout', 20)}<span>Odhlásit</span></button>
        </div>
      </div>
    </header>
    <main id="view" class="view ${tabs ? 'has-tabbar' : ''}" tabindex="-1"></main>
    ${tabs}`;
  document.querySelectorAll('[data-theme-toggle]').forEach(updateThemeBtn);
  document.getElementById('logout').addEventListener('click', async () => {
    await api('/logout', { method: 'POST' }).catch(() => {});
    state.user = null;
    location.hash = '#/';
    render();
  });
  return document.getElementById('view');
}

let renderSeq = 0;
export async function render() {
  const seq = ++renderSeq;
  if (!state.user) {
    app.innerHTML = '';
    renderLogin(app, async (user) => { state.user = user; await boot(); });
    document.querySelectorAll('[data-theme-toggle]').forEach(updateThemeBtn);
    return;
  }
  let r = route();
  const isAdmin = state.user.role === 'admin';
  // povolené cesty: '/' = Menu, sekce Plánování směn (kurýr jen kalendář); cokoli jiného → Menu
  if (!(r === '/' || r === '/kalendar' || (isAdmin && ADMIN_NAV.some(n => n.path === r)))) r = '/';
  const view = shell(r);
  view.innerHTML = '<div class="page-loading"><div class="spinner"></div></div>';
  try {
    if (r === '/') renderMenu(view, state);
    else if (r === '/smeny' && state.user.role === 'admin') await renderShifts(view, state);
    else if (r === '/kuryri' && state.user.role === 'admin') await renderCouriers(view, state);
    else if (r === '/vozidla' && state.user.role === 'admin') await renderVehicles(view, state);
    else if (r === '/nastaveni' && state.user.role === 'admin') await renderSettings(view, state);
    else await renderCalendar(view, state);
  } catch (e) {
    if (seq !== renderSeq) return;
    if (e.status === 401) return;
    view.innerHTML = `<div class="empty card"><h2>Něco se pokazilo</h2><p class="muted">${esc(e.message)}</p><button class="btn btn-primary" id="retry">Zkusit znovu</button></div>`;
    view.querySelector('#retry').addEventListener('click', render);
  }
}

async function boot() {
  try {
    const me = await api('/me');
    state.user = me.user;
    state.today = me.today;
    if (!state.month) {
      const saved = sessionStorage.getItem('month');
      state.month = saved && /^\d{4}-\d{2}$/.test(saved) ? saved : addMonths(me.currentMonth, 1);
    }
  } catch (e) {
    state.user = null;
    if (e.status !== 401) toast(e.message, 'error');
  }
  render();
}

export function setMonth(ym) {
  state.month = ym;
  sessionStorage.setItem('month', ym);
}

window.addEventListener('hashchange', render);
window.addEventListener('unauthorized', () => {
  if (state.user) { state.user = null; toast('Přihlášení vypršelo', 'error'); render(); }
});

boot();
