// Interfaccia verso rclone: file di configurazione, autorizzazione OAuth, montaggio.
// macOS: server NFS locale di rclone + mount_nfs. Windows: rclone mount su lettera di unità tramite WinFsp.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const IS_WIN = process.platform === 'win32';

// Controllo di raggiungibilità dei server (NAS, FTP/SFTP, WebDAV): vedi watch() e goOffline()
const WATCH = { interval: 5000, probeTimeout: 3000, failures: 3, retry: 15000 };

class Rclone extends EventEmitter {
  constructor({ bin, dataDir, mountBase, watch }) {
    super();
    this.watchOpts = { ...WATCH, ...watch };
    this.starting = new Set(); // id in fase di controllo prima del montaggio
    this.bin = bin;
    this.dataDir = dataDir;
    this.conf = path.join(dataDir, 'rclone.conf');
    this.cacheDir = path.join(dataDir, 'cache');
    this.logDir = path.join(dataDir, 'logs');
    this.mountBase = mountBase;
    this.mounts = new Map(); // id -> stato del montaggio
    fs.mkdirSync(this.logDir, { recursive: true });
    if (!fs.existsSync(this.conf)) fs.writeFileSync(this.conf, '', { mode: 0o600 });
  }

  // Dopo una chiusura anomala possono restare server rclone di una sessione precedente.
  async cleanupOrphans() {
    if (IS_WIN) {
      // Chiude i processi rclone rimasti da una sessione precedente con la nostra configurazione
      const conf = this.conf.replace(/'/g, "''");
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='rclone.exe'" | Where-Object { $_.CommandLine -like '*${conf}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`]);
      return;
    }
    // Server di montaggio e procedure di login (che tengono occupata la porta 53682) rimasti appesi
    const r = await run('/usr/bin/pgrep', ['-f', `rclone (serve nfs|config) .*--config ${this.conf}`]);
    // Anche i nomi registrati da una sessione precedente (solo i nostri: -lo -P ... _nfs._tcp)
    const d = await run('/usr/bin/pgrep', ['-f', '^/usr/bin/dns-sd -lo -P .* _nfs\\._tcp local ']);
    for (const pid of [...r.stdout.split('\n'), ...d.stdout.split('\n')].map(Number).filter(Boolean)) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
    }
    const mounts = await run('mount', []);
    for (const line of mounts.stdout.split('\n')) {
      const m = / on (.+) \(nfs/.exec(line);
      if (m && m[1].startsWith(this.mountBase + path.sep)) await run('umount', ['-f', m[1]]);
    }
  }

  run(args, { input, timeout = 60000 } = {}) {
    return new Promise((resolve, reject) => {
      const p = execFile(this.bin, [...args, '--config', this.conf], { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        if (err) return reject(new Error(cleanErr(stderr) || err.message));
        resolve(stdout);
      });
      if (input != null) {
        p.stdin.write(input);
        p.stdin.end();
      }
    });
  }

  // ------------------------------------------------------------------ config (INI)
  readConf() {
    const out = {};
    let cur = null;
    for (const line of fs.readFileSync(this.conf, 'utf8').split(/\r?\n/)) {
      const sec = /^\[(.+)\]\s*$/.exec(line);
      if (sec) {
        cur = out[sec[1]] = {};
        continue;
      }
      const kv = /^([^=#;]+?)\s*=\s*(.*)$/.exec(line);
      if (kv && cur) cur[kv[1]] = kv[2];
    }
    return out;
  }

  writeConf(conf) {
    const text = Object.entries(conf)
      .map(([name, kv]) => `[${name}]\n` + Object.entries(kv).map(([k, v]) => `${k} = ${v}`).join('\n') + '\n')
      .join('\n');
    const tmp = this.conf + '.tmp';
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, this.conf);
  }

  async obscure(secret) {
    // Passato su stdin: non compare mai nella lista dei processi.
    return (await this.run(['obscure', '-'], { input: secret })).trim();
  }

  // Scrive (o aggiorna) un remote senza OAuth. I campi segreti vuoti mantengono il valore esistente.
  async saveRemote(name, type, params, secrets) {
    const conf = this.readConf();
    const old = conf[name] || {};
    const section = { type };
    for (const [k, v] of Object.entries(params)) {
      if (secrets.includes(k)) {
        if (v) section[k] = await this.obscure(v);
        else if (old[k] && old.type === type) section[k] = old[k];
      } else if (v !== '' && v != null) section[k] = String(v).replace(/[\r\n]/g, '');
    }
    // Mantiene token e dati OAuth già ottenuti
    for (const k of ['token', 'drive_id', 'drive_type', 'hostname', 'team_drive', 'root_folder_id']) {
      if (old[k] && old.type === type && !(k in section)) section[k] = old[k];
    }
    conf[name] = section;
    this.writeConf(conf);
  }

  deleteRemote(name) {
    const conf = this.readConf();
    delete conf[name];
    this.writeConf(conf);
  }

  hasToken(name) {
    return !!this.readConf()[name]?.token;
  }

  // ------------------------------------------------------------------ OAuth
  // Esegue la procedura guidata di rclone rispondendo in automatico: il login avviene nel browser.
  authorize(name, type, params, onStatus) {
    let child = null;
    let cancelled = false;
    const step = (args) =>
      new Promise((resolve, reject) => {
        child = spawn(this.bin, [...args, '--non-interactive', '--config', this.conf], { windowsHide: true });
        let out = '';
        let err = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => {
          err += d;
          // rclone stampa il link locale da aprire se il browser non parte da solo
          const link = /(http:\/\/127\.0\.0\.1:53682\/auth\?state=[\w-]+)/.exec(err);
          if (link && link[1] !== this.authLink) {
            this.authLink = link[1];
            onStatus?.('link', link[1]);
          }
        });
        child.on('close', (code) => {
          if (cancelled) return reject(new Error('Autorizzazione annullata'));
          const json = out.slice(out.indexOf('{'));
          try {
            resolve(JSON.parse(json));
          } catch {
            reject(new Error(cleanErr(err) || `rclone è terminato con codice ${code}`));
          }
        });
      });

    const promise = (async () => {
      const kv = Object.entries(params)
        .filter(([, v]) => v !== '' && v != null)
        .map(([k, v]) => `${k}=${v}`);
      let r = await step(['config', 'create', name, type, ...kv]);
      for (let i = 0; i < 20 && r.State; i++) {
        if (r.Error) throw new Error(r.Error);
        const opt = r.Option || {};
        let answer;
        if (opt.Name === 'config_is_local') {
          answer = 'true';
          onStatus?.('browser');
        } else if (opt.Name === 'config_shared_client_id') answer = 'true';
        else if (opt.Name === 'config_change_team_drive') answer = 'false';
        else if (opt.Name === 'config_drive_ok') answer = 'true';
        else if (opt.DefaultStr) answer = opt.DefaultStr;
        else if (opt.Examples?.length) answer = String(opt.Examples[0].Value);
        else answer = '';
        r = await step(['config', 'update', name, '--continue', '--state', r.State, '--result', answer]);
      }
      if (r.Error) throw new Error(r.Error);
      if (!this.hasToken(name)) throw new Error('Autorizzazione non completata');
    })();
    return {
      promise,
      cancel: () => {
        cancelled = true;
        child?.kill();
      },
    };
  }

  async about(name) {
    try {
      return JSON.parse(await this.run(['about', `${name}:`, '--json'], { timeout: 30000 }));
    } catch {
      return null;
    }
  }

  // Verifica credenziali e percorso elencando la cartella remota.
  async test(name, root) {
    // Un solo tentativo: con credenziali sbagliate i retry di rclone fanno scattare i blocchi anti-forzatura
    await this.run(['lsf', `${name}:${root || ''}`, '--max-depth', '1', '--dirs-only', '--retries', '1', '--low-level-retries', '1'], { timeout: 45000 });
  }

  // ------------------------------------------------------------------ montaggio
  mountPoint(conn) {
    if (IS_WIN) return this.mounts.get(conn.id)?.mountpoint || (conn.driveLetter ? `${conn.driveLetter}:` : '');
    const safe = conn.name.replace(/[/:]/g, '-').trim() || conn.id;
    return path.join(this.mountBase, safe);
  }

  status(id) {
    const m = this.mounts.get(id);
    if (!m) return { state: 'idle' };
    return { state: m.state, mountpoint: m.mountpoint, error: m.error, uploads: m.uploads || 0 };
  }

  setState(id, patch) {
    const m = this.mounts.get(id);
    Object.assign(m, patch);
    this.emit('change', id, this.status(id));
  }

  async mount(conn) {
    if (IS_WIN) return this.mountWin(conn);
    const cur = this.mounts.get(conn.id);
    if (this.starting.has(conn.id) || (cur && ['mounting', 'mounted', 'unmounting'].includes(cur.state))) return;
    this.starting.add(conn.id);
    try {
      // Un disco montato su un server spento blocca qualunque app lo legga: meglio aspettare.
      const target = this.probeTarget(conn.id);
      if (target && !(await reachable(target, this.watchOpts.probeTimeout))) {
        this.waitOnline(conn, target);
        return null;
      }
      return await this.mountMac(conn);
    } finally {
      this.starting.delete(conn.id);
    }
  }

  // ------------------------------------------------------------------ server non raggiungibile (macOS)
  // Indirizzo da controllare, solo per i server indicati dall'utente. I cloud pubblici non si controllano.
  probeTarget(id) {
    const c = this.readConf()[id];
    if (!c) return null;
    if (c.type === 'smb' && c.host) return { host: c.host, port: Number(c.port) || 445 };
    if (c.type === 'sftp' && c.host) return { host: c.host, port: Number(c.port) || 22 };
    if (c.type === 'ftp' && c.host) return { host: c.host, port: Number(c.port) || (c.tls === 'true' ? 990 : 21) };
    if (c.type === 'webdav' && c.url) {
      // Con un proxy il server può essere raggiungibile solo attraverso di esso
      if (['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].some((k) => process.env[k])) return null;
      try {
        const u = new URL(c.url);
        return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'http:' ? 80 : 443) };
      } catch {}
    }
    return null;
  }

  // Stato "offline": niente montaggio, si riprova finché il server non torna o l'utente annulla.
  waitOnline(conn, target) {
    const m = { state: 'offline', mountpoint: this.mountPoint(conn), error: `${target.host} non è raggiungibile` };
    this.mounts.set(conn.id, m);
    this.emit('change', conn.id, this.status(conn.id));
    (async () => {
      for (;;) {
        await sleep(this.watchOpts.retry, true);
        if (this.mounts.get(conn.id) !== m) return;
        if (await reachable(target, this.watchOpts.probeTimeout)) break;
      }
      if (this.mounts.get(conn.id) !== m) return;
      this.mount(conn).catch(() => {}); // l'errore resta visibile nello stato
    })();
  }

  // Controlla il server e il montaggio finché il disco è montato.
  async watch(conn, m) {
    const target = this.probeTarget(conn.id);
    let failures = 0;
    for (;;) {
      await sleep(this.watchOpts.interval, true);
      if (this.mounts.get(conn.id) !== m || m.dead) return;
      if (m.state !== 'mounted') continue;
      // Smontato dall'esterno (Finder, umount, deadtimeout): si chiude anche il server
      if ((await inMountTable(m.mountpoint)) === false) {
        if (m.state === 'mounted' && !m.dead) this.unmount(conn.id).catch(() => {});
        continue;
      }
      if (!target) continue;
      failures = (await reachable(target, this.watchOpts.probeTimeout)) ? 0 : failures + 1;
      if (failures >= this.watchOpts.failures && !m.dead && m.state === 'mounted' && this.mounts.get(conn.id) === m) {
        await this.goOffline(conn, m, target);
        return;
      }
    }
  }

  // Il server non risponde più: si smonta subito per non bloccare le altre app.
  // I file già passati a rclone restano nella cache locale e ripartono al prossimo montaggio.
  async goOffline(conn, m, target) {
    clearInterval(m.poll);
    this.setState(conn.id, { state: 'unmounting' });
    fs.appendFileSync(m.logFile, `DriveDock: ${target.host}:${target.port} non raggiungibile, disco smontato in attesa che torni\n`);
    await forceUnmount(m.mountpoint);
    try { fs.rmdirSync(m.mountpoint); } catch {} // subito: nessuno deve scriverci in locale
    await this.stopServer(m);
    if (this.mounts.get(conn.id) !== m && this.mounts.get(conn.id)?.proc) return;
    this.waitOnline(conn, target);
    this.emit('offline', conn, target.host);
  }

  async stopServer(m) {
    m.stopping = true; // l'evento di uscita non deve cambiare lo stato
    m.proc.kill('SIGTERM');
    for (let i = 0; i < 50 && m.proc.exitCode === null && m.proc.signalCode === null; i++) await sleep(100);
    if (m.proc.exitCode === null && m.proc.signalCode === null) {
      m.proc.kill('SIGKILL');
      for (let i = 0; i < 20 && m.proc.signalCode === null; i++) await sleep(100);
    }
    m.dns?.kill();
    try { fs.rmdirSync(m.mountpoint); } catch {}
  }

  // Sulla rete locale bastano tempi brevi: con quelli predefiniti rclone insiste per minuti su un server spento.
  timeoutArgs(id) {
    return ['smb', 'sftp', 'ftp'].includes(this.readConf()[id]?.type) ? ['--contimeout', '10s', '--low-level-retries', '3'] : [];
  }

  // ------------------------------------------------------------------ Windows (WinFsp)
  async mountWin(conn) {
    const cur = this.mounts.get(conn.id);
    if (cur && ['mounting', 'mounted', 'unmounting'].includes(cur.state)) return;
    if (!winfspInstalled()) throw new Error('Manca WinFsp: installalo dalla schermata iniziale di DriveDock.');
    const letter = conn.driveLetter || freeDriveLetter();
    if (!letter) throw new Error('Nessuna lettera di unità libera');
    if (fs.existsSync(`${letter}:\\`)) throw new Error(`L'unità ${letter}: è già in uso`);
    const mp = `${letter}:`;
    const rcPort = await freePort();
    const rcPass = crypto.randomBytes(16).toString('hex');
    const logFile = path.join(this.logDir, `${conn.id}.log`);
    const args = [
      'mount',
      `${conn.id}:${conn.root || ''}`,
      mp,
      ...this.vfsArgs(rcPort, logFile),
      '--volname', conn.name,
    ];
    if (conn.readOnly) args.push('--read-only');
    fs.appendFileSync(logFile, `\n==== ${new Date().toISOString()} montaggio di "${conn.name}" su ${mp}\n`);
    const proc = spawn(this.bin, args, { stdio: 'ignore', windowsHide: true, env: { ...process.env, RCLONE_RC_PASS: rcPass } });
    const m = { state: 'mounting', mountpoint: mp, proc, rcPort, rcPass, logFile };
    this.mounts.set(conn.id, m);
    this.emit('change', conn.id, this.status(conn.id));

    proc.on('exit', (code) => {
      if (this.mounts.get(conn.id) !== m) return;
      clearInterval(m.poll);
      const wasMounted = m.state === 'mounted';
      const err = m.state === 'unmounting' ? null : lastError(logFile) || (code === null ? 'Il collegamento si è interrotto inaspettatamente' : `rclone è terminato (codice ${code})`);
      this.mounts.set(conn.id, { state: err ? 'error' : 'idle', mountpoint: mp, error: err });
      this.emit('change', conn.id, this.status(conn.id));
      if (wasMounted && err) this.emit('lost', conn, err);
    });

    const started = Date.now();
    while (!fs.existsSync(`${mp}\\`)) {
      if (proc.exitCode !== null) throw new Error(lastError(logFile) || 'Montaggio non riuscito');
      if (Date.now() - started > 45000) {
        m.state = 'unmounting';
        proc.kill();
        this.mounts.set(conn.id, { state: 'error', mountpoint: mp, error: 'Tempo scaduto durante il montaggio' });
        this.emit('change', conn.id, this.status(conn.id));
        throw new Error('Tempo scaduto durante il montaggio');
      }
      await sleep(300);
    }
    m.poll = setInterval(() => this.pollUploads(conn.id), 2000);
    this.setState(conn.id, { state: 'mounted', error: null });
    return `${mp}\\`;
  }

  vfsArgs(rcPort, logFile) {
    return [
      '--config', this.conf,
      '--cache-dir', this.cacheDir,
      '--vfs-cache-mode', 'full',
      '--vfs-write-back', '2s',
      '--vfs-cache-max-age', '24h',
      '--vfs-cache-max-size', '20G',
      '--dir-cache-time', '30s',
      '--poll-interval', '1m',
      '--rc', '--rc-addr', `127.0.0.1:${rcPort}`, '--rc-user', 'drivedock',
      '--log-file', logFile, '--log-level', 'INFO',
    ];
  }

  // ------------------------------------------------------------------ macOS (NFS)
  async mountMac(conn) {
    const cur = this.mounts.get(conn.id);
    if (cur && ['mounting', 'mounted', 'unmounting'].includes(cur.state)) return;
    const mp = this.mountPoint(conn);
    await cleanupStale(mp);
    fs.mkdirSync(mp, { recursive: true });
    if (fs.readdirSync(mp).length) throw new Error(`La cartella ${mp} non è vuota`);

    const nfsPort = await freePort();
    const rcPort = await freePort();
    const rcPass = crypto.randomBytes(16).toString('hex');
    const logFile = path.join(this.logDir, `${conn.id}.log`);
    // rclone fa da server NFS locale; il montaggio lo eseguiamo noi per scegliere il nome mostrato dal Finder.
    const args = [
      'serve', 'nfs',
      `${conn.id}:${conn.root || ''}`,
      '--addr', `127.0.0.1:${nfsPort}`,
      ...this.vfsArgs(rcPort, logFile),
      ...this.timeoutArgs(conn.id),
    ];
    if (conn.readOnly) args.push('--read-only');

    fs.appendFileSync(logFile, `\n==== ${new Date().toISOString()} montaggio di "${conn.name}" in ${mp}\n`);
    // La password del canale di controllo passa per l'ambiente, non per la riga di comando.
    const proc = spawn(this.bin, args, { stdio: 'ignore', env: { ...process.env, RCLONE_RC_PASS: rcPass } });
    const m = { state: 'mounting', mountpoint: mp, proc, rcPort, rcPass, logFile };
    this.mounts.set(conn.id, m);
    this.emit('change', conn.id, this.status(conn.id));

    proc.on('exit', async (code) => {
      m.dead = true; // da qui lo stato lo decide questo gestore, non watch()
      if (this.mounts.get(conn.id) !== m || m.stopping) return;
      clearInterval(m.poll);
      m.dns?.kill();
      const wasMounted = m.state === 'mounted';
      const err = m.state === 'unmounting' ? null : lastError(logFile) || (code === null ? 'Il collegamento si è interrotto inaspettatamente' : `rclone è terminato (codice ${code})`);
      // Il server è sparito: senza smontaggio forzato il Finder resterebbe bloccato.
      if (wasMounted) await forceUnmount(mp);
      try { fs.rmdirSync(mp); } catch {}
      this.mounts.set(conn.id, { state: err ? 'error' : 'idle', mountpoint: mp, error: err });
      this.emit('change', conn.id, this.status(conn.id));
      if (wasMounted && err) this.emit('lost', conn, err);
    });

    try {
      await waitPort(nfsPort, proc, 45000);
      const reg = await registerHost(conn.name, nfsPort);
      m.dns = reg.proc;
      const opts = `port=${nfsPort},mountport=${nfsPort},tcp,locallocks,intr,deadtimeout=120${conn.readOnly ? ',rdonly' : ''}`;
      // Con il nome personalizzato si riprova qualche volta (il servizio può essere lento a rispondere
      // al primo avvio); solo dopo si ripiega sull'indirizzo locale.
      let r;
      for (let attempt = 1; attempt <= (reg.host === '127.0.0.1' ? 1 : 4); attempt++) {
        // Il primo elenco di Google Drive può richiedere decine di secondi
        r = await run('/sbin/mount_nfs', ['-o', opts, `${reg.host}:/`, mp], 120000);
        if (r.ok) break;
        fs.appendFileSync(logFile, `DriveDock: montaggio come "${reg.host}" non riuscito (tentativo ${attempt}): ${r.stderr.trim()}\n`);
        if (proc.exitCode !== null) break;
        await sleep(2000);
      }
      if (!r.ok && reg.host !== '127.0.0.1' && proc.exitCode === null) {
        r = await run('/sbin/mount_nfs', ['-o', opts, '127.0.0.1:/', mp], 120000);
      }
      if (!r.ok || !isMounted(mp)) throw new Error(cleanErr(r.stderr) || 'Montaggio non riuscito');
    } catch (e) {
      const msg = proc.exitCode !== null ? lastError(logFile) || e.message : e.message;
      m.state = 'unmounting'; // evita la notifica di disconnessione
      proc.kill();
      m.dns?.kill();
      try { fs.rmdirSync(mp); } catch {}
      this.mounts.set(conn.id, { state: 'error', mountpoint: mp, error: msg });
      this.emit('change', conn.id, this.status(conn.id));
      throw new Error(msg);
    }
    m.poll = setInterval(() => this.pollUploads(conn.id), 2000);
    this.setState(conn.id, { state: 'mounted', error: null });
    this.watch(conn, m);
    return mp;
  }

  async rc(id, command) {
    const m = this.mounts.get(id);
    if (!m?.rcPort) throw new Error('non montato');
    const res = await fetch(`http://127.0.0.1:${m.rcPort}/${command}`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`drivedock:${m.rcPass}`).toString('base64') },
      signal: AbortSignal.timeout(5000), // con il server spento rclone può non rispondere neanche qui
    });
    return res.json();
  }

  // File ancora da caricare: quelli in corso e quelli in coda (anche in attesa di un nuovo tentativo).
  async uploadStats(id) {
    try {
      const c = (await this.rc(id, 'vfs/stats')).diskCache || {};
      return { inProgress: c.uploadsInProgress || 0, queued: c.uploadsQueued || 0 };
    } catch (e) {
      return { inProgress: 0, queued: 0, unknown: e.name === 'TimeoutError' };
    }
  }

  async pendingUploads(id) {
    const s = await this.uploadStats(id);
    return s.inProgress + s.queued;
  }

  async pollUploads(id) {
    const m = this.mounts.get(id);
    if (!m || m.state !== 'mounted') return;
    const s = await this.uploadStats(id);
    const n = s.inProgress + s.queued;
    if (s.unknown || m.state !== 'mounted') return;
    if (n !== m.uploads) this.setState(id, { uploads: n });
  }

  // Smonta solo dopo che tutti i file sono stati caricati sul cloud.
  async unmount(id, { force = false } = {}) {
    const m = this.mounts.get(id);
    if (!m || !m.proc) {
      this.mounts.delete(id);
      this.emit('change', id, this.status(id));
      return;
    }
    if (m.state === 'unmounting' && !force) return;
    clearInterval(m.poll);
    this.setState(id, { state: 'unmounting' });
    if (!force) {
      // Aspetta gli upload in corso senza limiti di tempo. Se invece non c'è nulla in caricamento e restano
      // solo file che il servizio continua a rifiutare (es. .DS_Store su Dropbox), dopo un minuto si procede:
      // quei file restano nella cache locale e non vanno persi.
      let idle = 0;
      for (;;) {
        const st = await this.uploadStats(id);
        this.setState(id, { uploads: st.inProgress + st.queued });
        if (!st.unknown && st.inProgress + st.queued === 0) break;
        idle = st.inProgress === 0 ? idle + 1 : 0;
        if (idle >= 60) break;
        // Server irraggiungibile: aspettare non serve, i file restano in cache
        if ((st.unknown || idle >= 3) && !IS_WIN && !(await this.online(id))) break;
        await sleep(1000);
        if (!this.mounts.get(id)?.proc) return;
      }
    }
    if (IS_WIN) {
      // rclone smonta e termina in modo pulito tramite il canale di controllo
      try { await this.rc(id, 'core/quit'); } catch {}
      for (let i = 0; i < 100 && m.proc.exitCode === null; i++) await sleep(100);
      if (m.proc.exitCode === null) m.proc.kill();
      return;
    }
    // Su un server spento lo smontaggio normale non tornerebbe più
    if (!force && !(await this.online(id))) force = true;
    if ((await inMountTable(m.mountpoint)) === false) {
      await this.stopServer(m);
      this.mounts.set(id, { state: 'idle', mountpoint: m.mountpoint });
      this.emit('change', id, this.status(id));
      return;
    }
    const ok = await run('umount', force ? ['-f', m.mountpoint] : [m.mountpoint]);
    if (!ok.ok) {
      if (!force) {
        m.poll = setInterval(() => this.pollUploads(id), 2000);
        this.setState(id, { state: 'mounted' });
        const busy = /busy|in use/i.test(ok.stderr);
        throw Object.assign(new Error(busy ? 'Il disco è in uso da un\'altra applicazione' : ok.stderr.trim() || 'Smontaggio non riuscito'), { busy: true });
      }
      await run('diskutil', ['unmount', 'force', m.mountpoint]);
    }
    // Upload già completati: si chiude il server (SIGTERM, rclone salva la cache) e il nome registrato.
    m.proc.kill('SIGTERM');
    for (let i = 0; i < 50 && m.proc.exitCode === null; i++) await sleep(100);
    if (m.proc.exitCode === null) m.proc.kill('SIGKILL');
    m.dns?.kill();
  }

  async online(id) {
    const target = this.probeTarget(id);
    return !target || reachable(target, this.watchOpts.probeTimeout);
  }

  activeIds() {
    return [...this.mounts.entries()].filter(([, m]) => m.proc && m.proc.exitCode === null).map(([id]) => id);
  }
}

// ------------------------------------------------------------------ utilità
const sleep = (ms, background) =>
  new Promise((r) => {
    const t = setTimeout(r, ms);
    if (background) t.unref?.(); // non tiene in vita il processo
  });

function reachable({ host, port }, timeout) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => {
      clearTimeout(t);
      s.destroy();
      resolve(ok);
    };
    const t = setTimeout(() => done(false), timeout);
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

// Legge la tabella dei montaggi senza toccare il disco (uno stat su un disco bloccato fermerebbe anche DriveDock).
// null = impossibile saperlo.
async function inMountTable(mp) {
  const r = await run('/sbin/mount', []);
  if (!r.ok) return null;
  let real = mp;
  try { real = path.join(fs.realpathSync(path.dirname(mp)), path.basename(mp)); } catch {}
  return r.stdout.split('\n').some((l) => l.includes(` on ${mp} (`) || l.includes(` on ${real} (`));
}

async function forceUnmount(mp) {
  if ((await inMountTable(mp)) === false) return;
  const r = await run('umount', ['-f', mp]);
  if (!r.ok && (await inMountTable(mp)) !== false) await run('diskutil', ['unmount', 'force', mp]);
}

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr: stderr || err?.message || '' })));
}

function isMounted(mp) {
  try {
    return fs.statSync(mp).dev !== fs.statSync(path.dirname(mp)).dev;
  } catch {
    return false;
  }
}

// Montaggi rimasti appesi da una chiusura anomala
async function cleanupStale(mp) {
  await forceUnmount(mp);
}

// ------------------------------------------------------------------ utilità Windows
function winfspInstalled() {
  if (!IS_WIN) return true;
  const dirs = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, 'C:\\Program Files (x86)'].filter(Boolean);
  return dirs.some((d) => fs.existsSync(path.join(d, 'WinFsp', 'bin', 'winfsp-x64.dll')));
}

function freeDriveLetter() {
  for (const l of 'ZYXWVUTSRQPONMLKJIHGFED') if (!fs.existsSync(`${l}:\\`)) return l;
  return null;
}

function usedDriveLetters() {
  return [...'DEFGHIJKLMNOPQRSTUVWXYZ'].filter((l) => fs.existsSync(`${l}:\\`));
}

// Installa WinFsp con il pacchetto ufficiale incluso nell'app (Windows chiede la conferma di amministratore).
function installWinfsp(msi) {
  return new Promise((resolve) => {
    const p = spawn('msiexec.exe', ['/i', msi, '/passive', '/norestart'], { windowsHide: false });
    p.on('exit', (code) => resolve({ ok: winfspInstalled(), code }));
    p.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
}

function waitPort(port, proc, timeout) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (proc.exitCode !== null) return reject(new Error('rclone è terminato durante l\'avvio'));
      if (Date.now() - started > timeout) return reject(new Error('Tempo scaduto durante la connessione al servizio'));
      const s = net.connect(port, '127.0.0.1', () => {
        s.destroy();
        resolve();
      });
      s.on('error', () => setTimeout(attempt, 250));
    };
    attempt();
  });
}

// Registra il nome della connessione come host mDNS visibile solo su questo Mac (dns-sd -lo),
// così il Finder mostra quel nome al posto di "localhost".
function mdnsLabel(name) {
  // Il punto separa le etichette DNS: lo sostituisce con un carattere identico alla vista (U+2024)
  return name.replace(/\./g, '\u2024').replace(/[\\\x00-\x1f]/g, ' ').trim().slice(0, 60) || 'DriveDock';
}

function registerHost(name, port) {
  const label = mdnsLabel(name);
  const host = `${label}.local`;
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn('/usr/bin/dns-sd', ['-lo', '-P', label, '_nfs._tcp', 'local', String(port), host, '127.0.0.1'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return resolve({ host: '127.0.0.1', proc: null });
    }
    let out = '';
    const fail = () => {
      clearTimeout(t);
      proc.kill();
      resolve({ host: '127.0.0.1', proc: null });
    };
    const t = setTimeout(fail, 5000);
    proc.on('error', fail);
    proc.stdout.on('data', (d) => {
      out += d;
      if (/conflict/i.test(out)) return fail();
      // Due conferme: il servizio e il record dell'host
      if ((out.match(/now registered and active/g) || []).length >= 2) {
        clearTimeout(t);
        resolve({ host, proc });
      }
    });
  });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function cleanErr(stderr) {
  const lines = String(stderr || '')
    .split('\n')
    .map((l) => l.replace(/^\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+/, '').replace(/^(ERROR|CRITICAL|Failed to \w+):?\s*/i, '').trim())
    .filter(Boolean);
  return lines[lines.length - 1] || '';
}

function lastError(logFile) {
  try {
    const lines = fs.readFileSync(logFile, 'utf8').split('\n').slice(-40);
    const err = lines.reverse().find((l) => /ERROR|CRITICAL|Fatal/i.test(l));
    return err ? cleanErr(err) : null;
  } catch {
    return null;
  }
}

module.exports = { Rclone, isMounted, winfspInstalled, installWinfsp, usedDriveLetters, IS_WIN };
