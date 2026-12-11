import { icon } from '../icons.js';
import { api, esc, toast, sheet, confirmDialog, normText } from '../ui.js';

export async function renderCouriers(view) {
  let couriers = (await api('/admin/couriers')).couriers;
  let filter = '';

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
          <span class="list-sub">ID <button class="code-btn mono" data-copy="${c.code}" title="Kopírovat ID">${c.code}${icon('copy', 13)}</button></span>
        </div>
        <div class="list-actions">
          <button class="btn btn-secondary btn-sm" data-toggle="${c.id}">${c.active ? 'Deaktivovat' : 'Aktivovat'}</button>
          <button class="icon-btn sm danger" data-delete="${c.id}" aria-label="Smazat ${esc(c.name)}" title="Smazat">${icon('trash', 17)}</button>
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
        <section class="card section flush">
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
    root.querySelectorAll('[data-toggle]').forEach(b => b.addEventListener('click', async () => {
      const c = couriers.find(x => x.id === Number(b.dataset.toggle));
      try {
        const r = await api(`/admin/couriers/${c.id}`, { method: 'PATCH', body: { active: !c.active } });
        Object.assign(c, r.courier);
        toast(c.active ? 'Kurýr aktivován' : 'Kurýr deaktivován – jeho volby a směny se do přehledů nepočítají', 'success');
        draw();
      } catch (e) { toast(e.message, 'error'); }
    }));
    root.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', async () => {
      const c = couriers.find(x => x.id === Number(b.dataset.delete));
      const ok = await confirmDialog({ title: `Smazat kurýra ${c.name}?`, text: 'Smažou se i jeho preference a přidělené směny. Pro dočasné vyřazení raději použijte Deaktivovat.', ok: 'Smazat', danger: true });
      if (!ok) return;
      try {
        await api(`/admin/couriers/${c.id}`, { method: 'DELETE' });
        couriers = couriers.filter(x => x.id !== c.id);
        toast('Kurýr smazán', 'success'); draw();
      } catch (e) { toast(e.message, 'error'); }
    }));
  }

  function bind() {
    view.querySelector('#add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = new FormData(e.target).get('name');
      try {
        const r = await api('/admin/couriers', { method: 'POST', body: { name } });
        couriers = (await api('/admin/couriers')).couriers;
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
