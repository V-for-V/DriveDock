// Server che sparisce dalla rete: il disco non deve bloccare chi lo legge e deve tornare da solo.
// Un proxy TCP davanti a un server SFTP simula il NAS irraggiungibile (connessioni mute, porta chiusa).
const { Rclone } = require(process.env.RCLONE_JS || '../src/rclone');
const { byId } = require('../src/services');
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const BIN = path.join(__dirname, '..', 'bin', 'rclone');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exec = (c, a) => new Promise((r) => execFile(c, a, (e, o) => r(o || '')));
const inTable = async (mp) => (await exec('/sbin/mount', [])).includes(path.join(fs.realpathSync(path.dirname(mp)), path.basename(mp)) + ' (');
let ok = true;
const check = (n, c, x = '') => { console.log((c ? 'OK   ' : 'FAIL ') + n + (c || !x ? '' : '  ' + x)); ok = ok && c; };
const until = async (fn, ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(200)) if (await fn()) return true; return false; };

const PORT = 18122, BACK = 18123;
// In un processo a parte: qui si legge e scrive sul disco in modo sincrono, e nello stesso processo il proxy si fermerebbe.
if (process.argv[2] === 'proxy') {
  let socks = [], listener = null;
  process.on('disconnect', () => process.exit());
  process.on('message', (cmd) => {
    if (cmd === 'up') {
      listener = net.createServer((a) => {
        const b = net.connect(BACK, '127.0.0.1');
        a.pipe(b); b.pipe(a);
        for (const s of [a, b]) s.on('error', () => {});
        socks.push(a, b);
      }).listen(PORT, '127.0.0.1', () => process.send('ok'));
    } else {
      for (const s of socks) { s.unpipe(); s.pause(); }
      listener.close();
      setTimeout(() => process.send('ok'), 200);
    }
  });
} else main();

function main() {
const proxy = require('child_process').fork(__filename, ['proxy']);
const tell = (cmd) => new Promise((r) => { proxy.once('message', r); proxy.send(cmd); });
const up = () => tell('up'), down = () => tell('down');

const children = [proxy];
let rc;
async function cleanup() {
  for (const [id, m] of rc?.mounts || []) { await exec('/sbin/umount', ['-f', m.mountpoint]); m.proc?.kill('SIGKILL'); m.dns?.kill(); }
  children.forEach((p) => p.kill('SIGKILL'));
}
// Lettore esterno: come Citrix, un altro processo che elenca la cartella
const reader = (mp) => { const p = spawn('/usr/bin/perl', ['-e', 'opendir(D,$ARGV[0]) or exit 1; my @x=readdir(D); exit 0', mp], { stdio: 'ignore' }); p.done = new Promise((r) => p.on('exit', () => r(true))); children.push(p); return p; };

(async () => {
  const dir = tmp('mm-srv-');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  for (let i = 0; i < 5; i++) { fs.mkdirSync(path.join(dir, `d${i}`)); fs.writeFileSync(path.join(dir, `d${i}`, 'x'), 'x'); }
  children.push(spawn(BIN, ['serve', 'sftp', '--addr', `127.0.0.1:${BACK}`, dir, '--user', 'u', '--pass', 'p', '--config', '/dev/null'], { stdio: 'ignore' }));
  await sleep(1500);
  await up();
  rc = new Rclone({ bin: BIN, dataDir: tmp('mm-data-'), mountBase: tmp('mm-mnt-'), watch: { interval: 2000, failures: 3, retry: 2000 } });
  const r = byId.ftp.toRclone({ protocol: 'sftp', host: '127.0.0.1', port: String(PORT), user: 'u', pass: 'p' });
  await rc.saveRemote('n', r.type, r.params, r.secrets);
  const conn = { id: 'n', name: 'NAS spento', root: '' };
  const events = [];
  rc.on('offline', () => events.push('offline'));

  const mp = await rc.mount(conn);
  check('montaggio con server acceso', await inTable(mp));
  fs.writeFileSync(path.join(mp, 'prima.txt'), 'salvato');
  await until(() => fs.existsSync(path.join(dir, 'prima.txt')), 15000);

  await down();
  fs.writeFileSync(path.join(mp, 'durante.txt'), 'scritto col server spento');
  const p = reader(path.join(mp, 'd3'));
  const t0 = Date.now();
  const freed = await Promise.race([p.done, sleep(40000).then(() => false)]);
  check(`chi legge il disco si sblocca (${((Date.now() - t0) / 1000).toFixed(0)} s)`, freed === true);
  if (!freed) { console.log('     processo ancora bloccato, stato:', (await exec('/bin/ps', ['-o', 'stat=', '-p', String(p.pid)])).trim()); }
  check('disco smontato, stato "offline"', (await until(() => rc.status('n').state === 'offline', 20000)) && !(await inTable(mp)));
  check('avviso emesso una volta', events.length === 1);

  // Montaggio richiesto a server spento: attesa, niente disco
  check('montaggio a server spento rimandato', (await rc.mount(conn)) === null && rc.status('n').state === 'offline' && !(await inTable(mp)));
  const p2 = reader(path.dirname(mp));
  check('cartella dei dischi leggibile subito', (await Promise.race([p2.done, sleep(3000).then(() => false)])) === true);

  // L'utente annulla l'attesa: non deve più ricollegarsi
  await rc.unmount('n');
  await up();
  await sleep(5000);
  check('attesa annullata rispettata', rc.status('n').state === 'idle' && !(await inTable(mp)));

  await down();
  await rc.mount(conn);
  await up();
  check('rimontaggio automatico al ritorno', (await until(() => rc.status('n').state === 'mounted', 30000)) && (await inTable(mp)));
  check('file scritto a server spento poi caricato', await until(() => fs.existsSync(path.join(dir, 'durante.txt')) && fs.readFileSync(path.join(dir, 'durante.txt'), 'utf8') === 'scritto col server spento', 90000));

  // Smontaggio fatto da fuori (Finder, umount): DriveDock se ne accorge e chiude il server
  await exec('/sbin/umount', ['-f', mp]);
  const proc = rc.mounts.get('n').proc;
  check('smontaggio esterno rilevato', (await until(() => rc.status('n').state === 'idle', 20000)) && proc.exitCode !== null);

  // Smontaggio chiesto dall'utente proprio mentre il server è sparito
  await rc.mount(conn);
  await down();
  const t1 = Date.now();
  const done = await Promise.race([rc.unmount('n').then(() => true, () => false), sleep(25000).then(() => false)]);
  check(`smontaggio a server spento (${((Date.now() - t1) / 1000).toFixed(0)} s)`, done && !(await inTable(mp)));

  // Motore bloccato del tutto: interviene deadtimeout del sistema
  if (process.argv.includes('--lento')) {
    await up();
    await rc.mount(conn);
    rc.mounts.get('n').proc.kill('SIGSTOP');
    const p3 = reader(path.join(mp, 'd1'));
    const t2 = Date.now();
    const f = await Promise.race([p3.done, sleep(220000).then(() => false)]);
    check(`motore bloccato: deadtimeout libera i lettori (${((Date.now() - t2) / 1000).toFixed(0)} s)`, f === true);
    rc.mounts.get('n').proc?.kill('SIGCONT');
  }

  await cleanup();
  console.log(ok ? '\nTUTTI I TEST OK' : '\nCI SONO ERRORI');
  process.exit(ok ? 0 : 1);
})().catch(async (e) => { console.error(e); await cleanup(); process.exit(1); });
}
