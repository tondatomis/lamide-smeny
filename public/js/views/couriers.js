import { icon } from '../icons.js';
import { api, esc, toast, sheet, confirmDialog, normText, plural, monthTitle, addMonths } from '../ui.js';

// řazení podle příjmení (poslední slovo jména), pak celého jména – česká abeceda (Č za C, Ch za H…)
const surname = (n) => n.trim().split(/\s+/).slice(-1)[0];
const bySurname = (a, b) => surname(a.name).localeCompare(surname(b.name), 'cs') || a.name.localeCompare(b.name, 'cs');

/**
 * Měsíc, ke kterému se vztahuje přehled navolených směn: nejbližší měsíc otevřený k volbě
 * (automatické okno 1.–7. = příští měsíc, nebo ručně otevřený ≥ tento měsíc), jinak příští měsíc.
 * Nezávisí na naposledy prohlíženém měsíci v kalendáři.
 */
function focusMonth(settings) {
  const cur = settings.today.slice(0, 7);
  const next = addMonths(cur, 1);
  const autoOpen = Number(settings.today.slice(8, 10)) <= 7;
  const open = settings.overrides.filter(m => m >= cur);
  if (autoOpen) open.push(next);
  open.sort();
  return { ym: open[0] || next, open: open.length > 0 };
}

export async function renderCouriers(view) {
  const [list, settings] = await Promise.all([api('/admin/couriers'), api('/admin/settings')]);
  const focus = focusMonth(settings);
  const ym = focus.ym;
  const monthData = await api(`/month/${ym}`).catch(() => null);
  let couriers = list.couriers.sort(bySurname);
  let filter = '';
  const prefN = new Map(), asgN = new Map();
  for (const p of monthData?.prefs || []) prefN.set(p.courierId, (prefN.get(p.courierId) || 0) + 1);
  const published = !!monthData?.run?.published;
  if (published) for (const a of monthData.assignments || []) asgN.set(a.courierId, (asgN.get(a.courierId) || 0) + 1);
  const monthName = monthTitle(ym);
  const monthState = published ? 'rozpis zveřejněn' : monthData?.status?.state === 'open' ? 'volba otevřena' : monthData?.status?.state === 'notyet' ? 'volba zatím neotevřena' : 'volba uzavřena';
  const monthInfo = (c) => {
    const n = prefN.get(c.id) || 0;
    const txt = `${n} ${plural(n, 'navolená', 'navolené', 'navolených')}${published ? ` · ${asgN.get(c.id) || 0} přiděleno` : ''}`;
    return `<span class="month-info ${n || asgN.get(c.id) ? '' : 'none'}" title="${esc(monthName)}">${txt}</span>`;
  };

  const initials = (n) => n.split(' ').filter(Boolean).slice(0, 2).map(x => x[0]).join('').toUpperCase();

  function listHtml() {
    const q = normText(filter);
    const rows = couriers.filter(c => !q || normText(c.name).includes(q) || c.code.includes(q));
    if (!couriers.length) return `<div class="empty-sm">${icon('users', 32)}<p>Zatím žádní kurýři. Přidejte prvního výše.</p></div>`;
    if (!rows.length) return `<p class="muted center pad">Nic nenalezeno.</p>`;
    return `<ul class="list">${rows.map(c => `
      <li class="list-row ${c.active ? '' : 'inactive'}">
        <span class="avatar" aria-hidden="true">${esc(initials(c.name))}</span>
        <div class="list-main">
          <span class="list-title">${esc(c.name)}${c.active ? '' : ' <span class="tag">neaktivní</span>'}</span>
          <span class="list-sub">ID <button class="code-btn mono" data-copy="${c.code}" title="Kopírovat ID">${c.code}${icon('copy', 13)}</button>
            ${monthData && c.active ? `<span class="sep" aria-hidden="true">·</span>${monthInfo(c)}` : ''}</span>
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
          <form class="inline-form" id="add-form">
            <label class="field grow"><span>Jméno nového kurýra</span><input name="name" required minlength="2" maxlength="80" placeholder="Jméno a příjmení" autocomplete="off"></label>
            <button class="btn btn-primary" type="submit">${icon('plus', 18)}Přidat kurýra</button>
          </form>
          <p class="muted small">Systém vygeneruje unikátní 5místné ID, kterým se kurýr spolu se jménem přihlásí.</p>
        </section>
        <section class="card section flush with-menu">
          ${monthData ? `<div class="list-month">${icon('calendar', 16)}<span>Směny pro <b>${esc(monthName.toLowerCase())}</b> · ${esc(monthState)}</span></div>` : ''}
          <div class="search-wrap"><input type="search" id="search" placeholder="Hledat jméno nebo ID" value="${esc(filter)}" aria-label="Hledat kurýra"></div>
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

  function bind() {
    view.querySelector('#add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = new FormData(e.target).get('name');
      try {
        const r = await api('/admin/couriers', { method: 'POST', body: { name } });
        couriers = (await api('/admin/couriers')).couriers.sort(bySurname);
        draw();
        const s = sheet({
          title: 'Kurýr přidán',
          body: `<div class="new-code">
              <span class="avatar lg" aria-hidden="true">${esc(initials(r.courier.name))}</span>
              <p class="lbl-strong">${esc(r.courier.name)}</p>
              <p class="muted small">Přihlašovací ID</p>
              <div class="big-code mono" aria-label="ID ${r.courier.code.split('').join(' ')}">${r.courier.code}</div>
              <p class="muted small">Předejte kurýrovi jméno a toto ID.</p>
            </div>`,
          footer: `<button class="btn btn-secondary" id="copy-new">${icon('copy', 18)}Kopírovat</button><button class="btn btn-primary" data-close autofocus>Hotovo</button>`,
        });
        s.wrap.querySelector('#copy-new').addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(r.courier.code); toast('ID zkopírováno', 'success', 1400); } catch { /* */ }
        });
      } catch (ex) { toast(ex.message, 'error'); }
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
