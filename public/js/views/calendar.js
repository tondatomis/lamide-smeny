import { icon } from '../icons.js';
import { api, esc, toast, sheet, confirmDialog, loaderOverlay, sleep, monthTitle, addMonths, fmtDate, dayTitle, WD_SHORT, plural, kClass } from '../ui.js';
import { setMonth } from '../app.js';

// zvolené zobrazení per měsíc; výchozí = „Reorganizované“, pokud reorganizace existuje
const modeByMonth = {}; // ym -> 'orig' | 'reorg'
let chartSort = 'fair'; // 'fair' | 'dg' | 'name'
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

export async function renderCalendar(view, state) {
  const isAdmin = state.user.role === 'admin';
  let data = await api(`/month/${state.month}`);
  if (data.month !== state.month) return;

  const typeById = () => new Map(data.types.map(t => [t.id, t]));
  const mode = () => (data.run ? (modeByMonth[data.month] || 'reorg') : 'orig');
  const isReorg = () => mode() === 'reorg';
  // kurýr smí měnit volbu jen v otevřeném okně a dokud rozpis není zveřejněn
  const canEdit = () => !isAdmin && data.status.state === 'open' && !data.published;

  /* ---------- pomocné výpočty ---------- */
  function assignedByDay() {
    const m = {};
    for (const a of data.assignments || []) ((m[a.day] ||= {})[a.typeId] ||= []).push(a.courierId);
    return m;
  }
  function prefsByDay() {
    const m = {};
    for (const p of data.prefs || []) ((m[p.day] ||= {})[p.typeId] ||= []).push(p.courierId);
    return m;
  }

  /* ---------- hlavička ---------- */
  function statusPill() {
    const s = data.status;
    // po zveřejnění je kurýrovi volba uzavřena – zelený štítek by mátl (stav ukazuje „Rozpis zveřejněn“)
    if (!isAdmin && data.published) return '';
    if (s.state === 'open') return `<span class="pill pill-green">${icon('unlock', 14)}${s.override ? 'Volba ručně otevřena' : `Volba otevřena do ${fmtDate(s.closesOn)}`}</span>`;
    if (s.state === 'notyet') return `<span class="pill pill-gray">${icon('clock', 14)}Volba se otevře ${fmtDate(s.opensOn)}</span>`;
    return `<span class="pill pill-gray">${icon('lock', 14)}Volba uzavřena</span>`;
  }

  function headerHtml() {
    return `
      <div class="month-head">
        <button class="icon-btn round" id="prev" aria-label="Předchozí měsíc">${icon('chevronLeft', 20)}</button>
        <div class="month-title">
          <h1>${monthTitle(data.month)}</h1>
          <div class="month-status">${statusPill()}${!isAdmin && data.published ? `<span class="pill pill-blue">${icon('check', 14)}Rozpis zveřejněn</span>` : ''}</div>
        </div>
        <button class="icon-btn round" id="next" aria-label="Další měsíc">${icon('chevronRight', 20)}</button>
      </div>`;
  }

  /* ---------- kurýr: kýžený počet ---------- */
  function courierPanel() {
    const selected = Object.keys(data.mine).length;
    const value = data.desired ?? selected;
    const open = data.status.state === 'open';
    const edit = canEdit();
    const capsAny = Object.keys(data.caps).length > 0;
    const assignedN = Object.keys(data.assigned || {}).length;
    // mimo otevřené okno bez vlastních voleb nemá karta co ukázat
    const showCard = open || selected > 0 || assignedN > 0;
    let notice = '';
    if (!capsAny) notice = `<div class="notice">${icon('info', 18)}<span>Směny pro tento měsíc zatím nebyly vypsány.</span></div>`;
    else if (data.published && open) notice = `<div class="notice">${icon('lock', 18)}<span>Rozpis je zveřejněn – volba je uzavřena.</span></div>`;
    else if (!open) notice = `<div class="notice">${icon('lock', 18)}<span>${data.status.state === 'notyet' ? `Výběr bude možný od ${fmtDate(data.status.opensOn)}.` : 'Výběr pro tento měsíc je uzavřený – zobrazení je jen ke čtení.'}</span></div>`;
    return `
      ${showCard ? `
      <section class="card desired-card">
        <div class="desired-stats">
          <div class="stat-mini"><span class="stat-num">${selected}</span><span class="stat-lbl">${plural(selected, 'navolená směna', 'navolené směny', 'navolených směn')}</span></div>
          ${data.published ? `<div class="stat-mini"><span class="stat-num accent">${assignedN}</span><span class="stat-lbl">${plural(assignedN, 'přidělená', 'přidělené', 'přidělených')}</span></div>` : ''}
        </div>
        <div class="desired-ctl">
          <div class="desired-label">
            <span class="lbl-strong">Kolik směn chci reálně odjet</span>
            <span class="muted small">${data.desired === null ? 'Výchozí = počet navolených' : value > selected ? `Více než navoleno – počítá se max. ${selected}` : 'Vlastní počet'}</span>
          </div>
          <div class="stepper" role="group" aria-label="Kolik směn chci reálně odjet">
            <button class="icon-btn" data-step="-1" aria-label="Ubrat" ${!edit || value <= 0 ? 'disabled' : ''}>${icon('minus', 18)}</button>
            <output aria-live="polite">${value}</output>
            <button class="icon-btn" data-step="1" aria-label="Přidat" ${!edit || value >= 31 ? 'disabled' : ''}>${icon('plus', 18)}</button>
          </div>
          ${data.desired !== null && edit ? `<button class="link-btn" id="desired-reset">Výchozí</button>` : ''}
        </div>
      </section>` : ''}
      ${notice}`;
  }

  /* ---------- admin: akce + souhrn ---------- */
  /** Převis = Σ přes dny a typy max(0, zvoleno − garance). */
  function oversubscription() {
    let over = 0; const days = new Set();
    const pc = data.prefCounts || {};
    const allDays = new Set([...Object.keys(data.caps), ...Object.keys(pc)]);
    for (const d of allDays) {
      const caps = data.caps[d] || {}, row = pc[d] || {};
      for (const t of new Set([...Object.keys(caps), ...Object.keys(row)])) {
        const n = row[t] || 0, c = caps[t] || 0;
        if (n > c) { over += n - c; days.add(d); }
      }
    }
    return { over, days: days.size };
  }

  function adminPanel() {
    const has = !!data.run;
    const reorgView = isReorg();
    const st = reorgView ? data.stats : null;
    const o = data.original;
    const capsTotal = o.capsTotal;
    const prefsTotal = o.prefsTotal;
    const noCaps = !Object.keys(data.caps).length;
    const ov = oversubscription();
    const dgCouriers = st ? st.perCourier.filter(p => p.downgrades > 0).length : 0;
    const cards = reorgView && st ? [
      ['Pokrytí garancí', `${Math.round(st.coverage * 100)} %`, `${st.covered} z ${st.capsTotal}`, st.coverage >= 0.999 ? 'good' : ''],
      ['Přiděleno směn', st.assigned, `z ${st.prefsTotal} preferencí`, ''],
      ['Downgrady', st.downgrades, `${dgCouriers} ${plural(dgCouriers, 'kurýr', 'kurýři', 'kurýrů')}`, st.downgrades ? 'warn' : ''],
      ['Bez směny', st.perCourier.filter(p => p.selected > 0 && p.assigned === 0).length, 'kurýrů s preferencí', ''],
    ] : [
      ['Garance', capsTotal, 'směn v měsíci', ''],
      ['Preference', prefsTotal, `${o.perCourier.length} ${plural(o.perCourier.length, 'kurýr', 'kurýři', 'kurýrů')}`, ''],
      ['Převis', ov.over, ov.over ? `${plural(ov.over, 'směna', 'směny', 'směn')} nad garancí · ${ov.days} ${plural(ov.days, 'den', 'dny', 'dní')}` : 'bez převisu', ov.over ? 'warn' : ''],
      // max. dosažitelné pokrytí (max-flow se stejnými pravidly jako reorganizace: downgrady, kýžené počty)
      ['Naplnění', capsTotal ? `${Math.round((o.maxCovered ?? 0) / capsTotal * 100)} %` : '–', capsTotal ? `max. dosažitelné · ${o.maxCovered ?? 0} z ${capsTotal}` : 'bez garancí', ''],
    ];
    const pub = has && data.run.published;
    // po reorganizaci je hlavní akcí zveřejnění, reorganizace se stává sekundární „Spustit znovu“
    const reorgBtn = has
      ? `<button class="btn btn-secondary" id="reorg">${icon('restore', 18)}Spustit znovu</button>`
      : `<button class="btn btn-primary" id="reorg" ${noCaps ? 'disabled title="Nejdřív vygenerujte garance"' : ''}>${icon('sparkles', 18)}Reorganizace</button>`;
    const publishBtn = has
      ? `<button class="btn ${pub ? 'btn-tinted-green' : 'btn-primary'}" id="publish" title="${pub ? 'Skrýt rozpis kurýrům' : 'Zveřejnit rozpis kurýrům'}">
            ${icon(pub ? 'check' : 'eye', 18)}${pub ? 'Zveřejněno' : 'Zveřejnit kurýrům'}</button>`
      : '';
    // na mobilu zůstává viditelná jen hlavní akce, vedlejší („Spustit znovu“, „Giriton“) jsou v menu „⋯“
    return `
      <div class="admin-bar">
        <div class="admin-actions">
          ${publishBtn}
          ${has ? `<span class="secondary-actions">${reorgBtn}</span>` : reorgBtn}
          <span class="secondary-actions"><button class="btn btn-secondary" id="giriton">${icon('send', 18)}Giriton</button></span>
          <div class="more-wrap">
            <button class="btn btn-secondary more-btn" id="more-actions" aria-haspopup="menu" aria-expanded="false" aria-label="Další akce" title="Další akce">${icon('more', 20)}</button>
          </div>
        </div>
        ${has ? `
        <div class="admin-right">
          <div class="segmented" role="tablist" aria-label="Zobrazení">
            <button role="tab" data-view="orig" class="${!reorgView ? 'active' : ''}" aria-selected="${!reorgView}">Původní</button>
            <button role="tab" data-view="reorg" class="${reorgView ? 'active' : ''}" aria-selected="${reorgView}">Reorganizované</button>
          </div>
        </div>` : ''}
      </div>
      ${noCaps ? `
      <section class="card empty-state">
        <span class="empty-ic">${icon('calendar', 28)}</span>
        <div><h2>Pro tento měsíc nejsou garance</h2><p class="muted">Nejdřív vygenerujte směny – pak se kurýrům otevře volba a půjde spustit reorganizace.</p></div>
        <a class="btn btn-primary" href="#/smeny">Vygenerovat směny →</a>
      </section>` : `
      <div class="stat-grid">
        ${cards.map(([l, v, s, cls]) => `<div class="stat card ${cls}"><span class="stat-lbl">${l}</span><span class="stat-num">${v}</span><span class="stat-sub">${s}</span></div>`).join('')}
      </div>`}`;
  }

  /* ---------- kalendář ---------- */
  function cellHtml(day, aByDay, pByDay, tmap) {
    const caps = data.caps[day] || {};
    const capT = sum(caps);
    const isToday = state.today === `${data.month}-${String(day).padStart(2, '0')}`;
    const wd = (data.firstWeekday + day - 1) % 7;
    let inner = '', cls = '';
    if (!isAdmin) {
      const pref = tmap.get(data.mine[day]);
      const asg = tmap.get(data.assigned?.[day]);
      const time = (t) => esc(t.label.split(' ')[1]);
      if (data.published && asg) {
        const changed = pref && pref.id !== asg.id;
        const down = changed && asg.k < pref.k;
        cls = `has-asg ${kClass(asg.k)}`;
        inner = `<span class="cell-chip filled ${kClass(asg.k)}">${icon('check', 12)}<b>${asg.k}K</b><i> ${time(asg)}</i></span><span class="cell-time">${time(asg)}</span>`;
        if (changed) inner += `<span class="cell-note chg">${down ? '↓ ' : ''}místo ${esc(pref.label)}</span><span class="chg-dot" aria-hidden="true">${down ? '↓' : ''}</span>`;
      } else if (pref) {
        cls = 'has-pref';
        inner = `<span class="cell-chip outline ${kClass(pref.k)}"><b>${pref.k}K</b><i> ${time(pref)}</i></span><span class="cell-time">${time(pref)}</span>`;
        if (data.published) inner += `<span class="cell-note">nepřiděleno</span>`;
      } else if (capT > 0 && canEdit()) {
        inner = `<span class="cell-free" title="${capT} ${plural(capT, 'místo', 'místa', 'míst')}">${icon('plus', 14)}</span>`;
      }
      if (!capT && !pref) cls += ' no-shifts';
    } else {
      const src = isReorg() ? aByDay : pByDay;
      const row = src[day] || {};
      const n = Object.values(row).reduce((a, l) => a + l.length, 0);
      if (capT > 0 || n > 0) {
        // pokrytí po typech: Σ min(obsazeno, garance) – celkový součet by schoval chybějící typ za převisem jiného
        let covered = 0;
        for (const t of Object.keys(caps)) covered += Math.min((row[t] || []).length, caps[t]);
        const pct = capT ? Math.round(covered / capT * 100) : 100;
        // zelená = plné, oranžová/červená = chybí lidi (pod garancí), šedá = převis (nad garancí)
        const st = covered < capT ? (isReorg() && covered < capT * 0.75 ? 'under bad' : 'under') : n > capT ? 'over' : 'full';
        const tids = [...new Set([...Object.keys(caps), ...Object.keys(row)].map(Number))].sort((a, b) => {
          const A = tmap.get(a), B = tmap.get(b); return A.k - B.k || A.startMin - B.startMin;
        });
        const problemKs = [];
        for (const t of tids) {
          const ty = tmap.get(t);
          if ((row[t] || []).length < (caps[t] || 0) && !problemKs.includes(ty.k)) problemKs.push(ty.k);
        }
        // číslo i pruh ukazují totéž: pokrytí Σ min(obsazeno, garance) / garance; převis zvlášť jako +N
        const extra = n - covered;
        inner = `
          <div class="cell-ratio ${st}" title="${isReorg() ? 'Přiděleno' : 'Zvoleno'} v rámci garancí ${covered} z ${capT}${extra > 0 ? `, navíc ${extra} nad garancí` : ''}"><b>${covered}</b><span>/${capT}</span>${extra > 0 ? `<em>+${extra}</em>` : ''}</div>
          <div class="cell-bar ${st}" aria-hidden="true"><span style="width:${pct}%"></span></div>
          ${problemKs.length ? `<span class="cell-dots" aria-hidden="true">${problemKs.slice(0, 3).map(k => `<i class="${kClass(k)}"></i>`).join('')}</span>` : ''}
          <ul class="cell-types">${tids.map(t => {
            const ty = tmap.get(t); const c = caps[t] || 0; const k = (row[t] || []).length;
            return `<li class="${kClass(ty.k)}"><i></i><span>${ty.k}K ${esc(ty.label.split(' ')[1])}</span><b class="${k > c ? 'over' : k < c ? 'under' : ''}">${k}/${c}</b></li>`;
          }).join('')}</ul>`;
        cls = `st-${st.split(' ')[0]}`;
      } else cls = 'no-shifts';
    }
    const label = `${day}. ${WD_SHORT[wd]}`;
    return `<button class="cell ${cls} ${isToday ? 'today' : ''} ${wd >= 5 ? 'weekend' : ''}" data-day="${day}" aria-label="${label}">
      <span class="cell-day">${day}</span>${inner}</button>`;
  }

  function gridHtml() {
    const tmap = typeById();
    const aByDay = assignedByDay(), pByDay = prefsByDay();
    let cells = '';
    for (let i = 0; i < data.firstWeekday; i++) cells += '<div class="cell blank" aria-hidden="true"></div>';
    for (let d = 1; d <= data.days; d++) cells += cellHtml(d, aByDay, pByDay, tmap);
    const trailing = (7 - ((data.firstWeekday + data.days) % 7)) % 7;
    for (let i = 0; i < trailing; i++) cells += '<div class="cell blank" aria-hidden="true"></div>';
    return `
      <div class="cal card ${isAdmin ? 'cal-admin' : 'cal-courier'}">
        <div class="cal-head">${WD_SHORT.map((w, i) => `<div class="${i >= 5 ? 'weekend' : ''}">${w}</div>`).join('')}</div>
        <div class="cal-grid">${cells}</div>
      </div>
      ${legendHtml()}`;
  }

  function legendHtml() {
    const ks = [...new Set(data.types.map(t => t.k))].sort((a, b) => a - b);
    if (!ks.length) return '';
    // skupiny místo oddělovačů „|“ – na mobilu se skládají pod sebe a nevznikne osamocený oddělovač
    const groups = [ks.map(k => `<span class="legend-item ${kClass(k)}"><i></i>${k}K</span>`).join('')];
    if (!isAdmin) {
      groups.push(`<span class="legend-item"><span class="mini-chip outline">K</span>zvoleno</span>${data.published ? `<span class="legend-item"><span class="mini-chip filled">K</span>přiděleno</span>
        <span class="legend-item lg-chg"><i></i>změna</span>` : ''}`);
    } else {
      groups.push(`<span class="legend-item lg-st full"><i></i>plné</span><span class="legend-item lg-st under"><i></i>chybí lidi</span>${isReorg() ? '<span class="legend-item lg-st bad"><i></i>chybí víc než ¼</span>' : ''}<span class="legend-item lg-st over"><i></i>převis</span>`);
      groups.push(`<span class="legend-item legend-note">${isReorg() ? 'přiděleno / garance' : 'zvoleno / garance'}</span>`);
    }
    return `<div class="legend">${groups.map(g => `<span class="legend-group">${g}</span>`).join('')}</div>`;
  }

  /* ---------- graf per kurýr ---------- */
  function chartHtml() {
    if (!isAdmin || !isReorg()) return '';
    const names = new Map(data.couriers.map(c => [c.id, c.name]));
    const rows = data.stats.perCourier.filter(p => p.selected > 0 || p.assigned > 0)
      .map(p => ({ ...p, name: names.get(p.courierId) || `#${p.courierId}`, fair: p.target ? p.assigned / p.target : Infinity }));
    const byName = (a, b) => a.name.localeCompare(b.name, 'cs');
    if (chartSort === 'fair') rows.sort((a, b) => a.fair - b.fair || b.downgrades - a.downgrades || byName(a, b));
    else if (chartSort === 'dg') rows.sort((a, b) => b.downgrades - a.downgrades || a.fair - b.fair || byName(a, b));
    else rows.sort(byName);
    if (!rows.length) return `<section class="card chart-card"><h2>Přidělení po kurýrech</h2><p class="muted">Žádné preference.</p></section>`;
    const max = Math.max(1, ...rows.map(r => Math.max(r.selected, r.assigned, r.desired)));
    const ticks = niceTicks(max);
    const w = (v) => `${(v / ticks[ticks.length - 1] * 100).toFixed(2)}%`;
    const sorts = [['fair', 'Férovost'], ['dg', 'Downgrady'], ['name', 'Jméno']];
    return `
      <section class="card chart-card">
        <div class="chart-head">
          <h2>${icon('chart', 20)}Přidělení po kurýrech</h2>
          <div class="chart-tools">
            <div class="chart-legend" aria-hidden="true">
              <span><i class="sw sw-sel"></i>navolené</span>
              <span><i class="sw sw-asg"></i>přidělené</span>
              <span><i class="sw sw-des"></i>kýžené</span>
            </div>
            <div class="segmented sm" role="group" aria-label="Řazení grafu">
              ${sorts.map(([k, l]) => `<button data-sort="${k}" class="${chartSort === k ? 'active' : ''}" aria-pressed="${chartSort === k}">${l}</button>`).join('')}
            </div>
          </div>
        </div>
        <div class="chart" role="table" aria-label="Graf přidělení po kurýrech">
          <div class="chart-row chart-axis" role="row">
            <div class="chart-name" role="columnheader">Kurýr</div>
            <div class="chart-bars" aria-hidden="true">${ticks.map(t => `<span style="left:${w(t)}">${t}</span>`).join('')}</div>
            <div class="chart-val" role="columnheader">Přiděleno / navoleno</div>
            <div class="chart-dg" role="columnheader">Downgrady</div>
            <div class="chart-fair" role="columnheader">Férovost</div>
          </div>
          ${rows.map(r => `
          <div class="chart-row" role="row">
            <div class="chart-name" role="rowheader" title="${esc(r.name)}">${esc(r.name)}</div>
            <div class="chart-bars" aria-hidden="true">
              ${ticks.map(t => `<i class="grid-line" style="left:${w(t)}"></i>`).join('')}
              <div class="bar-track" style="width:${w(r.selected)}"></div>
              <div class="bar-fill" style="width:${w(r.assigned)}"></div>
              <i class="bar-tick" style="left:${w(r.desired)}" title="Kýžené ${r.desired}"></i>
            </div>
            <div class="chart-val" role="cell"><b>${r.assigned}</b> / ${r.selected}<span> · chce ${r.desired}</span></div>
            <div class="chart-dg" role="cell"><span class="dg ${r.downgrades ? 'has' : ''}" title="Počet downgradů">${r.downgrades ? `${icon('arrowDown', 13)}${r.downgrades}` : '–'}</span></div>
            <div class="chart-fair ${r.target && r.fair < 1 ? 'low' : ''}" role="cell" title="Přiděleno / min(navolené, kýžené)">${r.target ? Math.round(r.fair * 100) + ' %' : '–'}</div>
          </div>`).join('')}
        </div>
      </section>`;
  }

  /* ---------- vykreslení ---------- */
  function draw() {
    view.innerHTML = `
      <div class="page cal-page">
        ${headerHtml()}
        ${isAdmin ? adminPanel() : courierPanel()}
        ${gridHtml()}
        ${chartHtml()}
      </div>`;
    bind();
  }

  async function changeMonth(delta) {
    setMonth(addMonths(data.month, delta));
    desiredPending = false;
    view.querySelector('.cal')?.classList.add('loading');
    try {
      const d = await api(`/month/${state.month}`);
      if (d.month !== state.month) return;
      data = d;
      draw();
    } catch (e) { toast(e.message, 'error'); }
  }

  function bind() {
    view.querySelector('#prev').addEventListener('click', () => changeMonth(-1));
    view.querySelector('#next').addEventListener('click', () => changeMonth(1));
    view.querySelectorAll('.cell[data-day]').forEach(c => c.addEventListener('click', () => openDaySheet(Number(c.dataset.day))));
    if (!isAdmin) {
      view.querySelectorAll('[data-step]').forEach(b => b.addEventListener('click', () => {
        const selected = Object.keys(data.mine).length;
        const cur = data.desired ?? selected;
        saveDesired(Math.max(0, Math.min(31, cur + Number(b.dataset.step))));
      }));
      view.querySelector('#desired-reset')?.addEventListener('click', () => saveDesired(null));
    } else {
      const giriton = () => toast('Odeslání do Giritonu bude brzy dostupné', 'info');
      view.querySelector('#giriton').addEventListener('click', giriton);
      view.querySelector('#reorg').addEventListener('click', runReorg);
      view.querySelector('#more-actions').addEventListener('click', (e) => {
        e.stopPropagation();
        openActionsMenu(e.currentTarget, [
          ...(data.run ? [['restore', 'Spustit reorganizaci znovu', runReorg]] : []),
          ['send', 'Odeslat do Giritonu', giriton],
        ]);
      });
      view.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => { modeByMonth[data.month] = b.dataset.view; draw(); }));
      view.querySelector('#publish')?.addEventListener('click', togglePublish);
      view.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
        chartSort = b.dataset.sort;
        const y = window.scrollY; draw(); window.scrollTo(0, y);
      }));
    }
  }

  /** Po 403 (okno se mezitím zavřelo / rozpis zveřejněn) načte měsíc znovu, aby se UI zamklo. */
  async function reloadLocked(e) {
    if (e.status !== 403) return false;
    try {
      const d = await api(`/month/${data.month}`);
      if (d.month === state.month) { data = d; draw(); }
    } catch { /* toast už ukazuje původní chybu */ }
    return true;
  }

  /** Jednoduché menu akcí pod tlačítkem „⋯“ (Esc / klik mimo zavře). */
  function openActionsMenu(btn, items) {
    const host = btn.parentElement;
    const prev = host.querySelector('.menu');
    if (prev) { prev._close(); return; }
    const m = document.createElement('div');
    m.className = 'menu'; m.setAttribute('role', 'menu');
    m.innerHTML = items.map(([ic, label], i) => `<button role="menuitem" data-i="${i}">${icon(ic, 18)}${esc(label)}</button>`).join('');
    host.appendChild(m);
    btn.setAttribute('aria-expanded', 'true');
    const onDoc = (e) => { if (!m.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === 'Escape') { close(); btn.focus(); } };
    function close() { m.remove(); btn.setAttribute('aria-expanded', 'false'); document.removeEventListener('click', onDoc, true); document.removeEventListener('keydown', onKey); }
    m._close = close;
    setTimeout(() => document.addEventListener('click', onDoc, true));
    document.addEventListener('keydown', onKey);
    m.querySelectorAll('[data-i]').forEach(b => b.addEventListener('click', () => { close(); items[Number(b.dataset.i)][2](); }));
    m.querySelector('button').focus();
  }

  let desiredTimer = null, desiredSeq = 0, desiredPending = false;
  let savedDesired = null; // poslední hodnota potvrzená serverem
  function saveDesired(v) {
    if (!desiredPending) savedDesired = data.desired; // data odpovídají serveru
    desiredPending = true;
    data.desired = v; draw();
    clearTimeout(desiredTimer);
    const seq = ++desiredSeq;
    const month = data.month;
    desiredTimer = setTimeout(async () => {
      desiredTimer = null;
      try {
        const d = await api('/my/desired', { method: 'PUT', body: { month, count: v } });
        if (d.month === month) savedDesired = d.desired;
        if (seq === desiredSeq && d.month === data.month) { desiredPending = false; data = d; draw(); toast('Uloženo', 'success', 1400); }
      } catch (e) {
        toast(e.message, 'error');
        if (seq !== desiredSeq || month !== data.month) return;
        desiredPending = false;
        // neuloženou hodnotu vrátit zpět; při 403 navíc načíst stav (zamkne krokovač)
        data.desired = savedDesired; draw();
        await reloadLocked(e);
      }
    }, 450);
  }

  async function runReorg() {
    if (!Object.keys(data.caps).length) { toast('Pro tento měsíc nejsou vygenerované garance', 'error'); return; }
    if (data.run) {
      const ok = await confirmDialog({ title: 'Spustit reorganizaci znovu?', text: 'Současný výsledek včetně ručních úprav bude přepsán a zveřejnění zrušeno.', ok: 'Přepsat výsledek', danger: true });
      if (!ok) return;
    }
    const ov = loaderOverlay('Probíhá reorganizace', 'Počítám nejlepší rozložení směn podle garancí, férovosti a downgradů…');
    const t0 = Date.now();
    try {
      const d = await api(`/admin/reorg/${data.month}`, { method: 'POST' });
      const rest = 1100 - (Date.now() - t0);
      if (rest > 0) await sleep(rest);
      data = d; modeByMonth[data.month] = 'reorg';
      ov.close(); draw();
      toast(`Hotovo – pokrytí ${Math.round(d.stats.coverage * 100)} %`, 'success');
    } catch (e) { ov.close(); toast(e.message, 'error'); }
  }

  async function togglePublish() {
    const pub = !data.run.published;
    if (!pub) {
      const ok = await confirmDialog({ title: 'Skrýt rozpis kurýrům?', text: 'Kurýři přestanou vidět přidělené směny.', ok: 'Skrýt' });
      if (!ok) return;
    }
    try {
      data = await api(`/admin/reorg/${data.month}/publish`, { method: 'POST', body: { published: pub } });
      draw();
      toast(pub ? 'Rozpis zveřejněn kurýrům' : 'Rozpis skryt', 'success');
    } catch (e) { toast(e.message, 'error'); }
  }

  /* ---------- detail dne ---------- */
  // stejné barvy jako kalendář: zelená = plné, oranžová = chybí lidi, šedá = převis
  const covClass = (n, c) => (n > c ? 'over' : n === c ? 'full' : 'under');

  function openDaySheet(day) {
    const title = dayTitle(data.month, day, data.firstWeekday);
    const s = sheet({ title: esc(title), subtitle: '', body: '' });
    const refresh = () => {
      const tmap = typeById();
      if (!isAdmin) s.body.innerHTML = courierDayBody(day, tmap);
      else if (isReorg()) s.body.innerHTML = adminReorgDayBody(day, tmap);
      else s.body.innerHTML = adminOrigDayBody(day, tmap);
      const sub = s.el.querySelector('.sheet-sub') || (() => { const p = document.createElement('p'); p.className = 'sheet-sub'; s.el.querySelector('.sheet-head > div').appendChild(p); return p; })();
      const capT = sum(data.caps[day]);
      let subTxt = capT ? `Garance celkem: ${capT}` : 'Žádné vypsané směny';
      if (isAdmin && capT) {
        // stejné číslo jako v buňce kalendáře: Σ min(obsazeno, garance)
        const row = (isReorg() ? assignedByDay() : prefsByDay())[day] || {};
        let covered = 0;
        for (const [t, c] of Object.entries(data.caps[day])) covered += Math.min((row[t] || []).length, c);
        subTxt += ` · pokryto ${covered} z ${capT}`;
      }
      sub.textContent = subTxt;
      bindDay(day, s, refresh);
    };
    refresh();
  }

  function courierDayBody(day, tmap) {
    const caps = data.caps[day] || {};
    const counts = data.prefCounts[day] || {};
    const mine = data.mine[day];
    const open = canEdit();
    const tids = Object.keys(caps).map(Number).map(id => tmap.get(id)).filter(Boolean).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
    const asg = data.published ? tmap.get(data.assigned[day]) : null;
    let html = '';
    const mineT = tmap.get(mine);
    if (data.published) {
      // po zveřejnění: jen přidělená směna a tvá volba; obsazenost směn je sbalená níže
      const down = asg && mineT && asg.k < mineT.k;
      html += asg
        ? `<div class="result-banner ${kClass(asg.k)}">${icon('check', 20)}<div><b>Přidělená směna: ${esc(asg.label)}</b>${mineT ? `<span>${mineT.id !== asg.id ? `${down ? '↓ ' : ''}Změna – tvá volba byla ${esc(mineT.label)}` : `Tvá volba: ${esc(mineT.label)}`}</span>` : ''}</div></div>`
        : `<div class="result-banner neutral">${icon('info', 20)}<div><b>${mine ? 'Tento den ti směna nebyla přidělena' : 'Tento den nemáš směnu'}</b>${mineT ? `<span>Tvá volba: ${esc(mineT.label)}</span>` : ''}</div></div>`;
    }
    if (!tids.length) return html + `<div class="empty-sm">${icon('calendar', 28)}<p>Na tento den nejsou vypsané žádné směny.</p></div>`;
    if (!open) html += `<p class="muted small sheet-note lock-note">${icon('lock', 14)} ${data.published ? 'Rozpis je zveřejněn – volba je uzavřena.' : `Volba je ${data.status.state === 'notyet' ? 'zatím neotevřená' : 'uzavřená'} – jen ke čtení.`}</p>`;
    if (data.published) html += `<details class="day-more"><summary>Obsazenost směn tohoto dne</summary>`;
    html += `<div class="options" role="radiogroup" aria-label="Preferovaná směna">`;
    for (const t of tids) {
      const c = caps[t.id] || 0;
      const n = counts[t.id] || 0;
      const sel = mine === t.id;
      const over = n - c;
      const pct = Math.min(100, c ? (n / c) * 100 : 100);
      html += `
        <button class="option ${sel ? 'selected' : ''} ${kClass(t.k)}" role="radio" aria-checked="${sel}" data-pick="${t.id}" ${open ? '' : 'disabled'}>
          <span class="opt-k">${t.k}K</span>
          <span class="opt-main">
            <span class="opt-title">${esc(t.label)}</span>
            <span class="opt-sub">Zvoleno ${n} / ${c} ${plural(c, 'místo', 'místa', 'míst')}${over > 0 ? ` · <span class="over">převis +${over}</span>` : ''}</span>
            <span class="opt-bar ${covClass(n, c)}"><span style="width:${pct}%"></span></span>
          </span>
          <span class="opt-radio" aria-hidden="true">${sel ? icon('check', 16) : ''}</span>
        </button>`;
    }
    html += `
        <button class="option none ${!mine ? 'selected' : ''}" role="radio" aria-checked="${!mine}" data-pick="" ${open ? '' : 'disabled'}>
          <span class="opt-k">–</span>
          <span class="opt-main"><span class="opt-title">Nechci jezdit</span><span class="opt-sub">Tento den bez směny</span></span>
          <span class="opt-radio" aria-hidden="true">${!mine ? icon('check', 16) : ''}</span>
        </button>
      </div>
      ${data.published ? '</details>' : ''}
      ${open ? '<p class="muted small sheet-note">Volba je jen preference – víc kurýrů může zvolit stejnou směnu. Při převisu rozhodne reorganizace.</p>' : ''}`;
    return html;
  }

  function adminOrigDayBody(day, tmap) {
    const caps = data.caps[day] || {};
    const p = prefsByDay()[day] || {};
    const names = new Map(data.couriers.map(c => [c.id, c.name]));
    const tids = [...new Set([...Object.keys(caps), ...Object.keys(p)].map(Number))].map(id => tmap.get(id)).filter(Boolean).sort((a, b) => a.k - b.k || a.startMin - b.startMin);
    if (!tids.length) return `<div class="empty-sm">${icon('calendar', 28)}<p>Na tento den nejsou vypsané směny ani preference.</p></div>`;
    return `<div class="type-list-head"><span>Směna</span><span>zvoleno / garance</span></div><div class="type-list">${tids.map(t => {
      const list = (p[t.id] || []).map(id => names.get(id) || `#${id}`).sort((a, b) => a.localeCompare(b, 'cs'));
      const c = caps[t.id] || 0;
      return `<section class="type-block ${kClass(t.k)}">
        <header><span class="chip ${kClass(t.k)}">${esc(t.label)}</span><span class="tb-count ${covClass(list.length, c)}">${list.length} / ${c}</span></header>
        ${list.length ? `<ul class="people">${list.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '<p class="muted small">Nikdo nezvolil</p>'}
      </section>`;
    }).join('')}</div>`;
  }

  function adminReorgDayBody(day, tmap) {
    const caps = data.caps[day] || {};
    const a = assignedByDay()[day] || {};
    const names = new Map(data.couriers.map(c => [c.id, c.name]));
    const prefOf = new Map((data.prefs || []).filter(x => x.day === day).map(x => [x.courierId, x.typeId]));
    const manual = new Set((data.assignments || []).filter(x => x.day === day && x.manual).map(x => x.courierId));
    const assigned = new Set(Object.values(a).flat());
    const tids = [...new Set([...Object.keys(caps), ...Object.keys(a)].map(Number))].map(id => tmap.get(id)).filter(Boolean).sort((x, y) => x.k - y.k || x.startMin - y.startMin);
    let html = `<div class="type-list-head"><span>Směna</span><span>přiděleno / garance</span></div><div class="type-list">`;
    for (const t of tids) {
      const list = (a[t.id] || []).map(id => ({ id, name: names.get(id) || `#${id}` })).sort((x, y) => x.name.localeCompare(y.name, 'cs'));
      const c = caps[t.id] || 0;
      html += `<section class="type-block ${kClass(t.k)}">
        <header><span class="chip ${kClass(t.k)}">${esc(t.label)}</span><span class="tb-count ${covClass(list.length, c)}">${list.length} / ${c}</span></header>
        ${list.length ? `<ul class="people editable">${list.map(p => {
          const pt = tmap.get(prefOf.get(p.id));
          const dg = pt && pt.k > t.k, ch = pt && !dg && pt.id !== t.id;
          return `<li><span class="pname">${esc(p.name)}</span>
            ${dg ? `<span class="tag tag-warn" title="Downgrade">${icon('arrowDown', 12)}chtěl(a) ${esc(pt.label)}</span>` : ''}
            ${ch ? `<span class="tag" title="Změna času">chtěl(a) ${esc(pt.label)}</span>` : ''}
            ${!pt ? `<span class="tag">bez preference</span>` : ''}
            ${manual.has(p.id) ? `<span class="tag tag-blue">ručně</span>` : ''}
            <button class="icon-btn sm danger" data-remove="${p.id}" aria-label="Odebrat ${esc(p.name)}">${icon('close', 16)}</button></li>`;
        }).join('')}</ul>` : '<p class="muted small">Nikdo nepřidělen</p>'}
      </section>`;
    }
    html += `</div>`;
    // nepřidělení s preferencí
    const unassigned = [...prefOf.entries()].filter(([cid]) => !assigned.has(cid)).map(([cid, tid]) => ({ id: cid, name: names.get(cid) || `#${cid}`, pref: tmap.get(tid) })).sort((x, y) => x.name.localeCompare(y.name, 'cs'));
    const others = data.couriers.filter(c => c.active && !assigned.has(c.id) && !prefOf.has(c.id)).sort((x, y) => x.name.localeCompare(y.name, 'cs'));
    // proč kurýr směnu nedostal: splněný kýžený počet, nebo plno ve všech přípustných směnách (stejné nebo nižší K)
    const perC = new Map((data.stats?.perCourier || []).map(p => [p.courierId, p]));
    const reasonTag = (u) => {
      const pc = perC.get(u.id);
      if (pc && pc.target > 0 && pc.assigned >= pc.target) return `<span class="reason" title="Kurýr má tolik směn, kolik chtěl">Dosažen kýžený počet ${pc.assigned}/${pc.target}</span>`;
      const free = Object.keys(caps).map(Number).filter(tid => { const t = tmap.get(tid); return t && u.pref && t.k <= u.pref.k && (a[tid] || []).length < caps[tid]; });
      if (!free.length) return `<span class="reason" title="Směny stejného nebo nižšího K jsou plně obsazené">Plno ve směnách stejného nebo nižšího K</span>`;
      return `<span class="reason warn">Volné místo: ${esc(free.map(t => tmap.get(t).label).join(', '))}</span>`;
    };
    const typeOpts = Object.keys(caps).map(Number).map(id => tmap.get(id)).filter(Boolean).sort((x, y) => x.k - y.k || x.startMin - y.startMin);
    // výchozí směna pro přidání = první, které ještě chybí lidi (ne plně obsazená)
    const defType = (typeOpts.find(t => (a[t.id] || []).length < caps[t.id]) || typeOpts[0])?.id;
    html += `<section class="add-block">
      <h3>Nepřidělení s preferencí <span class="count">${unassigned.length}</span></h3>
      ${unassigned.length ? `<ul class="people editable">${unassigned.map(u => `<li class="unasg"><span class="pname">${esc(u.name)}</span><span class="chip sm ${kClass(u.pref?.k || 2)}">${esc(u.pref?.label || '')}</span>${reasonTag(u)}</li>`).join('')}</ul>` : '<p class="muted small">Všichni se svou preferencí mají směnu.</p>'}
      ${typeOpts.length ? `
      <h3>Přidat kurýra ke směně</h3>
      <div class="add-form">
        <select id="add-courier" aria-label="Kurýr">
          <option value="">Vyberte kurýra…</option>
          ${unassigned.length ? `<optgroup label="S preferencí na tento den">${unassigned.map(u => `<option value="${u.id}" data-pref="${u.pref?.id || ''}">${esc(u.name)} (${esc(u.pref?.label || '')})</option>`).join('')}</optgroup>` : ''}
          ${others.length ? `<optgroup label="Ostatní aktivní">${others.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</optgroup>` : ''}
        </select>
        <select id="add-type" aria-label="Směna">${typeOpts.map(t => { const h = (a[t.id] || []).length; return `<option value="${t.id}" ${t.id === defType ? 'selected' : ''}>${esc(t.label)} (${h}/${caps[t.id]})</option>`; }).join('')}</select>
        <button class="btn btn-primary" id="add-btn">${icon('plus', 18)}Přidat</button>
      </div>` : ''}
    </section>`;
    return html;
  }

  function bindDay(day, s, refresh) {
    s.body.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', async () => {
      const tid = b.dataset.pick ? Number(b.dataset.pick) : null;
      if ((data.mine[day] ?? null) === tid) return;
      s.body.querySelectorAll('[data-pick]').forEach(x => { x.classList.toggle('selected', x === b); x.setAttribute('aria-checked', x === b); });
      try {
        const d = await api('/my/pref', { method: 'PUT', body: { month: data.month, day, shiftTypeId: tid } });
        data = d; draw(); refresh();
        toast(tid ? 'Směna zvolena' : 'Volba zrušena', 'success', 1400);
      } catch (e) {
        toast(e.message, 'error');
        if (await reloadLocked(e)) { if (s.el.isConnected) refresh(); } else refresh();
      }
    }));
    s.body.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        data = await api(`/admin/assignments/${data.month}`, { method: 'PUT', body: { day, courierId: Number(b.dataset.remove), shiftTypeId: null } });
        draw(); refresh(); toast('Kurýr odebrán ze směny', 'success', 1600);
      } catch (e) { toast(e.message, 'error'); b.disabled = false; }
    }));
    const sel = s.body.querySelector('#add-courier');
    sel?.addEventListener('change', () => {
      const pref = sel.selectedOptions[0]?.dataset.pref;
      const tsel = s.body.querySelector('#add-type');
      if (pref && tsel.querySelector(`option[value="${pref}"]`)) tsel.value = pref;
    });
    s.body.querySelector('#add-btn')?.addEventListener('click', async () => {
      const cid = Number(sel.value), tid = Number(s.body.querySelector('#add-type').value);
      if (!cid) { toast('Vyberte kurýra', 'error'); sel.focus(); return; }
      const tmap = typeById();
      const prefT = tmap.get((data.prefs || []).find(p => p.day === day && p.courierId === cid)?.typeId);
      if (prefT && tmap.get(tid).k > prefT.k) {
        const ok = await confirmDialog({ title: 'Upgrade směny', text: `Kurýr chtěl ${esc(prefT.label)}. Opravdu přidělit vyšší počet kol?`, ok: 'Přidělit' });
        if (!ok) return;
      }
      const cap = (data.caps[day] || {})[tid] || 0;
      const have = (assignedByDay()[day] || {})[tid]?.length || 0;
      if (have + 1 > cap) {
        const ok = await confirmDialog({
          title: 'Překročit garanci?',
          text: `Směna ${esc(tmap.get(tid).label)} je už plně obsazená (${have} / ${cap}). Po přidání bude obsazenost ${have + 1} / ${cap}, tedy nad garanci.`,
          ok: 'Přesto přidat', danger: true,
        });
        if (!ok) return;
      }
      try {
        data = await api(`/admin/assignments/${data.month}`, { method: 'PUT', body: { day, courierId: cid, shiftTypeId: tid } });
        draw(); refresh(); toast('Kurýr přidán ke směně', 'success', 1600);
      } catch (e) { toast(e.message, 'error'); }
    });
  }

  draw();
}

function niceTicks(max) {
  const steps = [1, 2, 5, 10, 20, 50];
  let step = steps.find(s => max / s <= 6) || 50;
  const top = Math.ceil(max / step) * step;
  const out = [];
  for (let v = 0; v <= top; v += step) out.push(v);
  return out;
}
