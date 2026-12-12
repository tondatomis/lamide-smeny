import { icon } from '../icons.js';
import { api, esc, toast, confirmDialog, sheet, monthTitle, addMonths, kClass, plural, WD_SHORT } from '../ui.js';
import { setMonth } from '../app.js';

/**
 * Generování směn: každý měsíc má vlastní set typů směn (K + čas nástupu) s počtem směn denně.
 * Vše je jen návrh, do kalendáře se propíše až tlačítkem „Vygenerovat směny“.
 */
export async function renderShifts(view, state) {
  let capsData = await api(`/admin/caps/${state.month}`);

  const keyOf = (r) => `${r.k}|${r.startTime}`;
  const fmt = (t) => t.replace(/^0(\d)/, '$1');
  const labelOf = (r) => `${r.k}K ${fmt(r.startTime)}`;
  const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const sortRows = (list) => list.sort((a, b) => a.k - b.k || toMin(a.startTime) - toMin(b.startTime));

  // návrh: [{ k, startTime, count, days }] – days = null → celý měsíc, jinak seznam vybraných dnů
  let rows = [];
  const sig = (list) => list.filter(r => r.count > 0).map(r => `${keyOf(r)}=${r.count}@${r.days ? r.days.join('.') : '*'}`).join(',');
  const savedSig = () => capsData.hasCaps ? sig(sortRows((capsData.rows || []).map(r => ({ ...r })))) : '';
  const resetDraft = () => { rows = sortRows((capsData.rows || []).map(r => ({ k: r.k, startTime: r.startTime, count: r.count, days: r.days ? [...r.days] : null }))); };
  const draftSig = () => sig(rows);
  const nDays = (r) => r.days ? r.days.length : capsData.days;
  const isDirty = () => {
    if (!capsData.hasCaps) return rows.some(r => r.count > 0);
    if (!capsData.uniform) return true;
    return draftSig() !== savedSig();
  };

  const monthLower = () => monthTitle(capsData.month).toLowerCase();
  const shiftsWord = (n) => plural(n, 'směna', 'směny', 'směn');
  const totalText = () => {
    const days = capsData.days;
    const month = rows.reduce((a, r) => a + r.count * nDays(r), 0);
    if (rows.some(r => r.days)) return `Celkem <b>${month}</b> ${shiftsWord(month)} v měsíci (${days} dní)`;
    const perDay = rows.reduce((a, r) => a + r.count, 0);
    return `Celkem <b>${perDay}</b> ${plural(perDay, 'směna', 'směny', 'směn')} denně · <b>${month}</b> ${shiftsWord(month)} v měsíci (${days} dní)`;
  };
  const dayWord = (n) => plural(n, 'den', 'dny', 'dní');

  function card() {
    let note = '';
    if (!capsData.hasCaps && rows.length) note = `${icon('info', 16)}<span>${esc(monthTitle(capsData.month))} zatím nemá vygenerované směny. Předvyplněno podle posledního vygenerovaného měsíce.</span>`;
    else if (!capsData.hasCaps) note = `${icon('info', 16)}<span>${esc(monthTitle(capsData.month))} zatím nemá vygenerované směny. Přidejte první směnu níže.</span>`;
    else if (!capsData.uniform) note = `${icon('info', 16)}<span>Počty se zatím liší po dnech – zobrazena je nejčastější hodnota. Vygenerováním budou všechny dny stejné.</span>`;
    return `
      <section class="card section">
        <div class="section-head">
          <div><h2>Směny na ${esc(monthLower())}</h2><p class="muted small">Kolik směn každého typu je potřeba denně. Platí pro celý měsíc, nebo jen pro dny, které vyberete.</p></div>
        </div>
        ${note ? `<p class="notice">${note}</p>` : ''}
        ${rows.length ? `<div class="caps-list" role="table" aria-label="Směny – počet směn denně">
          <div class="caps-head" role="row"><span role="columnheader">Typ směny</span><span role="columnheader">Počet směn denně</span><span role="columnheader" class="caps-sum-h">V měsíci</span><span role="columnheader" class="sr-only">Odebrat</span></div>
          ${rows.map((r, i) => {
            const v = r.count, lab = esc(labelOf(r)), n = nDays(r);
            return `<div class="caps-row ${v ? '' : 'zero'}" role="row" data-cap-row="${i}">
              <div class="caps-type" role="rowheader"><span class="chip ${kClass(r.k)}">${lab}</span>
                <div class="caps-when">
                  <div class="segmented sm" role="group" aria-label="${lab} – platnost">
                    <button type="button" class="${r.days ? '' : 'active'}" data-scope="all" aria-pressed="${!r.days}">Celý měsíc</button>
                    <button type="button" class="${r.days ? 'active' : ''}" data-scope="pick" aria-pressed="${!!r.days}">Výběr</button>
                  </div>
                  ${r.days ? `<button type="button" class="link-btn" data-scope="pick" title="Upravit vybrané dny" aria-label="Upravit vybrané dny (${n} ${dayWord(n)})">${n} ${dayWord(n)}${icon('edit', 14)}</button>` : ''}
                </div>
              </div>
              <div class="stepper caps-step" role="cell">
                <button type="button" class="icon-btn" data-step="-1" aria-label="Ubrat ${lab}" ${v <= 0 ? 'disabled' : ''}>${icon('minus', 18)}</button>
                <input class="num" type="number" min="0" max="999" inputmode="numeric" data-daily="${i}" value="${v}" aria-label="${lab} – počet směn denně">
                <button type="button" class="icon-btn" data-step="1" aria-label="Přidat ${lab}" ${v >= 999 ? 'disabled' : ''}>${icon('plus', 18)}</button>
              </div>
              <div class="caps-sum" role="cell" data-sum="${i}">= ${v * n} ${shiftsWord(v * n)} v měsíci</div>
              <div class="caps-del" role="cell"><button type="button" class="icon-btn sm danger" data-remove-row="${i}" aria-label="Odebrat ${lab}" title="Odebrat směnu">${icon('close', 18)}</button></div>
            </div>`;
          }).join('')}
        </div>` : ''}
        <form class="inline-form add-row-form" id="row-form">
          <label class="field compact"><span>Počet kol</span>
            <select name="k">${[1, 2, 3, 4, 5].map(k => `<option value="${k}" ${k === 2 ? 'selected' : ''}>${k}K</option>`).join('')}</select></label>
          <label class="field compact"><span>Čas nástupu</span><input type="text" name="startTime" value="5:30" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" placeholder="H:MM" maxlength="5" class="time-input"></label>
          <button class="btn btn-secondary" type="submit">${icon('plus', 18)}Přidat směnu</button>
        </form>
        <div class="section-foot caps-foot">
          <span class="caps-total" id="caps-total">${totalText()}</span>
          <button class="btn btn-primary" id="save-caps" ${isDirty() ? '' : 'disabled'}>${icon('check', 18)}Vygenerovat směny pro ${esc(monthLower())}</button>
        </div>
      </section>`;
  }

  function draw() {
    view.innerHTML = `
      <div class="page">
        <div class="page-head">
          <div><h1>Generování směn</h1><p class="muted">Set směn a jejich počty pro měsíc</p></div>
          <div class="month-switch">
            <button class="icon-btn round" id="prev" aria-label="Předchozí měsíc">${icon('chevronLeft', 20)}</button>
            <span class="month-switch-label">${monthTitle(capsData.month)}</span>
            <button class="icon-btn round" id="next" aria-label="Další měsíc">${icon('chevronRight', 20)}</button>
          </div>
        </div>
        ${card()}
      </div>`;
    bind();
  }
  const redraw = () => { const y = window.scrollY; draw(); window.scrollTo(0, y); };

  async function reloadMonth() {
    capsData = await api(`/admin/caps/${state.month}`);
    resetDraft();
    draw();
  }

  function bind() {
    const nav = async (delta) => {
      if (isDirty() && !(await confirmDialog({ title: 'Nevygenerované změny', text: `Změny směn pro ${monthLower()} nejsou vygenerované. Opravdu přejít jinam?`, ok: 'Zahodit změny', danger: true }))) return;
      setMonth(addMonths(capsData.month, delta));
      try { await reloadMonth(); } catch (e) { toast(e.message, 'error'); }
    };
    view.querySelector('#prev').addEventListener('click', () => nav(-1));
    view.querySelector('#next').addEventListener('click', () => nav(1));

    view.querySelector('#row-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      const k = Number(fd.k);
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(fd.startTime).trim());
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return toast('Čas nástupu ve formátu H:MM', 'error');
      const startTime = `${m[1].padStart(2, '0')}:${m[2]}`;
      const row = { k, startTime, count: 1, days: null };
      if (rows.some(r => keyOf(r) === keyOf(row))) return toast(`Směna ${labelOf(row)} už v seznamu je`, 'error');
      rows.push(row); sortRows(rows);
      redraw();
    });
    view.querySelectorAll('[data-scope]').forEach(b => b.addEventListener('click', async () => {
      const i = Number(b.closest('[data-cap-row]').dataset.capRow);
      if (b.dataset.scope === 'all') { if (rows[i].days) { rows[i].days = null; redraw(); } return; }
      const picked = await pickDays(rows[i]);
      if (!picked) return;
      rows[i].days = picked.length === capsData.days ? null : picked;
      redraw();
    }));
    view.querySelectorAll('[data-remove-row]').forEach(b => b.addEventListener('click', () => {
      rows.splice(Number(b.dataset.removeRow), 1);
      redraw();
    }));

    const setVal = (i, v) => {
      rows[i].count = Math.max(0, Math.min(999, Math.floor(Number(v) || 0)));
      updateTotals();
    };
    view.querySelectorAll('[data-daily]').forEach(inp => {
      inp.addEventListener('input', () => setVal(Number(inp.dataset.daily), inp.value));
      inp.addEventListener('change', () => { inp.value = rows[inp.dataset.daily].count; });
      inp.addEventListener('focus', () => inp.select());
    });
    view.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => {
      const row = b.closest('[data-cap-row]');
      const i = Number(row.dataset.capRow);
      setVal(i, rows[i].count + Number(b.dataset.step));
      row.querySelector('[data-daily]').value = rows[i].count;
    }));
    view.querySelector('#save-caps')?.addEventListener('click', async () => {
      if (capsData.hasCaps) {
        const kept = new Set(rows.filter(r => r.count > 0).map(keyOf));
        const dropped = (capsData.rows || []).some(r => !kept.has(keyOf(r)));
        const ok = await confirmDialog({
          title: `Přepsat směny pro ${monthLower()}?`,
          text: `Pro ${esc(monthLower())} už jsou směny vygenerované. Novým vygenerováním je přepíšete${dropped ? ' a odebrané směny zmizí z kalendáře i z voleb kurýrů' : ''}${capsData.uniform ? '' : '; rozdílné hodnoty jednotlivých dní se sjednotí'}. Pokud už proběhla Reorganizace, spusťte ji potom znovu.`,
          ok: 'Přepsat směny', danger: true,
        });
        if (!ok) return;
      }
      try {
        await api(`/admin/caps/${capsData.month}/generate`, { method: 'POST', body: { rows: rows.map(r => ({ k: r.k, startTime: r.startTime, count: r.count, days: r.days })) } });
        toast(`Směny pro ${monthLower()} vygenerovány`, 'success');
        const y = window.scrollY;
        await reloadMonth();
        window.scrollTo(0, y);
      } catch (ex) { toast(ex.message, 'error'); }
    });
  }

  /** Modal s náhledem měsíce: klikáním se označí dny, pro které směna platí. Vrací seznam dnů, nebo null (zrušeno). */
  function pickDays(row) {
    const days = capsData.days, fw = capsData.firstWeekday;
    const sel = new Set(row.days || []);
    const wd = (d) => (fw + d - 1) % 7; // 0 = pondělí
    const cells = [];
    for (let i = 0; i < fw; i++) cells.push('<span class="dp-blank"></span>');
    for (let d = 1; d <= days; d++) cells.push(`<button type="button" class="dp-day ${wd(d) >= 5 ? 'we' : ''}" data-d="${d}" aria-pressed="false">${d}</button>`);
    return new Promise((resolve) => {
      let result = null;
      const s = sheet({
        title: `Dny pro ${esc(labelOf(row))}`,
        subtitle: esc(monthTitle(capsData.month)),
        body: `
          <p class="muted small dp-hint">Klepnutím označte dny, kdy se má směna jezdit.</p>
          <div class="dp-quick">
            <button type="button" class="btn btn-secondary btn-sm" data-q="work">Všední dny</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q="weekend">Víkendy</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q="all">Vše</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q="none">Nic</button>
          </div>
          <div class="dp-grid" role="group" aria-label="Dny v měsíci">
            ${WD_SHORT.map((w, i) => `<span class="dp-wd ${i >= 5 ? 'we' : ''}">${w}</span>`).join('')}
            ${cells.join('')}
          </div>`,
        footer: `<span class="dp-count" aria-live="polite"></span>
                 <button class="btn btn-secondary" data-close>Zrušit</button>
                 <button class="btn btn-primary" data-ok>Použít</button>`,
        onClose: () => resolve(result),
      });
      const root = s.wrap;
      const paint = () => {
        root.querySelectorAll('.dp-day').forEach(b => { const on = sel.has(Number(b.dataset.d)); b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
        root.querySelector('.dp-count').textContent = `Vybráno ${sel.size} ${dayWord(sel.size)}`;
        root.querySelector('[data-ok]').disabled = !sel.size;
      };
      root.querySelectorAll('.dp-day').forEach(b => b.addEventListener('click', () => {
        const d = Number(b.dataset.d); sel.has(d) ? sel.delete(d) : sel.add(d); paint();
      }));
      root.querySelectorAll('[data-q]').forEach(b => b.addEventListener('click', () => {
        const q = b.dataset.q; sel.clear();
        for (let d = 1; d <= days; d++) if (q === 'all' || (q === 'work' && wd(d) < 5) || (q === 'weekend' && wd(d) >= 5)) sel.add(d);
        paint();
      }));
      root.querySelector('[data-ok]').addEventListener('click', () => { result = [...sel].sort((a, b) => a - b); s.close(); });
      paint();
    });
  }

  /** Přepočet součtů bez překreslení (ať input neztratí fokus). */
  function updateTotals() {
    view.querySelectorAll('[data-cap-row]').forEach(row => {
      const r = rows[Number(row.dataset.capRow)], v = r.count, days = nDays(r);
      row.classList.toggle('zero', !v);
      row.querySelector('[data-sum]').textContent = `= ${v * days} ${shiftsWord(v * days)} v měsíci`;
      row.querySelector('[data-step="-1"]').disabled = v <= 0;
      row.querySelector('[data-step="1"]').disabled = v >= 999;
    });
    const tot = view.querySelector('#caps-total');
    if (tot) tot.innerHTML = totalText();
    const btn = view.querySelector('#save-caps');
    if (btn) btn.disabled = !isDirty();
  }

  resetDraft();
  draw();
}
