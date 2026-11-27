const $ = (s, el = document) => el.querySelector(s);

// Il DOM si costruisce con textContent: nomi e messaggi d'errore non vengono mai interpretati come HTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

function iconEl(service) {
  const d = h('div', { class: 'ic' });
  d.innerHTML = ICONS[service] || ''; // SVG statici definiti in icons.js
  return d;
}

const fmtBytes = (n) => {
  if (n == null) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${i ? n.toFixed(n < 10 ? 2 : 1) : n} ${u[i]}`;
};

let services = [];
let svcById = {};
let conns = [];
let selected = null; // id connessione selezionata
let view = { type: 'grid' }; // grid | new | conn
let mountBase = '~/CloudMounts';
let platform = 'darwin';
let winfsp = true;
let usedDrives = [];
const isWin = () => platform === 'win32';
const FILES = () => (isWin() ? 'Esplora file' : 'Finder');
const where = (mp) => (isWin() ? `Unità ${mp}` : mp.replace(/^\/Users\/[^/]+/, '~'));
const quotaCache = {};

// ------------------------------------------------------------ lista
function renderList() {
  const list = $('#connList');
  list.replaceChildren(
    ...conns.map((c) =>
      h('li', { class: 'conn' + (c.id === selected ? ' sel' : ''), title: c.status.state === 'mounted' ? c.mountpoint : '', onclick: () => select(c.id), ondblclick: () => c.status.state === 'mounted' ? api.open(c.id) : api.mount(c.id) },
        iconEl(c.service),
        h('div', { class: 'txt' }, h('div', { class: 'nm' }, c.name), h('div', { class: 'ty' }, c.description || svcById[c.service].label)),
        c.status.state !== 'idle' ? h('span', { class: `dot ${c.status.state}` }) : null
      )
    )
  );
  $('#delBtn').disabled = !selected;
}

function select(id) {
  selected = id;
  view = id ? { type: 'conn', id } : { type: 'grid' };
  renderList();
  renderPanel();
}

$('#addBtn').addEventListener('click', () => select(null));
$('#delBtn').addEventListener('click', async () => {
  if (!selected) return;
  await api.remove(selected);
});
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if ((e.key === 'Backspace' || e.key === 'Delete') && selected) $('#delBtn').click();
});

// ------------------------------------------------------------ pannello destro
function renderPanel() {
  const panel = $('#panel');
  if (!winfsp) return panel.replaceChildren(winfspView());
  if (view.type === 'grid') return panel.replaceChildren(gridView());
  if (view.type === 'new') return panel.replaceChildren(formView(svcById[view.service], null));
  const c = conns.find((x) => x.id === view.id);
  if (!c) return select(null);
  panel.replaceChildren(connView(c));
}

// Windows: WinFsp è necessario per montare i dischi
function winfspView() {
  const btn = h('button', { class: 'btn primary', onclick: install }, 'Installa WinFsp');
  const msg = h('div', { class: 'error-msg' });
  async function install() {
    btn.disabled = true;
    btn.textContent = 'Installazione in corso…';
    msg.textContent = '';
    const r = await api.installWinfsp();
    if (r.ok) {
      winfsp = true;
      renderPanel();
    } else {
      btn.disabled = false;
      btn.textContent = 'Riprova';
      msg.textContent = 'Installazione non completata. Se Windows ha chiesto la conferma di amministratore, rispondi "Sì".';
    }
  }
  return h('div', { class: 'detail' },
    h('div', { class: 'head' }, iconEl('ftp'), h('div', {}, h('h1', {}, 'Un ultimo passaggio'), h('div', { class: 'sub' }, 'Serve il componente WinFsp'))),
    h('p', {}, 'Per far comparire i cloud come dischi in Esplora file, Windows ha bisogno di WinFsp: un componente gratuito e open source, lo stesso usato da rclone e da molte app simili. È incluso in DriveDock e si installa una volta sola.'),
    h('p', { class: 'sub' }, 'Windows chiederà la conferma di amministratore.'),
    msg,
    h('div', { class: 'foot' }, h('span', { class: 'spacer' }), btn)
  );
}

function gridView() {
  const g = h('div', { class: 'grid' });
  let lastGroup = null;
  for (const s of services) {
    if (lastGroup !== null && s.group !== lastGroup) g.append(h('div', { class: 'gap' }));
    lastGroup = s.group;
    g.append(h('button', { class: 'tile', onclick: () => { selected = null; view = { type: 'new', service: s.id }; renderList(); renderPanel(); } }, iconEl(s.id), s.label));
  }
  const wrap = h('div', {}, g);
  if (!conns.length) {
    wrap.append(h('p', { class: 'empty-hint' }, isWin()
      ? 'Scegli un servizio per creare la prima connessione. I dischi compaiono in Esplora file con una lettera di unità e il nome che scegli.'
      : `Scegli un servizio per creare la prima connessione. I dischi vengono montati in ${mountBase} e compaiono nel Finder.`));
  }
  return wrap;
}

// ------------------------------------------------------------ dettaglio connessione
function connView(c) {
  const svc = svcById[c.service];
  const st = c.status;
  const wrap = h('div', { class: 'detail' });
  wrap.append(h('div', { class: 'head' }, iconEl(c.service), h('div', {}, h('h1', {}, c.name), h('div', { class: 'sub' }, `${svc.label}${c.root ? ' · /' + c.root : ''}`))));

  const labels = {
    idle: ['Non montato', isWin() ? (c.driveLetter ? `Verrà montato come unità ${c.driveLetter}:` : 'Verrà montato sulla prima lettera di unità libera') : `Verrà montato in ${where(c.mountpoint)}`],
    mounting: ['Montaggio in corso…', 'Connessione al servizio'],
    mounted: ['Montato', where(c.status.mountpoint || c.mountpoint)],
    unmounting: ['Smontaggio in corso…', st.uploads ? `Attendo il caricamento di ${st.uploads} file` : 'Chiusura del disco'],
    offline: ['In attesa del server', `${st.error || 'Server non raggiungibile'}. Il disco si monta da solo quando torna.`],
    error: ['Errore', st.error || ''],
  };
  // Token OAuth scaduto o revocato: basta rifare il login nel browser
  const expired = st.state === 'error' && svc.oauth && /invalid_grant|token expired|config reconnect/i.test(st.error || '');
  if (expired) labels.error = ['Accesso scaduto', `L'autorizzazione a ${svc.label} non è più valida. Autorizza di nuovo con il browser, poi monta.`];
  const [title, sub] = labels[st.state] || labels.idle;
  const actions = h('div', { class: 'actions' });
  if (st.state === 'mounted') {
    actions.append(
      h('button', { class: 'btn', onclick: () => api.open(c.id) }, `Apri ${isWin() ? 'in' : 'nel'} ${FILES()}`),
      h('button', { class: 'btn', onclick: () => doUnmount(c.id) }, 'Smonta')
    );
  } else if (st.state === 'offline') {
    actions.append(
      h('button', { class: 'btn', onclick: () => doMount(c.id) }, 'Riprova ora'),
      h('button', { class: 'btn', onclick: () => doUnmount(c.id) }, 'Annulla')
    );
  } else if (expired) {
    actions.append(h('button', { class: 'btn primary', onclick: (e) => doReauth(c, e.currentTarget) }, 'Autorizza di nuovo'));
  } else if (st.state === 'idle' || st.state === 'error') {
    actions.append(h('button', { class: 'btn primary', disabled: !c.authorized, onclick: () => doMount(c.id) }, 'Monta'));
  }
  const status = h('div', { class: `status ${st.state}` },
    h('div', { class: 'lbl' }, h('b', {}, st.state === 'mounted' && st.uploads ? `Montato · caricamento di ${st.uploads} file` : title), h('span', {}, sub)),
    actions
  );
  if (st.state === 'mounted') {
    const q = h('div', { class: 'quota' });
    status.append(q);
    renderQuota(c.id, q);
  }
  wrap.append(status);
  wrap.append(formView(svc, c));
  return wrap;
}

async function renderQuota(id, el) {
  if (!(id in quotaCache)) quotaCache[id] = await api.about(id);
  const a = quotaCache[id];
  if (!a || !a.total) {
    if (a && a.used != null) el.append(h('small', {}, `Spazio usato: ${fmtBytes(a.used)}`));
    return;
  }
  const pct = Math.min(100, ((a.used || 0) / a.total) * 100);
  el.append(
    h('small', {}, `${fmtBytes(a.used)} usati di ${fmtBytes(a.total)} · ${fmtBytes(a.free ?? a.total - a.used)} liberi`),
    h('div', { class: 'bar' }, h('i', { style: `width:${pct.toFixed(1)}%` }))
  );
}

async function doMount(id) {
  const r = await api.mount(id);
  if (!r.ok) showError(r.error);
}
// Riautorizza mantenendo le impostazioni salvate; al termine il disco viene montato.
async function doReauth(c, btn) {
  btn.disabled = true;
  btn.textContent = 'In attesa del browser…';
  const r = await api.save({ ...c, values: { ...c.values }, reauth: true });
  if (!r.ok) {
    btn.disabled = false;
    btn.textContent = 'Autorizza di nuovo';
    showError(r.error);
    return;
  }
  await doMount(c.id);
}
async function doUnmount(id) {
  const r = await api.unmount(id);
  if (r && !r.ok && !r.busy) showError(r.error);
}
function showError(msg) {
  const el = $('#panel .error-msg');
  if (el) el.textContent = msg;
}

// ------------------------------------------------------------ modulo (nuova o modifica)
function visible(f, values) {
  return !f.showIf || Object.entries(f.showIf).every(([k, v]) => values[k] === v);
}

function formView(svc, conn) {
  const isNew = !conn;
  const values = { ...(conn?.values || {}) };
  for (const f of svc.fields) if (values[f.key] == null && f.default != null) values[f.key] = f.default;
  if (conn) values.root = conn.root;
  let showAdv = svc.fields.some((f) => f.advanced && values[f.key]);

  const wrap = h('div', {});
  if (isNew) {
    wrap.className = 'detail';
    wrap.append(h('div', { class: 'head' }, iconEl(svc.id), h('div', {}, h('h1', {}, svc.label), h('div', { class: 'sub' }, 'Nuova connessione'))));
  }

  const err = h('div', { class: 'error-msg' });
  const form = h('form', { class: 'form', autocomplete: 'off', onsubmit: (e) => { e.preventDefault(); submit(); } });
  // L'errore sparisce appena si modifica un campo
  const clearErr = () => (err.textContent = '');
  form.addEventListener('input', clearErr);
  form.addEventListener('change', clearErr);
  const nameInput = h('input', { type: 'text', value: conn?.name || defaultName(svc), spellcheck: 'false', autocomplete: 'off' });
  const inputs = {};

  function draw() {
    form.replaceChildren(h('label', { class: 'l' }, 'Nome'), nameInput);
    for (const f of svc.fields) {
      if (!visible(f, values) || (f.advanced && !showAdv)) continue;
      let input;
      if (f.type === 'select') {
        input = h('select', { onchange: () => { values[f.key] = input.value; autoPort(f.key); draw(); } }, ...f.options.map(([v, l]) => h('option', { value: v, selected: values[f.key] === v }, l)));
      } else if (f.type === 'check') {
        input = h('input', { type: 'checkbox', checked: !!values[f.key], onchange: () => (values[f.key] = input.checked) });
        form.append(h('span'), h('div', { class: 'checks' }, h('label', {}, input, f.label)));
        inputs[f.key] = input;
        continue;
      } else {
        const isPw = f.type === 'password';
        input = h('input', {
          type: isPw ? 'password' : f.type === 'number' ? 'number' : 'text',
          value: isPw ? '' : values[f.key] ?? '',
          placeholder: isPw && !isNew ? '•••••••• (invariata)' : f.placeholder || '',
          spellcheck: 'false',
          // Niente riempimento automatico del Portachiavi: non deve cambiare i valori a insaputa dell'utente
          autocomplete: isPw ? 'new-password' : 'off',
          'data-1p-ignore': 'true',
          oninput: () => (values[f.key] = input.value),
        });
        if (f.type === 'file') {
          const pick = h('button', { type: 'button', class: 'btn', onclick: async () => { const p = await api.pickFile(); if (p) { input.value = p; values[f.key] = p; } } }, 'Scegli…');
          input = h('div', { class: 'inline' }, input, pick);
        }
      }
      inputs[f.key] = input;
      form.append(h('label', { class: 'l' }, f.label), input);
      if (f.help) form.append(h('div', { class: 'help' }, f.help));
    }
    if (svc.fields.some((f) => f.advanced)) {
      form.append(h('span'), h('button', { type: 'button', class: 'adv-toggle', onclick: () => { showAdv = !showAdv; draw(); } }, showAdv ? 'Nascondi opzioni avanzate' : 'Opzioni avanzate…'));
    }
    if (svc.oauth) {
      const authorized = conn?.authorized;
      form.append(
        h('span'),
        h('div', { class: 'oauth-note' },
          isNew
            ? [h('b', {}, `Accesso con il tuo account ${svc.label}. `), 'Si aprirà il browser per autorizzare DriveDock: la password non passa mai da questa app.']
            : authorized
              ? [h('b', {}, '✓ Autorizzato. '), 'Se hai cambiato password o revocato l\'accesso, ', h('label', {}, reauth, ' autorizza di nuovo')]
              : [h('b', {}, 'Autorizzazione mancante. '), 'Salva per accedere di nuovo con il browser.']
        )
      );
    }
    form.append(h('hr'));
    form.append(h('span'), h('div', { class: 'checks' },
      h('label', {}, autoMount, 'Monta automaticamente all\'avvio'),
      h('label', {}, readOnly, 'Sola lettura'),
      h('label', {}, openOnMount, `Apri ${isWin() ? 'in' : 'nel'} ${FILES()} dopo il montaggio`)
    ));
    if (isWin()) {
      const mine = conn?.driveLetter;
      const taken = new Set([...usedDrives, ...conns.filter((x) => x.id !== conn?.id && x.driveLetter).map((x) => x.driveLetter)]);
      if (conn?.status?.state === 'mounted' && conn.status.mountpoint) taken.delete(conn.status.mountpoint[0]);
      form.append(h('label', { class: 'l' }, 'Lettera di unità'), driveSel);
      driveSel.replaceChildren(
        h('option', { value: '', selected: !mine }, 'Automatica (prima libera)'),
        ...[...'ZYXWVUTSRQPONMLKJIHGFED'].map((l) => h('option', { value: l, selected: mine === l, disabled: taken.has(l) && mine !== l }, `${l}:${taken.has(l) && mine !== l ? ' (in uso)' : ''}`))
      );
    }
  }

  const reauth = h('input', { type: 'checkbox' });
  const autoMount = h('input', { type: 'checkbox', checked: conn ? !!conn.autoMount : true });
  const readOnly = h('input', { type: 'checkbox', checked: !!conn?.readOnly });
  const openOnMount = h('input', { type: 'checkbox', checked: conn ? conn.openOnMount !== false : true });
  const driveSel = h('select', {});

  function autoPort(key) {
    if (key !== 'protocol') return;
    const ports = { sftp: '22', ftp: '21', ftpes: '21', ftps: '990' };
    if (!values.port || Object.values(ports).includes(String(values.port))) values.port = '';
  }

  draw();
  wrap.append(form);

  const saveBtn = h('button', { class: 'btn primary', type: 'button', onclick: submit }, isNew ? (svc.oauth ? `Accedi a ${svc.label}` : 'Aggiungi e monta') : 'Salva modifiche');
  wrap.append(err);
  const foot = h('div', { class: 'foot' }, h('span', { class: 'spacer' }));
  if (isNew) foot.append(h('button', { class: 'btn', type: 'button', onclick: () => select(null) }, 'Annulla'));
  else foot.append(h('button', { class: 'link', type: 'button', onclick: () => api.showLog(conn.id) }, 'Mostra log'));
  foot.append(saveBtn);
  wrap.append(foot);

  async function submit() {
    err.textContent = '';
    saveBtn.disabled = true;
    saveBtn.textContent = svc.oauth && (isNew || reauth.checked) ? 'In attesa del browser…' : 'Verifica in corso…';
    const r = await api.save({
      id: conn?.id,
      service: svc.id,
      name: nameInput.value,
      values: { ...values },
      reauth: reauth.checked,
      autoMount: autoMount.checked,
      readOnly: readOnly.checked,
      openOnMount: openOnMount.checked,
      driveLetter: isWin() ? driveSel.value : '',
    });
    saveBtn.disabled = false;
    saveBtn.textContent = isNew ? (svc.oauth ? `Accedi a ${svc.label}` : 'Aggiungi e monta') : 'Salva modifiche';
    if (!r.ok) {
      err.textContent = r.error;
      return;
    }
    delete quotaCache[r.id];
    select(r.id);
  }
  return wrap;
}

function defaultName(svc) {
  const base = svc.label.replace(' & SFTP', '');
  let n = base;
  for (let i = 2; conns.some((c) => c.name.toLowerCase() === n.toLowerCase()); i++) n = `${base} ${i}`;
  return n;
}

// ------------------------------------------------------------ attesa login
let authLink = null;
api.onAuth((a) => {
  const box = $('#auth');
  if (a.state === 'browser') {
    $('#authTitle').textContent = `Accedi a ${a.service} nel browser`;
    $('#authText').textContent = 'Si è aperta una pagina del browser: accedi e consenti l\'accesso a DriveDock, poi torna qui.';
    if (a.link) authLink = a.link;
    $('#authReopen').hidden = !authLink;
    $('#authHint').hidden = !authLink;
    box.hidden = false;
  } else {
    box.hidden = true;
    authLink = null;
  }
});
$('#authReopen').addEventListener('click', () => authLink && api.openAuth(authLink));
$('#authCancel').addEventListener('click', () => api.cancelAuth());

// ------------------------------------------------------------ aggiornamenti
api.onConnections((list) => {
  const prev = Object.fromEntries(conns.map((c) => [c.id, c.status.state]));
  conns = list;
  for (const c of conns) if (prev[c.id] && prev[c.id] !== c.status.state && c.status.state === 'mounted') delete quotaCache[c.id];
  if (selected && !conns.some((c) => c.id === selected)) selected = null, (view = { type: 'grid' });
  renderList();
  // Non ridisegna il modulo mentre l'utente sta scrivendo: aggiorna solo il riquadro di stato.
  if (view.type === 'conn') {
    const c = conns.find((x) => x.id === view.id);
    const old = $('#panel .status');
    if (c && old && document.activeElement?.closest('.form')) old.replaceWith(connView(c).querySelector('.status'));
    else renderPanel();
  } else if (view.type === 'grid') renderPanel();
});

(async () => {
  const d = await api.init();
  services = d.services;
  svcById = Object.fromEntries(services.map((s) => [s.id, s]));
  conns = d.connections;
  mountBase = d.mountBase;
  platform = d.platform;
  winfsp = d.winfsp;
  document.body.classList.add(isWin() ? 'win' : 'mac');
  if (isWin()) usedDrives = await api.usedDrives();
  if (conns.length) selected = conns[0].id, (view = { type: 'conn', id: selected });
  renderList();
  renderPanel();
})();
