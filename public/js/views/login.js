import { icon, logoMark } from '../icons.js';
import { api } from '../ui.js';

export function renderLogin(root, onLogin) {
  let mode = localStorage.getItem('loginMode') === 'admin' ? 'admin' : 'courier';
  root.innerHTML = `
    <div class="login-page">
      <div class="login-top"><button class="icon-btn" data-theme-toggle></button></div>
      <div class="login-card card">
        <div class="login-logo">${logoMark(56)}</div>
        <h1>LAMIDE Směny</h1>
        <p class="muted center">Plánování směn kurýrů</p>
        <div class="segmented login-seg" role="tablist" aria-label="Typ přihlášení">
          <button role="tab" data-mode="courier">Kurýr</button>
          <button role="tab" data-mode="admin">Administrátor</button>
        </div>
        <form id="login-form" novalidate>
          <div id="fields"></div>
          <p class="form-error" id="err" role="alert"></p>
          <button class="btn btn-primary btn-block btn-lg" type="submit" id="submit">Přihlásit se</button>
        </form>
      </div>
      <p class="login-foot muted">© LAMIDE · pro rohlik.cz</p>
    </div>`;
  const fields = root.querySelector('#fields');
  const err = root.querySelector('#err');
  const paint = () => {
    root.querySelectorAll('[data-mode]').forEach(b => { const on = b.dataset.mode === mode; b.classList.toggle('active', on); b.setAttribute('aria-selected', on); });
    err.textContent = '';
    fields.innerHTML = mode === 'courier' ? `
      <label class="field"><span>Jméno</span><input name="name" autocomplete="name" required placeholder="Jan Novák"></label>
      <label class="field"><span>ID kurýra</span><input name="code" type="text" inputmode="numeric" pattern="\\d{5}" maxlength="5" autocomplete="one-time-code" required placeholder="např. 12345"></label>
    ` : `
      <label class="field"><span>Uživatelské jméno</span><input name="username" autocomplete="username" required></label>
      <label class="field"><span>Heslo</span>
        <div class="input-wrap"><input name="password" type="password" autocomplete="current-password" required>
        <button type="button" class="input-icon" id="pw-eye" aria-label="Zobrazit heslo">${icon('eye', 18)}</button></div>
      </label>`;
    const eye = root.querySelector('#pw-eye');
    eye?.addEventListener('click', () => {
      const inp = root.querySelector('[name=password]');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      eye.innerHTML = icon(show ? 'eyeOff' : 'eye', 18);
      eye.setAttribute('aria-label', show ? 'Skrýt heslo' : 'Zobrazit heslo');
    });
    fields.querySelectorAll('input').forEach(i => i.addEventListener('input', () => { i.classList.remove('invalid'); i.removeAttribute('aria-invalid'); }));
    fields.querySelector('input')?.focus();
  };
  // chybový stav: červeně orámovat prázdná (nebo neplatná) pole, fokus na první z nich
  const markInvalid = (names) => {
    let first = null;
    for (const n of names) {
      const i = root.querySelector(`[name=${n}]`);
      if (!i) continue;
      i.classList.add('invalid'); i.setAttribute('aria-invalid', 'true');
      first ||= i;
    }
    first?.focus();
  };
  root.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; localStorage.setItem('loginMode', mode); paint(); }));
  paint();
  root.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    if (mode === 'courier' && (!fd.name?.trim() || !/^\d{5}$/.test(fd.code || ''))) {
      err.textContent = 'Vyplňte jméno a 5místné ID.';
      markInvalid([!fd.name?.trim() && 'name', !/^\d{5}$/.test(fd.code || '') && 'code'].filter(Boolean));
      return;
    }
    if (mode === 'admin' && (!fd.username?.trim() || !fd.password)) {
      err.textContent = 'Vyplňte jméno a heslo.';
      markInvalid([!fd.username?.trim() && 'username', !fd.password && 'password'].filter(Boolean));
      return;
    }
    const btn = root.querySelector('#submit');
    btn.disabled = true; btn.innerHTML = '<span class="spinner sm"></span> Přihlašuji…';
    try {
      const r = await api('/login', { method: 'POST', body: { type: mode, ...fd } });
      onLogin(r.user);
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false; btn.textContent = 'Přihlásit se';
    }
  });
}
