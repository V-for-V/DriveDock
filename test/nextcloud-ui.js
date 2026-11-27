// Verifica dall'interfaccia: errore che sparisce modificando i campi e URL Nextcloud completato da solo.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-nc-ud-'));
app.setPath('userData', ud);
// Server finto con la struttura di Nextcloud: /remote.php/dav/files/mario/
const srv = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-nc-srv-'));
fs.mkdirSync(path.join(srv, 'remote.php', 'dav', 'files', 'mario'), { recursive: true });
fs.writeFileSync(path.join(srv, 'remote.php', 'dav', 'files', 'mario', 'Benvenuto.txt'), 'ciao');
const dav = spawn(path.join(__dirname, '..', 'bin', 'rclone'), ['serve', 'webdav', srv, '--addr', '127.0.0.1:18095', '--user', 'mario', '--pass', 'pw', '--config', '/dev/null'], { stdio: 'ignore' });
require('../src/main.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  await wait(2000);
  const w = BrowserWindow.getAllWindows()[0];
  const js = (c) => w.webContents.executeJavaScript(c);
  const set = (label, v) => js(`(() => { const i=[...document.querySelectorAll('.form label.l')].find(x=>x.textContent==='${label}').nextElementSibling; i.value=${JSON.stringify(v)}; i.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  const err = () => js(`document.querySelector('.error-msg')?.textContent || ''`);
  await js(`[...document.querySelectorAll('.tile')].find(t => t.textContent.includes('WebDAV')).click()`);
  await wait(300);
  await js(`document.querySelector('.form input').value='Nextcloud prova'; document.querySelector('.form input').dispatchEvent(new Event('input',{bubbles:true}))`);
  await js(`(() => { const s=document.querySelector('.form select'); s.value='nextcloud'; s.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await wait(200);
  await set('URL', 'http://127.0.0.1:18095');
  // 1) senza utente: errore
  await js(`document.querySelectorAll('.checks input')[2].checked=false`);
  await js(`[...document.querySelectorAll('.foot .btn.primary')].pop().click()`);
  let e1 = '';
  for (let i = 0; i < 20 && !e1; i++) { await wait(300); e1 = await err(); }
  console.log('Errore senza utente:', e1 ? 'mostrato' : 'NO');
  // 2) modificando un campo l'errore sparisce
  await set('Utente', 'mario');
  console.log('Errore dopo la modifica:', (await err()) === '' ? 'sparito' : 'ANCORA VISIBILE');
  await set('Password', 'pw');
  await js(`[...document.querySelectorAll('.foot .btn.primary')].pop().click()`);
  let st = '';
  for (let i = 0; i < 40; i++) { await wait(500); st = await js(`document.querySelector('.status b')?.textContent || ''`); if (st.startsWith('Montato') || (await err())) break; }
  console.log('Stato:', st || (await err()));
  const mp = path.join(os.homedir(), 'CloudMounts', 'Nextcloud prova');
  console.log('File visti nel disco:', fs.existsSync(mp) ? fs.readdirSync(mp) : 'nessuno');
  console.log('URL salvato:', /url = (.*)/.exec(fs.readFileSync(path.join(ud, 'rclone.conf'), 'utf8'))?.[1]);
  await js(`[...document.querySelectorAll('.status .btn')].find(b => b.textContent === 'Smonta')?.click()`);
  for (let i = 0; i < 30; i++) { await wait(500); if (!fs.existsSync(mp)) break; }
  dav.kill();
  fs.rmSync(ud, { recursive: true, force: true });
  fs.rmSync(srv, { recursive: true, force: true });
  app.exit(0);
});
