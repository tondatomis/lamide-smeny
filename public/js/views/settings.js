import { icon } from '../icons.js';
import { api, esc, toast, monthTitle, addMonths, fmtDate } from '../ui.js';

export async function renderSettings(view, state) {
  let s = await api('/admin/settings');
  const curMonth = s.today.slice(0, 7);
  let selected = addMonths(curMonth, 1); // výchozí: příští měsíc

  /** Automatické otevření (stejně jako server): plánování měsíce M je otevřené 1.–7. dne měsíce M−1. */
  function autoStatus(m) {
    const prev = addMonths(m, -1);
    const opensOn = `${prev}-01`, closesOn = `${prev}-07`;
    if (s.today < opensOn) return { open: false, text: `Automaticky se otevře ${fmtDate(opensOn)} a uzamkne po ${fmtDate(closesOn)}.` };
    if (s.today <= closesOn) return { open: true, text: `Automaticky otevřené do ${fmtDate(closesOn)} včetně.` };
    return { open: false, text: `Automaticky bylo otevřené do ${fmtDate(closesOn)}.` };
  }

  function monthOptions() {
    const months = Array.from({ length: 14 }, (_, i) => addMonths(curMonth, i - 1));
    for (const m of s.overrides) if (!months.includes(m)) months.push(m);
    if (!months.includes(selected)) months.push(selected);
    return months.sort().map(m => `<option value="${m}" ${m === selected ? 'selected' : ''}>${monthTitle(m)}${m === curMonth ? ' (tento měsíc)' : ''}${s.overrides.includes(m) ? ' – ručně otevřeno' : ''}</option>`).join('');
  }

  function statusHtml() {
    const m = selected;
    const auto = autoStatus(m);
    const ov = s.overrides.includes(m);
    const open = ov || auto.open;
    return `
      <div class="lock-status ${open ? 'is-open' : 'is-locked'}" role="status">
        <span class="avatar ${open ? 'green' : 'gray'}" aria-hidden="true">${icon(open ? 'unlock' : 'lock', 20)}</span>
        <div class="list-main">
          <span class="lock-title">${open ? 'Plánování je otevřené' : 'Plánování je uzamčené'}</span>
          <span class="lock-sub">${ov ? '<b class="ov-on">Ručně otevřeno.</b> ' : ''}${esc(auto.text)}</span>
        </div>
      </div>
      <label class="lock-toggle">
        <span class="list-main">
          <span class="lock-title">Ručně otevřít plánování</span>
          <span class="lock-sub">Kurýři mohou plánovat ${esc(monthTitle(m).toLowerCase())} bez ohledu na datum.</span>
        </span>
        <span class="switch"><input type="checkbox" id="ov-toggle" ${ov ? 'checked' : ''} aria-label="Ručně otevřít plánování pro ${esc(monthTitle(m).toLowerCase())}"><span></span></span>
      </label>`;
  }

  function draw() {
    view.innerHTML = `
      <div class="page narrow">
        <div class="page-head"><div><h1>Nastavení</h1><p class="muted">Uzamčení plánování a účet administrátora</p></div></div>

        <section class="card section">
          <div class="section-head"><div><h2>Uzamčení plánování</h2>
            <p class="muted small">Kurýři plánují směny na příští měsíc vždy od 1. do 7. dne. Potom se plánování uzamkne. Pro výjimku ho můžete u vybraného měsíce otevřít ručně.</p></div></div>
          <label class="field month-field"><span>Měsíc</span><select id="lock-month">${monthOptions()}</select></label>
          <div id="lock-status" class="lock-box">${statusHtml()}</div>
        </section>

        <section class="card section">
          <div class="section-head"><div><h2>Změna hesla</h2><p class="muted small">Přihlášen jako <b>${esc(state.user.name)}</b>. Nové heslo musí mít alespoň 8 znaků.</p></div></div>
          <form id="pw-form" class="stack">
            <label class="field"><span>Současné heslo</span><input type="password" name="current" autocomplete="current-password" required></label>
            <label class="field"><span>Nové heslo</span><input type="password" name="next" autocomplete="new-password" minlength="8" required></label>
            <label class="field"><span>Nové heslo znovu</span><input type="password" name="again" autocomplete="new-password" minlength="8" required></label>
            <p class="form-error" id="pw-err" role="alert"></p>
            <div><button class="btn btn-primary" type="submit">${icon('lock', 18)}Změnit heslo</button></div>
          </form>
        </section>
      </div>`;
    bind();
  }

  async function setOverride(month, open) {
    try {
      const r = await api('/admin/settings/override', { method: 'PUT', body: { month, open } });
      s.overrides = r.overrides;
      toast(open ? `Plánování na ${monthTitle(month).toLowerCase()} ručně otevřeno` : `Ruční otevření pro ${monthTitle(month).toLowerCase()} zrušeno`, 'success');
    } catch (e) { toast(e.message, 'error'); }
    redrawLock();
  }

  function redrawLock() {
    view.querySelector('#lock-month').innerHTML = monthOptions();
    view.querySelector('#lock-status').innerHTML = statusHtml();
    view.querySelector('#ov-toggle').addEventListener('change', (e) => setOverride(selected, e.target.checked));
  }

  function bind() {
    view.querySelector('#lock-month').addEventListener('change', (e) => { selected = e.target.value; redrawLock(); });
    view.querySelector('#ov-toggle').addEventListener('change', (e) => setOverride(selected, e.target.checked));
    view.querySelector('#pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      const err = view.querySelector('#pw-err');
      err.textContent = '';
      if (fd.next.length < 8) { err.textContent = 'Nové heslo musí mít alespoň 8 znaků.'; return; }
      if (fd.next !== fd.again) { err.textContent = 'Hesla se neshodují.'; return; }
      try {
        await api('/admin/password', { method: 'POST', body: { current: fd.current, next: fd.next } });
        e.target.reset();
        toast('Heslo změněno', 'success');
      } catch (ex) { err.textContent = ex.message; }
    });
  }

  draw();
}
