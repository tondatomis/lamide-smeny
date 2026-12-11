import { icon } from '../icons.js';
import { api, esc, toast, confirmDialog, monthTitle, addMonths, WD_SHORT, kClass } from '../ui.js';
import { setMonth } from '../app.js';

export async function renderShifts(view, state) {
  let typesAll = (await api('/admin/shift-types')).types;
  let capsData = await api(`/admin/caps/${state.month}`);
  let template = capsData.template || {};
  let dirty = new Map(); // `${day}:${tid}` -> count

  const active = () => typesAll.filter(t => t.active).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
  // typy v tabulce dní: aktivní + ty, které mají v měsíci garance
  const dayTypes = () => {
    const ids = new Set(active().map(t => t.id));
    for (const row of Object.values(capsData.caps)) for (const t of Object.keys(row)) ids.add(Number(t));
    return typesAll.filter(t => ids.has(t.id)).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
  };

  function typesCard() {
    const list = active();
    const archived = typesAll.filter(t => !t.active);
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Typy směn</h2><p class="muted small">Počet kol (K) a čas nástupu. Downgrade je možný jen na nižší K.</p></div>
        </div>
        <div class="type-chips">
          ${list.length ? list.map(t => `
            <div class="type-pill ${kClass(t.k)}">
              <span class="chip ${kClass(t.k)}">${esc(t.label)}</span>
              <button class="icon-btn sm" data-del-type="${t.id}" aria-label="Odebrat typ ${esc(t.label)}" title="Odebrat">${icon('trash', 16)}</button>
            </div>`).join('') : '<p class="muted">Zatím žádné typy směn. Přidejte první.</p>'}
        </div>
        <form class="inline-form" id="type-form">
          <label class="field compact"><span>Počet kol</span>
            <select name="k">${[1, 2, 3, 4, 5, 6, 7, 8].map(k => `<option value="${k}" ${k === 2 ? 'selected' : ''}>${k}K</option>`).join('')}</select></label>
          <label class="field compact"><span>Čas nástupu</span><input type="text" name="startTime" value="5:30" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" placeholder="H:MM" maxlength="5" class="time-input"></label>
          <button class="btn btn-secondary" type="submit">${icon('plus', 18)}Přidat typ</button>
        </form>
        ${archived.length ? `<details class="archived"><summary>Archivované typy (${archived.length})</summary>
          <div class="type-chips">${archived.map(t => `<div class="type-pill muted-pill"><span class="chip ${kClass(t.k)}">${esc(t.label)}</span>
          <button class="icon-btn sm" data-restore-type="${t.id}" aria-label="Obnovit ${esc(t.label)}" title="Obnovit">${icon('restore', 16)}</button></div>`).join('')}</div></details>` : ''}
      </section>`;
  }

  function templateCard() {
    const list = active();
    if (!list.length) return '';
    const hasCaps = Object.keys(capsData.caps).length > 0;
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Hromadné zadání garancí</h2><p class="muted small">Kolik směn daného typu je každý den. „Všechny dny“ vyplní celý řádek, pak lze upravit po dnech v týdnu.</p></div>
        </div>
        <div class="tpl" role="table" aria-label="Garance podle dne v týdnu">
          <div class="tpl-head" role="row"><span role="columnheader">Typ</span><span role="columnheader">Všechny dny</span>
            <span class="tpl-days">${WD_SHORT.map((w, i) => `<span role="columnheader" class="${i >= 5 ? 'weekend' : ''}">${w}</span>`).join('')}</span></div>
          ${list.map(t => {
            const arr = template[t.id] || [0, 0, 0, 0, 0, 0, 0];
            const same = arr.every(x => x === arr[0]);
            return `<div class="tpl-row" role="row" data-tpl-row="${t.id}">
              <div class="tpl-type" role="rowheader"><span class="chip ${kClass(t.k)}">${esc(t.label)}</span></div>
              <label class="tpl-all"><span class="tpl-lbl">Všechny dny</span><input class="num" type="number" min="0" max="999" inputmode="numeric" data-all="${t.id}" value="${same ? arr[0] : ''}" placeholder="různé" aria-label="${esc(t.label)} všechny dny"></label>
              <div class="tpl-days">${arr.map((v, i) => `<label class="tpl-day ${i >= 5 ? 'weekend' : ''}"><span class="tpl-lbl">${WD_SHORT[i]}</span><input class="num" type="number" min="0" max="999" inputmode="numeric" data-wd="${i}" value="${v}" aria-label="${esc(t.label)} ${WD_SHORT[i]}"></label>`).join('')}</div>
            </div>`;
          }).join('')}
        </div>
        <div class="section-foot">
          <span class="muted small" id="tpl-sum"></span>
          <button class="btn btn-primary" id="generate">${icon('wand', 18)}Vygenerovat pro ${monthTitle(capsData.month).toLowerCase()}</button>
        </div>
        ${hasCaps ? `<p class="muted small">${icon('info', 14)} Měsíc už garance má – vygenerování je přepíše.</p>` : ''}
      </section>`;
  }

  function daysCard() {
    const types = dayTypes();
    if (!types.length) return '';
    const hasCaps = Object.keys(capsData.caps).length > 0;
    let rows = '';
    const totals = Object.fromEntries(types.map(t => [t.id, 0]));
    for (let d = 1; d <= capsData.days; d++) {
      const wd = (capsData.firstWeekday + d - 1) % 7;
      let rowSum = 0;
      const cells = types.map(t => {
        const key = `${d}:${t.id}`;
        const v = dirty.has(key) ? dirty.get(key) : (capsData.caps[d]?.[t.id] || 0);
        totals[t.id] += v; rowSum += v;
        return `<td><input class="num ${dirty.has(key) ? 'changed' : ''}" type="number" min="0" max="999" inputmode="numeric" data-cap="${key}" value="${v}" aria-label="${d}. ${esc(t.label)}"></td>`;
      }).join('');
      rows += `<tr class="${wd >= 5 ? 'weekend' : ''}"><th><span class="d-num">${d}.</span> <span class="d-wd">${WD_SHORT[wd]}</span></th>${cells}<td class="row-sum">${rowSum}</td></tr>`;
    }
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Garance po dnech</h2><p class="muted small">${hasCaps ? 'Úprava jednotlivých dní. Změny se uloží tlačítkem.' : 'Měsíc zatím nemá garance – použijte hromadné zadání, nebo vyplňte ručně.'}</p></div>
          <button class="btn btn-primary" id="save-days" ${dirty.size ? '' : 'disabled'}>${icon('check', 18)}Uložit změny${dirty.size ? ` (${dirty.size})` : ''}</button>
        </div>
        <div class="scroll-shadow"><div class="days-sticky" aria-hidden="true" hidden></div><div class="table-scroll tall">
          <table class="days-table">
            <thead><tr><th>Den</th>${types.map(t => `<th><span class="chip ${kClass(t.k)}">${esc(t.label)}</span></th>`).join('')}<th>Celkem</th></tr></thead>
            <tbody>${rows}</tbody>
            <tfoot><tr><th>Celkem</th>${types.map(t => `<td>${totals[t.id]}</td>`).join('')}<td>${Object.values(totals).reduce((a, b) => a + b, 0)}</td></tr></tfoot>
          </table>
        </div></div>
      </section>
      ${dirty.size ? `
      <div class="save-bar" role="region" aria-label="Neuložené změny">
        <span><b>${dirty.size}</b> ${dirty.size === 1 ? 'neuložená změna' : dirty.size < 5 ? 'neuložené změny' : 'neuložených změn'}</span>
        <button class="link-btn" id="discard-days">Zahodit</button>
        <button class="btn btn-primary btn-sm" id="save-days-bar">${icon('check', 16)}Uložit změny</button>
      </div>` : ''}`;
  }

  /**
   * Mobil: tabulka se posouvá vodorovně (vlastní posuvný kontejner), takže hlavička nemůže lepit
   * k oknu. Kopie hlavičky v lepivém kontejneru nad tabulkou, posouvaná synchronně s tabulkou.
   */
  const mqMobile = window.matchMedia('(max-width: 820px)');
  function bindStickyHead() {
    const holder = view.querySelector('.days-sticky');
    if (!holder) return;
    const sc = holder.nextElementSibling, table = sc.querySelector('table');
    const build = () => {
      if (!holder.isConnected) return;
      if (!mqMobile.matches) { holder.hidden = true; holder.innerHTML = ''; return; }
      const ths = [...table.tHead.rows[0].cells];
      holder.hidden = false;
      holder.innerHTML = `<table class="days-table" style="width:${table.offsetWidth}px;table-layout:fixed"><thead><tr>${ths.map(th => `<th style="width:${th.getBoundingClientRect().width}px">${th.innerHTML}</th>`).join('')}</tr></thead></table>`;
      holder.style.marginBottom = `-${table.tHead.offsetHeight + 1}px`;
      holder.scrollLeft = sc.scrollLeft;
    };
    sc.addEventListener('scroll', () => { holder.scrollLeft = sc.scrollLeft; }, { passive: true });
    new ResizeObserver(build).observe(sc);
    build();
  }

  /** Stín u okrajů vodorovně posuvné tabulky (mobil), ať je vidět, že lze posouvat. */
  function bindScrollShadows() {
    view.querySelectorAll('.scroll-shadow').forEach(w => {
      const sc = w.querySelector('.table-scroll');
      const upd = () => {
        w.classList.toggle('shadow-l', sc.scrollLeft > 1);
        w.classList.toggle('shadow-r', sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 1);
      };
      sc.addEventListener('scroll', upd, { passive: true });
      new ResizeObserver(upd).observe(sc);
      upd();
    });
  }

  function draw() {
    view.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div><h1>Generování směn</h1><p class="muted">Typy směn a garance pro měsíc</p></div>
          <div class="month-switch">
            <button class="icon-btn round" id="prev" aria-label="Předchozí měsíc">${icon('chevronLeft', 20)}</button>
            <span class="month-switch-label">${monthTitle(capsData.month)}</span>
            <button class="icon-btn round" id="next" aria-label="Další měsíc">${icon('chevronRight', 20)}</button>
          </div>
        </div>
        ${typesCard()}
        ${templateCard()}
        ${daysCard()}
      </div>`;
    bind();
    bindScrollShadows();
    bindStickyHead();
    updateTplSum();
  }

  function readTemplate() {
    const t = {};
    view.querySelectorAll('[data-tpl-row]').forEach(r => {
      t[r.dataset.tplRow] = [...r.querySelectorAll('[data-wd]')].map(i => Math.max(0, Math.floor(Number(i.value) || 0)));
    });
    return t;
  }

  function updateTplSum() {
    const el = view.querySelector('#tpl-sum');
    if (!el) return;
    const t = readTemplate();
    let total = 0;
    for (let d = 1; d <= capsData.days; d++) {
      const wd = (capsData.firstWeekday + d - 1) % 7;
      for (const arr of Object.values(t)) total += arr[wd] || 0;
    }
    el.textContent = `Celkem ${total} směn v měsíci`;
  }

  async function reloadMonth() {
    capsData = await api(`/admin/caps/${state.month}`);
    template = capsData.template || template;
    dirty = new Map();
    draw();
  }

  function bind() {
    const nav = async (delta) => {
      if (dirty.size && !(await confirmDialog({ title: 'Neuložené změny', text: 'Opravdu odejít bez uložení?', ok: 'Zahodit změny', danger: true }))) return;
      setMonth(addMonths(capsData.month, delta));
      try { await reloadMonth(); } catch (e) { toast(e.message, 'error'); }
    };
    view.querySelector('#prev').addEventListener('click', () => nav(-1));
    view.querySelector('#next').addEventListener('click', () => nav(1));

    view.querySelector('#type-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      try {
        const r = await api('/admin/shift-types', { method: 'POST', body: { k: Number(fd.k), startTime: fd.startTime } });
        typesAll = (await api('/admin/shift-types')).types;
        toast(`Typ ${r.type.label} přidán`, 'success');
        draw();
      } catch (ex) { toast(ex.message, 'error'); }
    });
    view.querySelectorAll('[data-del-type]').forEach(b => b.addEventListener('click', async () => {
      const t = typesAll.find(x => x.id === Number(b.dataset.delType));
      const ok = await confirmDialog({ title: `Odebrat typ ${t.label}?`, text: 'Pokud je typ už použitý v garancích nebo preferencích, bude archivován (historie zůstane).', ok: 'Odebrat', danger: true });
      if (!ok) return;
      try {
        const r = await api(`/admin/shift-types/${t.id}`, { method: 'DELETE' });
        typesAll = (await api('/admin/shift-types')).types;
        toast(r.archived ? 'Typ archivován' : 'Typ odebrán', 'success');
        await reloadMonth();
      } catch (ex) { toast(ex.message, 'error'); }
    }));
    view.querySelectorAll('[data-restore-type]').forEach(b => b.addEventListener('click', async () => {
      try {
        await api(`/admin/shift-types/${b.dataset.restoreType}`, { method: 'PATCH', body: { active: true } });
        typesAll = (await api('/admin/shift-types')).types;
        toast('Typ obnoven', 'success'); draw();
      } catch (ex) { toast(ex.message, 'error'); }
    }));

    view.querySelectorAll('[data-all]').forEach(inp => inp.addEventListener('input', () => {
      if (inp.value === '') return;
      inp.closest('[data-tpl-row]').querySelectorAll('[data-wd]').forEach(x => { x.value = inp.value; });
      updateTplSum();
    }));
    view.querySelectorAll('[data-wd]').forEach(inp => inp.addEventListener('input', () => {
      const row = inp.closest('[data-tpl-row]');
      const vals = [...row.querySelectorAll('[data-wd]')].map(x => x.value);
      row.querySelector('[data-all]').value = vals.every(v => v === vals[0]) ? vals[0] : '';
      updateTplSum();
    }));
    view.querySelector('#generate')?.addEventListener('click', async () => {
      const t = readTemplate();
      if (Object.keys(capsData.caps).length) {
        const ok = await confirmDialog({ title: `Vygenerovat garance pro ${monthTitle(capsData.month).toLowerCase()}?`, text: 'Stávající garance celého měsíce (včetně ručních úprav dní) budou přepsány.', ok: 'Vygenerovat' });
        if (!ok) return;
      }
      try {
        const r = await api(`/admin/caps/${capsData.month}/generate`, { method: 'POST', body: { template: t } });
        template = r.template;
        toast('Garance vygenerovány', 'success');
        await reloadMonth();
      } catch (ex) { toast(ex.message, 'error'); }
    });

    view.querySelectorAll('[data-cap]').forEach(inp => inp.addEventListener('change', () => {
      const key = inp.dataset.cap;
      const [d, t] = key.split(':').map(Number);
      const orig = capsData.caps[d]?.[t] || 0;
      const v = Math.max(0, Math.min(999, Math.floor(Number(inp.value) || 0)));
      if (v === orig) dirty.delete(key); else dirty.set(key, v);
      const y = window.scrollY, sc = view.querySelector('.table-scroll.tall')?.scrollTop;
      draw();
      window.scrollTo(0, y);
      const t2 = view.querySelector('.table-scroll.tall'); if (t2 && sc != null) t2.scrollTop = sc;
    }));
    view.querySelector('#discard-days')?.addEventListener('click', () => { dirty = new Map(); const y = window.scrollY; draw(); window.scrollTo(0, y); });
    const saveDays = async () => {
      const caps = [...dirty.entries()].map(([k, count]) => { const [day, typeId] = k.split(':').map(Number); return { day, typeId, count }; });
      try {
        await api(`/admin/caps/${capsData.month}`, { method: 'PUT', body: { caps } });
        toast('Změny uloženy', 'success');
        const y = window.scrollY;
        await reloadMonth();
        window.scrollTo(0, y);
      } catch (ex) { toast(ex.message, 'error'); }
    };
    view.querySelector('#save-days')?.addEventListener('click', saveDays);
    view.querySelector('#save-days-bar')?.addEventListener('click', saveDays);
  }

  draw();
}
