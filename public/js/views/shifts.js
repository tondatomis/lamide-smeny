import { icon } from '../icons.js';
import { api, esc, toast, confirmDialog, monthTitle, addMonths, kClass, plural } from '../ui.js';
import { setMonth } from '../app.js';

export async function renderShifts(view, state) {
  let typesAll = (await api('/admin/shift-types')).types;
  let capsData = await api(`/admin/caps/${state.month}`);

  const active = () => typesAll.filter(t => t.active).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
  function typesCard() {
    const list = active();
    const archived = typesAll.filter(t => !t.active);
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Typy směn</h2></div>
        </div>
        <div class="type-chips">
          ${list.length ? list.map(t => `
            <div class="type-pill ${kClass(t.k)}">
              <span class="chip ${kClass(t.k)}">${esc(t.label)}</span>
            </div>`).join('') : '<p class="muted">Zatím žádné typy směn. Přidejte první.</p>'}
        </div>
        <form class="inline-form" id="type-form">
          <label class="field compact"><span>Počet kol</span>
            <select name="k">${[1, 2, 3, 4, 5].map(k => `<option value="${k}" ${k === 2 ? 'selected' : ''}>${k}K</option>`).join('')}</select></label>
          <label class="field compact"><span>Čas nástupu</span><input type="text" name="startTime" value="5:30" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" placeholder="H:MM" maxlength="5" class="time-input"></label>
          <button class="btn btn-secondary" type="submit">${icon('plus', 18)}Přidat typ</button>
        </form>
        ${archived.length ? `<details class="archived"><summary>Archivované typy (${archived.length})</summary>
          <div class="type-chips">${archived.map(t => `<div class="type-pill muted-pill"><span class="chip ${kClass(t.k)}">${esc(t.label)}</span>
          <button class="icon-btn sm" data-restore-type="${t.id}" aria-label="Obnovit ${esc(t.label)}" title="Obnovit">${icon('restore', 16)}</button></div>`).join('')}</div></details>` : ''}
      </section>`;
  }

  // počty „směn denně“ v editoru (typeId -> n); výchozí = uložené hodnoty měsíce (nebo návrh z posledního uložení)
  let draft = {};
  // typy odebrané křížkem – projeví se až po „Vygenerovat směny“
  let removed = new Set();
  const resetDraft = () => { removed = new Set(); draft = Object.fromEntries(capTypes().map(t => [t.id, capsData.daily?.[t.id] || 0])); };
  // typy v editoru: aktivní + ty, které už mají v měsíci garance (i archivované)
  const capTypes = () => {
    const ids = new Set(active().map(t => t.id));
    for (const row of Object.values(capsData.caps)) for (const t of Object.keys(row)) ids.add(Number(t));
    const all = new Map([...capsData.types, ...typesAll].map(t => [t.id, t]));
    return [...all.values()].filter(t => ids.has(t.id) && !removed.has(t.id)).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
  };
  const monthLower = () => monthTitle(capsData.month).toLowerCase();
  const shiftsWord = (n) => plural(n, 'směna', 'směny', 'směn');
  const isDirty = () => {
    if (removed.size) return true;
    const vals = capTypes().map(t => [t.id, draft[t.id] || 0]);
    if (!capsData.hasCaps) return vals.some(([, v]) => v > 0);
    if (!capsData.uniform) return true;
    return vals.some(([id, v]) => v !== (capsData.daily?.[id] || 0));
  };

  function capsCard() {
    const list = capTypes();
    if (!list.length) return '';
    const days = capsData.days;
    const perDay = list.reduce((a, t) => a + (draft[t.id] || 0), 0);
    const dirty = isDirty();
    let note = '';
    if (!capsData.hasCaps) note = `${icon('info', 16)}<span>${esc(monthTitle(capsData.month))} zatím nemá uložené garance.${perDay ? ' Předvyplněno podle posledního uložení.' : ''}</span>`;
    else if (!capsData.uniform) note = `${icon('info', 16)}<span>Garance se zatím liší po dnech – zobrazena je nejčastější hodnota. Uložením budou všechny dny stejné.</span>`;
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Garance na ${esc(monthLower())}</h2><p class="muted small">Kolik směn každého typu je potřeba denně. Platí pro všechny dny v měsíci.</p></div>
        </div>
        ${note ? `<p class="notice">${note}</p>` : ''}
        <div class="caps-list" role="table" aria-label="Garance – počet směn denně">
          <div class="caps-head" role="row"><span role="columnheader">Typ směny</span><span role="columnheader">Počet směn denně</span><span role="columnheader" class="caps-sum-h">V měsíci</span><span role="columnheader" class="sr-only">Smazat</span></div>
          ${list.map(t => {
            const v = draft[t.id] || 0;
            return `<div class="caps-row ${v ? '' : 'zero'}" role="row" data-cap-row="${t.id}">
              <div class="caps-type" role="rowheader"><span class="chip ${kClass(t.k)}">${esc(t.label)}</span>${t.active ? '' : ' <span class="tag">archivovaný</span>'}</div>
              <div class="stepper caps-step" role="cell">
                <button type="button" class="icon-btn" data-step="-1" aria-label="Ubrat ${esc(t.label)}" ${v <= 0 ? 'disabled' : ''}>${icon('minus', 18)}</button>
                <input class="num" type="number" min="0" max="999" inputmode="numeric" data-daily="${t.id}" value="${v}" aria-label="${esc(t.label)} – počet směn denně">
                <button type="button" class="icon-btn" data-step="1" aria-label="Přidat ${esc(t.label)}" ${v >= 999 ? 'disabled' : ''}>${icon('plus', 18)}</button>
              </div>
              <div class="caps-sum" role="cell" data-sum="${t.id}">= ${v * days} ${shiftsWord(v * days)} v měsíci</div>
              <div class="caps-del" role="cell"><button type="button" class="icon-btn sm danger" data-remove-type="${t.id}" aria-label="Odebrat ${esc(t.label)}" title="Odebrat typ směny">${icon('close', 18)}</button></div>
            </div>`;
          }).join('')}
        </div>
        <div class="section-foot caps-foot">
          <span class="caps-total" id="caps-total">Celkem <b>${perDay}</b> ${plural(perDay, 'směna', 'směny', 'směn')} denně · <b>${perDay * days}</b> ${shiftsWord(perDay * days)} v měsíci (${days} dní)</span>
          <button class="btn btn-primary" id="save-caps" ${dirty ? '' : 'disabled'}>${icon('check', 18)}Vygenerovat směny pro ${esc(monthLower())}</button>
        </div>
      </section>`;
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
        ${capsCard()}
      </div>`;
    bind();
  }

  async function reloadMonth() {
    capsData = await api(`/admin/caps/${state.month}`);
    resetDraft();
    draw();
  }

  function bind() {
    const nav = async (delta) => {
      if (isDirty() && capsData.hasCaps && capsData.uniform && !(await confirmDialog({ title: 'Neuložené změny', text: `Garance pro ${monthLower()} nejsou uložené. Opravdu přejít jinam?`, ok: 'Zahodit změny', danger: true }))) return;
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
      const ok = await confirmDialog({ title: `Smazat typ ${t.label}?`, text: 'Typ směny zmizí z garancí, z nabídky pro kurýry i z jejich voleb pro tento a další měsíce. Minulé měsíce zůstanou beze změny.', ok: 'Smazat', danger: true });
      if (!ok) return;
      try {
        const r = await api(`/admin/shift-types/${t.id}`, { method: 'DELETE' });
        typesAll = (await api('/admin/shift-types')).types;
        toast('Typ směny smazán', 'success');
        await reloadMonth();
      } catch (ex) { toast(ex.message, 'error'); }
    }));
    view.querySelectorAll('[data-remove-type]').forEach(b => b.addEventListener('click', () => {
      removed.add(Number(b.dataset.removeType));
      const y = window.scrollY; draw(); window.scrollTo(0, y);
    }));
    view.querySelectorAll('[data-restore-type]').forEach(b => b.addEventListener('click', async () => {
      try {
        await api(`/admin/shift-types/${b.dataset.restoreType}`, { method: 'PATCH', body: { active: true } });
        typesAll = (await api('/admin/shift-types')).types;
        toast('Typ obnoven', 'success'); draw();
      } catch (ex) { toast(ex.message, 'error'); }
    }));

    const setVal = (tid, v) => {
      draft[tid] = Math.max(0, Math.min(999, Math.floor(Number(v) || 0)));
      updateCaps();
    };
    view.querySelectorAll('[data-daily]').forEach(inp => {
      inp.addEventListener('input', () => setVal(Number(inp.dataset.daily), inp.value));
      inp.addEventListener('change', () => { inp.value = draft[inp.dataset.daily]; });
      inp.addEventListener('focus', () => inp.select());
    });
    view.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => {
      const row = b.closest('[data-cap-row]');
      const tid = Number(row.dataset.capRow);
      setVal(tid, (draft[tid] || 0) + Number(b.dataset.step));
      row.querySelector('[data-daily]').value = draft[tid];
    }));
    view.querySelector('#save-caps')?.addEventListener('click', async () => {
      if (capsData.hasCaps) {
        const ok = await confirmDialog({
          title: `Přepsat směny pro ${monthLower()}?`,
          text: `Pro ${esc(monthLower())} už jsou směny vygenerované. Novým vygenerováním je přepíšete${removed.size ? ' a odebrané typy směn zmizí z kalendáře i z voleb kurýrů' : ''}${capsData.uniform ? '' : '; rozdílné hodnoty jednotlivých dní se sjednotí'}. Pokud už proběhla Reorganizace, spusťte ji potom znovu.`,
          ok: 'Přepsat směny', danger: true,
        });
        if (!ok) return;
      }
      const daily = Object.fromEntries(capTypes().map(t => [t.id, draft[t.id] || 0]));
      try {
        await api(`/admin/caps/${capsData.month}/generate`, { method: 'POST', body: { daily, removed: [...removed] } });
        typesAll = (await api('/admin/shift-types')).types;
        toast(`Směny pro ${monthLower()} vygenerovány`, 'success');
        const y = window.scrollY;
        await reloadMonth();
        window.scrollTo(0, y);
      } catch (ex) { toast(ex.message, 'error'); }
    });
  }

  /** Přepočet součtů bez překreslení (ať input neztratí fokus). */
  function updateCaps() {
    const days = capsData.days;
    let perDay = 0;
    view.querySelectorAll('[data-cap-row]').forEach(row => {
      const tid = Number(row.dataset.capRow), v = draft[tid] || 0;
      perDay += v;
      row.classList.toggle('zero', !v);
      row.querySelector('[data-sum]').textContent = `= ${v * days} ${shiftsWord(v * days)} v měsíci`;
      row.querySelector('[data-step="-1"]').disabled = v <= 0;
      row.querySelector('[data-step="1"]').disabled = v >= 999;
    });
    const tot = view.querySelector('#caps-total');
    if (tot) tot.innerHTML = `Celkem <b>${perDay}</b> ${plural(perDay, 'směna', 'směny', 'směn')} denně · <b>${perDay * days}</b> ${shiftsWord(perDay * days)} v měsíci (${days} dní)`;
    const btn = view.querySelector('#save-caps');
    if (btn) btn.disabled = !isDirty();
  }

  resetDraft();
  draw();
}
