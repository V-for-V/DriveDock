const { app, BrowserWindow, ipcMain, dialog, Menu, Tray, shell, nativeImage, Notification } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Rclone, winfspInstalled, installWinfsp, usedDriveLetters, IS_WIN } = require('./rclone');
const { byId, publicServices, nextcloudUserId } = require('./services');
const { migrateFromMacMount: migrate } = require('./migrate');

app.setName('DriveDock');

const BIN = IS_WIN
  ? app.isPackaged ? path.join(process.resourcesPath, 'bin', 'rclone.exe') : path.join(__dirname, '..', 'bin', 'win', 'rclone.exe')
  : app.isPackaged ? path.join(process.resourcesPath, 'bin', 'rclone') : path.join(__dirname, '..', 'bin', 'rclone');
const WINFSP_MSI = app.isPackaged ? path.join(process.resourcesPath, 'bin', 'winfsp.msi') : path.join(__dirname, '..', 'bin', 'win', 'winfsp-2.1.25156.msi');
const MOUNT_BASE = path.join(os.homedir(), 'CloudMounts');

let win = null;
let tray = null;
let rclone = null;
let connections = [];
let pendingAuth = null;
let quitting = false;

// ------------------------------------------------------------ connessioni salvate
const connFile = () => path.join(app.getPath('userData'), 'connections.json');

function loadConnections() {
  try {
    connections = JSON.parse(fs.readFileSync(connFile(), 'utf8'));
  } catch {
    connections = [];
  }
}

function saveConnections() {
  fs.writeFileSync(connFile(), JSON.stringify(connections, null, 2), { mode: 0o600 });
}

const find = (id) => connections.find((c) => c.id === id);

function migrateFromMacMount() {
  try {
    migrate(app.getPath('appData'), app.getPath('userData'));
  } catch (e) {
    console.error('Migrazione da MacMount non riuscita:', e.message);
  }
}

function publicConn(c) {
  return { ...c, status: rclone.status(c.id), mountpoint: rclone.mountPoint(c), authorized: byId[c.service].oauth ? rclone.hasToken(c.id) : true };
}

function broadcast() {
  if (win && !win.isDestroyed()) win.webContents.send('connections', connections.map(publicConn));
  buildTray();
}

// ------------------------------------------------------------ operazioni
function openMount(c) {
  const mp = rclone.status(c.id).mountpoint || rclone.mountPoint(c);
  if (mp) shell.openPath(IS_WIN && /^[A-Z]:$/.test(mp) ? mp + '\\' : mp);
}

async function mountConn(id) {
  const c = find(id);
  if (!c) return;
  try {
    const mp = await rclone.mount(c);
    if (mp && c.openOnMount !== false) shell.openPath(mp); // senza mp il disco è in attesa del server
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function unmountConn(id, force) {
  try {
    await rclone.unmount(id, { force });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message, busy: !!e.busy };
  }
}

function validate(data) {
  const svc = byId[data.service];
  if (!svc) return 'Servizio sconosciuto';
  const name = (data.name || '').trim();
  if (!name) return 'Inserisci un nome per la connessione';
  if (/[/:]/.test(name)) return 'Il nome non può contenere / o :';
  if (connections.some((c) => c.id !== data.id && c.name.toLowerCase() === name.toLowerCase())) return 'Esiste già una connessione con questo nome';
  if (data.driveLetter && connections.some((c) => c.id !== data.id && c.driveLetter === data.driveLetter)) return `La lettera ${data.driveLetter}: è già assegnata a un'altra connessione`;
  const existing = data.id && find(data.id);
  for (const f of svc.fields) {
    if (!f.required) continue;
    if (f.showIf && Object.entries(f.showIf).some(([k, v]) => data.values[k] !== v)) continue;
    // Le password già salvate possono restare vuote in modifica
    if (f.type === 'password' && existing) continue;
    if (!String(data.values[f.key] ?? '').trim()) return `Compila il campo "${f.label}"`;
  }
  return null;
}

async function saveConn(data) {
  const err = validate(data);
  if (err) return { ok: false, error: err };
  const svc = byId[data.service];
  const isNew = !data.id;
  const id = data.id || 'c' + crypto.randomBytes(5).toString('hex');
  const prev = find(id);
  const values = { ...data.values };
  for (const f of svc.fields) if (typeof values[f.key] === 'string') values[f.key] = values[f.key].trim();
  // Nextcloud: il percorso WebDAV usa l'ID utente, che con il login via email è spesso diverso
  if (svc.id === 'webdav' && values.vendor === 'nextcloud') {
    try {
      if (values.pass) values.ncUser = (await nextcloudUserId(values)) || '';
      else if (prev?.values.user === values.user) values.ncUser = prev.values.ncUser || '';
      else values.ncUser = '';
    } catch (e) {
      return { ok: false, error: friendly(e.message) };
    }
  }
  const { type, params, secrets } = svc.toRclone(values);
  const root = (values.root || '').replace(/^\/+|\/+$/g, '');

  // Se cambia qualcosa mentre è montata, si rimonta alla fine.
  const wasMounted = !isNew && rclone.status(id).state === 'mounted';
  const wasOffline = !isNew && rclone.status(id).state === 'offline';
  if (wasMounted) {
    const r = await unmountConn(id);
    if (!r.ok) return r;
  }

  try {
    if (svc.oauth) {
      // Un Client ID diverso richiede sempre una nuova autorizzazione nel browser
      const credsChanged = !!prev && ((values.client_id || '') !== (prev.values.client_id || '') || !!values.client_secret);
      if (isNew || data.reauth || credsChanged || !rclone.hasToken(id)) {
        // "config create" riscrive la sezione: il client secret salvato va ripassato o si perde
        const old = rclone.readConf()[id];
        if ('client_secret' in params && !params.client_secret && old?.client_secret && (params.client_id || '') === (old.client_id || '')) {
          params.client_secret = old.client_secret;
        }
        send('auth', { state: 'browser', service: svc.label });
        pendingAuth = rclone.authorize(id, type, params, (state, link) => {
          if (state === 'link') send('auth', { state: 'browser', service: svc.label, link });
        });
        await pendingAuth.promise;
      }
    } else {
      await rclone.saveRemote(id, type, params, secrets);
      send('auth', { state: 'testing' });
      await rclone.test(id, root);
    }
  } catch (e) {
    if (isNew) rclone.deleteRemote(id);
    return { ok: false, error: friendly(e.message) };
  } finally {
    pendingAuth = null;
    send('auth', { state: 'idle' });
  }

  // Le password non vengono mai salvate in connections.json
  for (const f of svc.fields) if (f.type === 'password') delete values[f.key];
  const conn = {
    id,
    service: svc.id,
    name: data.name.trim(),
    values,
    root,
    readOnly: !!data.readOnly,
    autoMount: !!data.autoMount,
    openOnMount: data.openOnMount !== false,
    driveLetter: IS_WIN && /^[D-Z]$/.test(data.driveLetter || '') ? data.driveLetter : '',
    description: svc.describe(values),
  };
  if (isNew) connections.push(conn);
  else connections[connections.indexOf(prev)] = conn;
  saveConnections();
  broadcast();
  if (isNew || wasMounted || wasOffline) mountConn(id);
  return { ok: true, id };
}

function friendly(msg) {
  msg = msg.replace(/^Failed to create file system for "[^"]*":\s*/i, '');
  if (/nextcloud chunked uploads require/i.test(msg)) return 'Per Nextcloud serve anche il nome utente, oppure incolla l\'indirizzo WebDAV completo che trovi in Nextcloud → File → Impostazioni → WebDAV.';
  if (/404|not found/i.test(msg) && /dav\/files/.test(msg)) return 'Percorso WebDAV non trovato: se accedi con l\'email, incolla l\'indirizzo WebDAV completo da Nextcloud → File → Impostazioni → WebDAV.';
  if (/429|too many requests|toomanyrequests/i.test(msg)) return 'Il server ha bloccato per qualche minuto i tentativi di accesso, dopo troppi errori (protezione anti-forzatura). Aspetta 5-10 minuti e riprova. Se l\'account ha la verifica in due passaggi, serve una "password per app" creata in Nextcloud → Impostazioni personali → Sicurezza.';
  if (/nextcloud login failed/i.test(msg)) return 'Accesso negato da Nextcloud: controlla utente e password. Se l\'account ha la verifica in due passaggi o accedi con SSO, crea una "password per app" in Nextcloud → Impostazioni personali → Sicurezza e usa quella.';
  if (/couldn't connect|connection refused|no such host|dial tcp/i.test(msg)) return `Impossibile raggiungere il server: ${msg}`;
  if (/401|403|auth|password|permission denied|login/i.test(msg)) return `Accesso negato: controlla utente e password (${msg})`;
  if (/directory not found|not found|404/i.test(msg)) return `Cartella remota non trovata (${msg})`;
  return msg;
}

async function deleteConn(id) {
  const c = find(id);
  if (!c) return;
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Elimina', 'Annulla'],
    defaultId: 1,
    cancelId: 1,
    message: `Eliminare la connessione "${c.name}"?`,
    detail: 'I file sul cloud non verranno toccati. Verranno rimosse solo le credenziali salvate su questo Mac.',
  });
  if (r.response !== 0) return;
  if (['mounted', 'offline'].includes(rclone.status(id).state)) {
    const u = await unmountConn(id);
    if (!u.ok) {
      dialog.showMessageBox(win, { type: 'error', message: 'Impossibile smontare', detail: u.error });
      return;
    }
  }
  rclone.deleteRemote(id);
  connections = connections.filter((x) => x.id !== id);
  saveConnections();
  broadcast();
}

function send(ch, data) {
  if (win && !win.isDestroyed()) win.webContents.send(ch, data);
}

// ------------------------------------------------------------ IPC
ipcMain.handle('winfsp:install', async () => {
  const r = await installWinfsp(WINFSP_MSI);
  return r;
});
ipcMain.handle('drives:used', () => (IS_WIN ? usedDriveLetters() : []));
ipcMain.handle('init', () => ({
  platform: process.platform,
  winfsp: winfspInstalled(),
  services: publicServices(),
  connections: connections.map(publicConn),
  mountBase: IS_WIN ? 'Esplora file' : MOUNT_BASE.replace(os.homedir(), '~'),
  openAtLogin: app.getLoginItemSettings().openAtLogin,
}));
ipcMain.handle('conn:save', (_e, data) => saveConn(data));
ipcMain.handle('conn:delete', (_e, id) => deleteConn(id));
ipcMain.handle('conn:mount', (_e, id) => mountConn(id));
ipcMain.handle('conn:unmount', async (_e, id) => {
  const r = await unmountConn(id);
  if (!r.ok && r.busy) {
    const c = find(id);
    const a = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Forza smontaggio', 'Annulla'],
      defaultId: 1,
      cancelId: 1,
      message: `Il disco "${c?.name}" è in uso`,
      detail: 'Chiudi i file aperti da quel disco e riprova, oppure forza lo smontaggio. Gli upload già completati sono al sicuro.',
    });
    if (a.response === 0) return unmountConn(id, true);
  }
  return r;
});
ipcMain.handle('conn:open', (_e, id) => {
  const c = find(id);
  if (c) openMount(c);
});
ipcMain.handle('conn:about', (_e, id) => rclone.about(id));
ipcMain.handle('conn:log', (_e, id) => {
  const f = path.join(rclone.logDir, `${id}.log`);
  if (fs.existsSync(f)) shell.openPath(f);
});
ipcMain.handle('auth:cancel', () => pendingAuth?.cancel());
// Riapre la pagina di accesso: solo il link locale di rclone, nient'altro
ipcMain.handle('auth:open', (_e, link) => {
  if (/^http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+$/.test(link || '')) shell.openExternal(link);
});
ipcMain.handle('dialog:file', async () => {
  const r = await dialog.showOpenDialog(win, { defaultPath: path.join(os.homedir(), '.ssh'), properties: ['openFile', 'showHiddenFiles'] });
  if (r.canceled) return null;
  return r.filePaths[0].replace(os.homedir(), '~');
});
ipcMain.handle('app:login', (_e, on) => {
  app.setLoginItemSettings({ openAtLogin: !!on });
  buildTray();
  return app.getLoginItemSettings().openAtLogin;
});

// ------------------------------------------------------------ finestra
function showWindow() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 860,
    height: 600,
    minWidth: 760,
    minHeight: 520,
    title: 'Connessioni',
    ...(IS_WIN
      ? { autoHideMenuBar: true, icon: path.join(__dirname, 'ui', 'img', 'icon256.png') }
      : { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 20 } }),
    backgroundColor: '#2b2a29',
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    win = null;
    if (process.platform === 'darwin' && !quitting) app.dock?.hide();
  });
  app.dock?.show();
}

// ------------------------------------------------------------ barra dei menu
function buildTray() {
  if (!tray) return;
  const items = connections.map((c) => {
    const st = rclone.status(c.id);
    const mounted = st.state === 'mounted';
    const offline = st.state === 'offline';
    const busy = st.state === 'mounting' || st.state === 'unmounting';
    const label = `${c.name}${st.state === 'mounting' ? ' — montaggio…' : st.state === 'unmounting' ? ' — smontaggio…' : offline ? ' — in attesa del server' : st.uploads ? ` — ${st.uploads} upload` : ''}`;
    return {
      label,
      type: 'checkbox',
      checked: mounted,
      enabled: !busy,
      click: () => (mounted || offline ? unmountConn(c.id) : mountConn(c.id)).then((r) => r && !r.ok && notify(c.name, r.error)),
    };
  });
  const mounted = connections.filter((c) => rclone.status(c.id).state === 'mounted');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Dischi', enabled: false },
      ...(items.length ? items : [{ label: 'Nessuna connessione', enabled: false }]),
      { type: 'separator' },
      {
        label: IS_WIN ? 'Apri in Esplora file' : 'Apri nel Finder',
        enabled: mounted.length > 0,
        submenu: mounted.map((c) => ({ label: c.name, click: () => openMount(c) })),
      },
      { label: 'Smonta tutto', enabled: mounted.length > 0, click: () => mounted.forEach((c) => unmountConn(c.id)) },
      { type: 'separator' },
      { label: 'Connessioni…', accelerator: 'CmdOrCtrl+,', click: showWindow },
      {
        label: 'Apri all\'accesso',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (mi) => app.setLoginItemSettings({ openAtLogin: mi.checked }),
      },
      { type: 'separator' },
      { label: 'Esci da DriveDock', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
    ])
  );
  tray.setToolTip(mounted.length ? `DriveDock — ${mounted.length} dischi montati` : 'DriveDock');
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

function buildAppMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'DriveDock',
        submenu: [
          { role: 'about' },
          { type: 'separator' },
          { label: 'Connessioni…', accelerator: 'CmdOrCtrl+,', click: showWindow },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { type: 'separator' },
          { role: 'quit', label: 'Esci da DriveDock' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'Vista',
        submenu: [{ role: 'reload', visible: !app.isPackaged }, { role: 'toggleDevTools', visible: !app.isPackaged }, { role: 'togglefullscreen' }],
      },
      { role: 'windowMenu' },
    ])
  );
}

// ------------------------------------------------------------ ciclo di vita
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  if (IS_WIN) app.setAppUserModelId('local.drivedock');
  else fs.mkdirSync(MOUNT_BASE, { recursive: true });
  migrateFromMacMount();
  rclone = new Rclone({ bin: BIN, dataDir: app.getPath('userData'), mountBase: MOUNT_BASE });
  rclone.on('change', broadcast);
  rclone.on('lost', (c, err) => notify(`"${c.name}" si è disconnesso`, err));
  rclone.on('offline', (c, host) => notify(`"${c.name}" smontato`, `${host} non è raggiungibile. Il disco si ricollega da solo quando torna.`));
  loadConnections();
  buildAppMenu();
  await rclone.cleanupOrphans();

  // macOS: icona "template" monocromatica; Windows: icona a colori nell'area di notifica
  const icon = nativeImage.createFromPath(path.join(__dirname, 'ui', 'img', IS_WIN ? 'tray.png' : 'trayTemplate.png'));
  if (!IS_WIN) icon.setTemplateImage(true);
  tray = new Tray(icon);
  if (IS_WIN) tray.on('click', () => tray.popUpContextMenu());
  buildTray();

  app.setAboutPanelOptions({
    applicationName: 'DriveDock',
    applicationVersion: app.getVersion(),
    credits: `Monta i tuoi cloud come dischi ${IS_WIN ? 'in Esplora file' : 'nel Finder'}.\nMotore: rclone (rclone.org, licenza MIT)${IS_WIN ? '\nDriver: WinFsp (winfsp.dev)' : ''}`,
  });

  // All'avvio automatico al login non apriamo la finestra
  if (!app.getLoginItemSettings().wasOpenedAtLogin || connections.length === 0) showWindow();
  else app.dock?.hide();

  for (const c of connections) if (c.autoMount) mountConn(c.id).then((r) => !r.ok && notify(c.name, r.error));
});

app.on('activate', showWindow);
app.on('window-all-closed', () => {
  /* resta attiva nella barra dei menu */
});

// Alla chiusura smonta tutto, aspettando che gli upload in corso finiscano.
app.on('before-quit', async (e) => {
  if (quitting) return;
  const ids = rclone?.activeIds() || [];
  if (!ids.length) return;
  e.preventDefault();
  quitting = true;
  tray?.setToolTip('DriveDock — chiusura, completamento upload…');
  await Promise.all(ids.map((id) => unmountConn(id).then((r) => (r.ok ? r : unmountConn(id, true)))));
  app.quit();
});
