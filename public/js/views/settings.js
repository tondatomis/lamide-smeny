import { icon } from '../icons.js';
import { api, esc, toast, monthTitle, addMonths, fmtDate } from '../ui.js';

export async function renderSettings(view, state) {
  let s = await api('/admin/settings');
  const curMonth = s.today.slice(0, 7);

  /** Automatické okno volby (stejně jako server): měsíc M je otevřen 1.–7. dne měsíce M−1. */
  function autoStatus(m) {
    const prev = addMonths(m, -1);
    const opensOn = `${prev}-01`, closesOn = `${prev}-07`;
    if (s.today < opensOn) return { open: false, text: `Automaticky se otevře ${fmtDate(opensOn)}` };
    if (s.today <= closesOn) return { open: true, text: `Automaticky otevřeno do ${fmtDate(closesOn)}` };
    return { open: false, text: `Automatické okno skončilo ${fmtDate(closesOn)}` };
  }

  function draw() {
    const months = Array.from({ length: 8 }, (_, i) => addMonths(curMonth, i - 1));
    for (const m of s.overrides) if (!months.includes(m)) months.push(m);
    months.sort();
    view.innerHTML = `
      <div class="page narrow">
        <div class="page-head"><div><h1>Nastavení</h1><p class="muted">Okno volby a účet administrátora</p></div></div>

        <section class="card section">
          <div class="section-head"><div><h2>Okno volby</h2>
            <p class="muted small">Standardně je měsíc M+1 otevřen k volbě od 1. do 7. dne měsíce M. Přepínačem ho lze otevřít ručně bez ohledu na datum (testování, výjimky).</p></div></div>
          <ul class="list month-list">${months.map(m => {
            const auto = autoStatus(m);
            const ov = s.overrides.includes(m);
            const open = ov || auto.open;
            return `
            <li class="list-row ${m === curMonth ? 'current' : ''}">
              <span class="avatar ${open ? 'green' : 'gray'}" aria-hidden="true">${icon(open ? 'unlock' : 'lock', 18)}</span>
              <div class="list-main">
                <span class="list-title">${monthTitle(m)}${m === curMonth ? ' <span class="tag">tento měsíc</span>' : ''}</span>
                <span class="list-sub">${ov ? '<b class="ov-on">Ručně otevřeno</b> · ' : ''}${esc(auto.text)}</span>
              </div>
              <label class="switch" title="${ov ? 'Zrušit ruční otevření' : 'Otevřít volbu ručně'}"><input type="checkbox" ${ov ? 'checked' : ''} data-ov="${m}" aria-label="Ručně otevřít volbu pro ${monthTitle(m)}"><span></span></label>
            </li>`;
          }).join('')}</ul>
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
