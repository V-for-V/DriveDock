// Avvia l'app reale, crea una connessione WebDAV dal modulo e cattura le schermate.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const out = process.argv[process.argv.length - 1];
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'drivedock-ud-'));
app.setPath('userData', ud);
const srv = fs.mkdtempSync(path.join(os.tmpdir(), 'drivedock-srv-'));
fs.mkdirSync(path.join(srv, 'Progetti'));
fs.writeFileSync(path.join(srv, 'Progetti', 'offerta.pdf'), 'x');
fs.writeFileSync(path.join(srv, 'leggimi.txt'), 'ciao dal cloud\n');
const dav = spawn(path.join(__dirname, '..', 'bin', 'rclone'), ['serve', 'webdav', srv, '--addr', '127.0.0.1:18090', '--user', 'mario', '--pass', 'segreta', '--config', '/dev/null'], { stdio: 'ignore' });
require('../src/main.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = async (w, n) => fs.writeFileSync(path.join(out, n), (await w.webContents.capturePage()).toPNG());
app.whenReady().then(async () => {
  await wait(2000);
  const w = BrowserWindow.getAllWindows()[0];
  await snap(w, 'grid.png');
  const js = (c) => w.webContents.executeJavaScript(c);
  await js(`[...document.querySelectorAll('.tile')].find(t => t.textContent.includes('WebDAV')).click()`);
  await wait(300);
  await js(`(() => {
    const set = (label, v) => { const l = [...document.querySelectorAll('.form label.l')].find(x => x.textContent === label); const i = l.nextElementSibling; i.value = v; i.dispatchEvent(new Event('input')); };
    const name = document.querySelector('.form input'); name.value = 'Archivio Test';
    set('URL', 'http://127.0.0.1:18090'); set('Utente', 'mario'); set('Password', 'segreta');
    document.querySelectorAll('.checks input')[2].checked = false;
  })()`);
  await wait(200);
  await js(`(() => { const l = [...document.querySelectorAll('.form label.l')].find(x => x.textContent === 'URL'); const i = l.nextElementSibling; i.value='http://127.0.0.1:18090'; i.dispatchEvent(new Event('input')); for (const [lab,v] of [['Utente','mario'],['Password','segreta']]) { const x=[...document.querySelectorAll('.form label.l')].find(y=>y.textContent===lab).nextElementSibling; x.value=v; x.dispatchEvent(new Event('input')); } })()`);
  await snap(w, 'form.png');
  await js(`[...document.querySelectorAll('.foot .btn.primary')].pop().click()`);
  for (let i = 0; i < 40; i++) {
    await wait(500);
    const st = await js(`document.querySelector('.status b')?.textContent || document.querySelector('.error-msg')?.textContent || ''`);
    if (/^Montato/.test(st) || /error-msg/.test('') || st.length > 40) { console.log('STATO:', st); break; }
  }
  await wait(1500);
  await snap(w, 'mounted.png');
  const mp = path.join(os.homedir(), 'CloudMounts', 'Archivio Test');
  if (!fs.existsSync(mp)) { console.log('ERRORE UI:', await js(`document.querySelector('.error-msg')?.textContent`)); dav.kill(); return app.exit(1); }
  console.log('FILE NEL DISCO:', fs.readdirSync(mp));
  fs.writeFileSync(path.join(mp, 'dal-finder.txt'), 'scritto dal Mac\n');
  await js(`[...document.querySelectorAll('.tile')].length`).then((n) => console.log('tile nella griglia:', n));
  // smontaggio tramite il pulsante, con attesa upload
  await js(`[...document.querySelectorAll('.status .btn')].find(b => b.textContent === 'Smonta').click()`);
  for (let i = 0; i < 40; i++) { await wait(500); if (!fs.existsSync(mp) || fs.statSync(mp).dev === fs.statSync(path.dirname(mp)).dev) break; }
  await wait(800);
  console.log('SMONTATO:', !fs.existsSync(mp) || fs.statSync(mp).dev === fs.statSync(path.dirname(mp)).dev);
  console.log('CARICATO SUL SERVER:', fs.existsSync(path.join(srv, 'dal-finder.txt')) && fs.readFileSync(path.join(srv, 'dal-finder.txt'), 'utf8'));
  console.log('PASSWORD IN CHIARO:', fs.readFileSync(path.join(ud, 'rclone.conf'), 'utf8').includes('segreta') || fs.readFileSync(path.join(ud, 'connections.json'), 'utf8').includes('segreta'));
  await snap(w, 'unmounted.png');
  dav.kill();
  app.exit(0);
});
