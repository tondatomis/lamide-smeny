import { icon } from '../icons.js';
import { api, esc, toast, monthTitle, addMonths } from '../ui.js';

export async function renderSettings(view, state) {
  let s = await api('/admin/settings');
  const curMonth = s.today.slice(0, 7);

  function draw() {
    const options = Array.from({ length: 16 }, (_, i) => addMonths(curMonth, i - 3));
    const selectable = options.filter(m => !s.overrides.includes(m));
    // předvybrat navrhovaný měsíc jen pokud ještě není otevřený, jinak první volitelný
    const want = state.month || addMonths(curMonth, 1);
    const suggest = selectable.includes(want) ? want
      : (selectable.find(m => m >= addMonths(curMonth, 1)) || selectable[0] || '');
    view.innerHTML = `
      <div class="page narrow">
        <div class="page-head"><div><h1>Nastavení</h1><p class="muted">Okno volby a účet administrátora</p></div></div>

        <section class="card section">
          <div class="section-head"><div><h2>Ruční otevření volby</h2>
            <p class="muted small">Standardně je měsíc M+1 otevřen k volbě od 1. do 7. dne měsíce M. Zde ho lze otevřít ručně bez ohledu na datum (testování, výjimky).</p></div></div>
          <form class="inline-form" id="ov-form">
            <label class="field compact"><span>Měsíc k otevření</span><select name="month" ${selectable.length ? '' : 'disabled'}>${options.map(m => `<option value="${m}" ${m === suggest ? 'selected' : ''} ${s.overrides.includes(m) ? 'disabled' : ''}>${monthTitle(m)}${s.overrides.includes(m) ? ' (už otevřeno)' : ''}</option>`).join('')}</select></label>
            <button class="btn btn-primary" type="submit" id="ov-btn" ${selectable.length ? '' : 'disabled'}>${icon('unlock', 18)}<span>${suggest ? `Otevřít volbu – ${esc(monthTitle(suggest).toLowerCase())}` : 'Vše už je otevřeno'}</span></button>
          </form>
          ${s.overrides.length ? `<ul class="list">${s.overrides.map(m => `
            <li class="list-row">
              <span class="avatar green" aria-hidden="true">${icon('unlock', 18)}</span>
              <div class="list-main"><span class="list-title">${monthTitle(m)}</span><span class="list-sub">Volba otevřena ručně</span></div>
              <label class="switch" title="Zavřít ruční otevření"><input type="checkbox" checked data-ov="${m}" aria-label="Ručně otevřít volbu pro ${monthTitle(m)}"><span></span></label>
            </li>`).join('')}</ul>` : `<p class="muted small">${icon('info', 14)} Žádný měsíc není ručně otevřen.</p>`}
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
      toast(open ? `Volba pro ${monthTitle(month).toLowerCase()} otevřena` : `Ruční otevření ${monthTitle(month).toLowerCase()} zrušeno`, 'success');
      draw();
    } catch (e) { toast(e.message, 'error'); }
  }

  function bind() {
    view.querySelector('#ov-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const m = new FormData(e.target).get('month');
      if (!/^\d{4}-\d{2}$/.test(m)) { toast('Vyberte měsíc', 'error'); return; }
      setOverride(m, true);
    });
    const sel = view.querySelector('#ov-form select');
    sel.addEventListener('change', () => {
      view.querySelector('#ov-btn span').textContent = `Otevřít volbu – ${monthTitle(sel.value).toLowerCase()}`;
    });
    view.querySelectorAll('[data-ov]').forEach(c => c.addEventListener('change', () => setOverride(c.dataset.ov, c.checked)));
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
