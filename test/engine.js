// Test end-to-end: server WebDAV/SFTP/FTP locali (serviti da rclone), montaggio NFS, scrittura, smontaggio.
const { Rclone, isMounted } = require('../src/rclone');
const { byId } = require('../src/services');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const BIN = path.join(__dirname, '..', 'bin', 'rclone');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = true;
const check = (n, c, x = '') => { console.log((c ? 'OK   ' : 'FAIL ') + n + (c ? '' : '  ' + x)); ok = ok && c; };

let rcRef = null;
const children = [];
async function cleanup() {
  for (const id of rcRef ? [...rcRef.mounts.keys()] : []) await rcRef.unmount(id, { force: true }).catch(() => {});
  children.forEach((p) => p.kill());
}

(async () => {
  const data = tmp('mm-data-');
  const mountBase = tmp('mm-mnt-');
  const rc = new Rclone({ bin: BIN, dataDir: data, mountBase });
  rcRef = rc;
  const servers = [];
  const PASS = 'Pa$$ w0rd "segreta"';

  const cases = [
    { svc: 'webdav', serve: ['serve', 'webdav', '--addr', '127.0.0.1:18080'], values: { url: 'http://127.0.0.1:18080', vendor: 'other', user: 'mario', pass: PASS } },
    { svc: 'ftp', serve: ['serve', 'sftp', '--addr', '127.0.0.1:18022'], values: { protocol: 'sftp', host: '127.0.0.1', port: '18022', user: 'mario', pass: PASS } },
    { svc: 'ftp', serve: ['serve', 'ftp', '--addr', '127.0.0.1:18021', '--passive-port', '30000-30100'], values: { protocol: 'ftp', host: '127.0.0.1', port: '18021', user: 'mario', pass: PASS } },
  ];

  for (const [i, c] of cases.entries()) {
    const dir = tmp('mm-srv-');
    fs.writeFileSync(path.join(dir, 'esistente.txt'), 'dal server\n');
    fs.mkdirSync(path.join(dir, 'Documenti'));
    const p = spawn(BIN, [...c.serve, dir, '--user', 'mario', '--pass', PASS, '--config', '/dev/null'], { stdio: 'ignore' });
    servers.push(p);
    children.push(p);
    await sleep(1500);
    const label = c.svc === 'webdav' ? 'WebDAV' : c.values.protocol.toUpperCase();
    const name = `t${i}`;
    const r = byId[c.svc].toRclone(c.values);
    await rc.saveRemote(name, r.type, r.params, r.secrets);
    const conf = fs.readFileSync(rc.conf, 'utf8');
    check(`${label}: password non salvata in chiaro`, !conf.includes(PASS));
    check(`${label}: file config con permessi 600`, (fs.statSync(rc.conf).mode & 0o777) === 0o600);

    try {
      await rc.test(name, '');
      check(`${label}: credenziali verificate`, true);
    } catch (e) {
      check(`${label}: credenziali verificate`, false, e.message);
      continue;
    }

    // password errata deve fallire
    const bad = byId[c.svc].toRclone({ ...c.values, pass: 'sbagliata' });
    await rc.saveRemote(name + 'bad', bad.type, bad.params, bad.secrets);
    check(`${label}: password errata rifiutata`, await rc.test(name + 'bad', '').then(() => false, () => true));

    const conn = { id: name, name: `Prova ${label}`, root: '' };
    let mp;
    try {
      mp = await rc.mount(conn);
    } catch (e) {
      check(`${label}: montaggio`, false, e.message);
      continue;
    }
    check(`${label}: montaggio`, isMounted(mp));
    check(`${label}: lettura file remoto`, fs.readFileSync(path.join(mp, 'esistente.txt'), 'utf8') === 'dal server\n');
    const big = crypto.randomBytes(2 * 1024 * 1024 + 17);
    fs.writeFileSync(path.join(mp, 'Documenti', 'caricato.bin'), big);
    fs.mkdirSync(path.join(mp, 'Nuova cartella'));
    fs.writeFileSync(path.join(mp, 'Nuova cartella', 'nota.txt'), 'ciao àèì\n');
    fs.renameSync(path.join(mp, 'esistente.txt'), path.join(mp, 'rinominato.txt'));
    await rc.unmount(name);
    check(`${label}: smontaggio`, !isMounted(mp) && rc.status(name).state === 'idle');
    const up = path.join(dir, 'Documenti', 'caricato.bin');
    check(`${label}: file caricato sul server (2 MB)`, fs.existsSync(up) && fs.readFileSync(up).equals(big));
    check(`${label}: cartella e UTF-8`, fs.existsSync(path.join(dir, 'Nuova cartella', 'nota.txt')) && fs.readFileSync(path.join(dir, 'Nuova cartella', 'nota.txt'), 'utf8') === 'ciao àèì\n');
    check(`${label}: rinomina`, fs.existsSync(path.join(dir, 'rinominato.txt')) && !fs.existsSync(path.join(dir, 'esistente.txt')));
  }

  // Nome mostrato dal Finder: il server del montaggio deve essere il nome della connessione
  for (const nm of ['Archivio Test', 'cloud.example.com', 'Società È Ok']) {
    const conn = { id: 't0', name: nm, root: '' };
    const mp = await rc.mount(conn);
    const line = (await new Promise((r) => require('child_process').execFile('mount', (e, o) => r(o)))).split('\n').find((l) => l.includes(` on ${path.join(fs.realpathSync(path.dirname(mp)), path.basename(mp))} (`)) || '';
    const label = nm.replace(/\./g, '\u2024');
    check(`nome nel Finder "${nm}"`, line.startsWith(`${label}.local:/`), line);
    // blocco dei file (usato da Office, Pages…)
    const fd = fs.openSync(path.join(mp, 'lock.txt'), 'w');
    const lock = require('child_process').spawnSync('/usr/bin/perl', ['-e', 'use Fcntl ":flock"; open(F,">>",$ARGV[0]) or die; flock(F, LOCK_EX|LOCK_NB) or die "nolock"; print "ok"', path.join(mp, 'lock.txt')], { timeout: 10000 });
    fs.closeSync(fd);
    check(`blocco file su "${nm}"`, String(lock.stdout) === 'ok', String(lock.stderr));
    await rc.unmount('t0');
    check(`smontaggio "${nm}"`, !isMounted(mp));
  }

  // Server che si chiude all'improvviso: il disco va smontato, non deve restare bloccato
  {
    const conn = { id: 't0', name: 'Crash test', root: '' };
    const mp = await rc.mount(conn);
    rc.mounts.get('t0').proc.kill('SIGKILL');
    for (let i = 0; i < 30 && (isMounted(mp) || rc.status('t0').state === 'mounted'); i++) await sleep(500);
    check('disconnessione gestita', !isMounted(mp) && rc.status('t0').state === 'error');
  }

  // Un file rifiutato dal servizio (come .DS_Store su Dropbox) non deve bloccare lo smontaggio
  {
    const blocked = tmp('mm-blk-');
    fs.writeFileSync(path.join(data, 'rclone.conf'), fs.readFileSync(rc.conf, 'utf8') + `\n[blk]\ntype = alias\nremote = ${blocked}/sola-lettura\n`);
    fs.mkdirSync(path.join(blocked, 'sola-lettura'));
    const conn = { id: 'blk', name: 'Blocco test', root: '' };
    const mp = await rc.mount(conn);
    fs.chmodSync(path.join(blocked, 'sola-lettura'), 0o555); // il "cloud" rifiuta ogni scrittura
    fs.writeFileSync(path.join(mp, '.DS_Store'), 'x');
    await sleep(6000);
    const t0 = Date.now();
    await rc.unmount('blk');
    const secs = (Date.now() - t0) / 1000;
    fs.chmodSync(path.join(blocked, 'sola-lettura'), 0o755);
    check(`file rifiutato non blocca lo smontaggio (${secs.toFixed(0)} s)`, !isMounted(mp) && secs < 70);
  }

  // Sottocartella remota e sola lettura
  {
    const conn = { id: 't0', name: 'Solo lettura', root: 'Documenti', readOnly: true };
    const mp = await rc.mount(conn);
    check('sottocartella remota', fs.existsSync(path.join(mp, 'caricato.bin')));
    let denied = false;
    try { fs.writeFileSync(path.join(mp, 'x.txt'), 'x'); } catch { denied = true; }
    check('sola lettura', denied);
    await rc.unmount('t0');
  }

  // Errore di montaggio leggibile
  await rc.saveRemote('dead', 'webdav', { url: 'http://127.0.0.1:1', vendor: 'other' }, []);
  const err = await rc.test('dead', '').then(() => null, (e) => e.message);
  check('errore di connessione leggibile', !!err && err.length < 300, err);

  await cleanup();
  console.log(ok ? '\nTUTTI I TEST OK' : '\nCI SONO ERRORI');
  process.exit(ok ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); process.exit(1); });
