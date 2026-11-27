// Migrazione dei dati da MacMount (vecchio nome) a DriveDock, in cartelle temporanee.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateFromMacMount } = require('../src/migrate');

let ok = true;
const check = (n, c) => { console.log((c ? 'OK   ' : 'FAIL ') + n); ok = ok && c; };
const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-appdata-'));
const oldDir = path.join(appData, 'MacMount');
const newDir = path.join(appData, 'DriveDock');

// Nessun MacMount: non fa nulla
check('niente da migrare', migrateFromMacMount(appData, newDir).length === 0 && !fs.existsSync(newDir));

fs.mkdirSync(oldDir);
fs.writeFileSync(path.join(oldDir, 'connections.json'), '[{"id":"c1","name":"NAS"}]', { mode: 0o644 });
fs.writeFileSync(path.join(oldDir, 'rclone.conf'), '[c1]\ntype = smb\n', { mode: 0o644 });
fs.writeFileSync(path.join(oldDir, 'Preferences'), '{}');

const copied = migrateFromMacMount(appData, newDir);
check('copia connessioni e rclone.conf', copied.join() === 'connections.json,rclone.conf');
check('contenuto identico', fs.readFileSync(path.join(newDir, 'rclone.conf'), 'utf8') === '[c1]\ntype = smb\n');
check('permessi 600', (fs.statSync(path.join(newDir, 'rclone.conf')).mode & 0o777) === 0o600 || process.platform === 'win32');
check('altri file ignorati', !fs.existsSync(path.join(newDir, 'Preferences')));
check('vecchi dati lasciati al loro posto', fs.existsSync(path.join(oldDir, 'rclone.conf')));

// Dati DriveDock già presenti: non vanno sovrascritti
fs.writeFileSync(path.join(newDir, 'connections.json'), '[]');
check('non sovrascrive DriveDock', migrateFromMacMount(appData, newDir).length === 0 && fs.readFileSync(path.join(newDir, 'connections.json'), 'utf8') === '[]');

fs.rmSync(appData, { recursive: true, force: true });
console.log(ok ? '\nTUTTI I TEST OK' : '\nCI SONO ERRORI');
process.exit(ok ? 0 : 1);
