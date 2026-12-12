import { icon } from '../icons.js';
import { esc, toast } from '../ui.js';

/**
 * Rozcestník po přihlášení. Nové sekce stačí přidat do MENU_ITEMS
 * (mřížka počítá s dalšími dlaždicemi).
 */
export const MENU_ITEMS = [
  { id: 'prevzeti', title: 'Přebírám vozidlo', text: 'Převzetí auta na začátku směny', icon: 'key', tone: 'blue', soon: true },
  { id: 'vraceni', title: 'Vracím vozidlo', text: 'Vrácení auta po skončení směny', icon: 'car', tone: 'green', soon: true },
  { id: 'smeny', title: 'Plánování směn', text: 'Kalendář, volba směn a jejich rozpis', icon: 'calendar', tone: 'purple', href: '#/kalendar' },
];

function greeting(name, isAdmin) {
  const h = new Date().getHours();
  const hello = h < 5 ? 'Dobrý večer' : h < 10 ? 'Dobré ráno' : h < 18 ? 'Dobrý den' : 'Dobrý večer';
  if (isAdmin) return hello;
  const first = String(name || '').trim().split(/\s+/)[0];
  return first ? `${hello}, ${first}` : hello;
}

export function renderMenu(view, state) {
  const isAdmin = state.user.role === 'admin';
  view.innerHTML = `
    <div class="page menu-page">
      <div class="menu-head">
        <h1>${esc(greeting(state.user.name, isAdmin))}</h1>
        <p class="muted">Co budete dělat?</p>
      </div>
      <div class="menu-grid">
        ${MENU_ITEMS.map(it => {
          const inner = `
            <span class="menu-ic tone-${it.tone}">${icon(it.icon, 26)}</span>
            <span class="menu-txt"><span class="menu-title">${esc(it.title)}</span><span class="menu-sub">${esc(it.text)}</span></span>
            ${it.soon ? '<span class="tag menu-soon">Připravujeme</span>' : `<span class="menu-go">${icon('chevronRight', 20)}</span>`}`;
          return it.href
            ? `<a class="menu-tile card" href="${it.href}" data-menu="${it.id}">${inner}</a>`
            : `<button type="button" class="menu-tile card is-soon" data-menu="${it.id}">${inner}</button>`;
        }).join('')}
      </div>
    </div>`;
  view.querySelectorAll('.menu-tile.is-soon').forEach(b => b.addEventListener('click', () => toast('Tato sekce se připravuje', 'info')));
}
