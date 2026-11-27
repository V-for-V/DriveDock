// Mostra l'interfaccia come su Windows (piattaforma simulata) per controllare le schermate dedicate.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const out = process.argv[process.argv.length - 1];
const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-win-ud-'));
app.setPath('userData', ud);
fs.writeFileSync(path.join(ud, 'connections.json'), JSON.stringify([
  { id: 'c1', service: 'drive', name: 'Il mio Drive', values: {}, root: '', autoMount: false, driveLetter: 'G', description: 'Google Drive' },
  { id: 'c2', service: 'webdav', name: 'cloud.example.com', values: { url: 'cloud.example.com', vendor: 'nextcloud', user: 'mario' }, root: '', autoMount: false, description: 'cloud.example.com' },
  { id: 'c3', service: 'dropbox', name: 'Dropbox', values: {}, root: '', autoMount: false, description: 'Dropbox' },
]));
require('../src/main.js');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const snap = async (w, n) => fs.writeFileSync(path.join(out, n), (await w.webContents.capturePage()).toPNG());
app.whenReady().then(async () => {
  await wait(300);
  let winfsp = false;
  ipcMain.removeHandler('init');
  ipcMain.handle('init', () => ({ platform: 'win32', winfsp, services: require('../src/services').publicServices(), connections: [], mountBase: 'Esplora file', openAtLogin: false }));
  ipcMain.removeHandler('drives:used');
  ipcMain.handle('drives:used', () => ['C', 'D', 'Z']);
  const w = BrowserWindow.getAllWindows()[0];
  w.reload();
  await wait(1500);
  await snap(w, 'win-winfsp.png');
  winfsp = true;
  ipcMain.removeHandler('init');
  const conns = JSON.parse(fs.readFileSync(path.join(ud, 'connections.json'))).map((c) => ({ ...c, status: c.id === 'c2' ? { state: 'mounted', mountpoint: 'Y:', uploads: 0 } : { state: 'idle' }, mountpoint: c.driveLetter ? c.driveLetter + ':' : '', authorized: true }));
  ipcMain.handle('init', () => ({ platform: 'win32', winfsp: true, services: require('../src/services').publicServices(), connections: conns, mountBase: 'Esplora file', openAtLogin: false }));
  ipcMain.removeHandler('conn:about');
  ipcMain.handle('conn:about', () => ({ total: 1099511627776, used: 412316860416, free: 687194767360 }));
  w.reload();
  await wait(1500);
  await w.webContents.executeJavaScript(`[...document.querySelectorAll('.conn')][1].click()`);
  await wait(600);
  await snap(w, 'win-conn.png');
  await w.webContents.executeJavaScript(`document.querySelector('#panel').scrollTop = 9999`);
  await wait(200);
  await snap(w, 'win-conn-bottom.png');
  fs.rmSync(ud, { recursive: true, force: true });
  app.exit(0);
});
