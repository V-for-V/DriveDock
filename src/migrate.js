// L'app si chiamava MacMount: al primo avvio di DriveDock copia connessioni e account
// (rclone.conf con token e password offuscate), così chi aggiorna non deve riconfigurare tutto.
const fs = require('fs');
const path = require('path');

const FILES = ['connections.json', 'rclone.conf'];

// Restituisce l'elenco dei file copiati (vuoto se non serviva o non c'era nulla da copiare).
function migrateFromMacMount(appData, userData) {
  const src = path.join(appData, 'MacMount');
  if (fs.existsSync(path.join(userData, 'connections.json'))) return [];
  if (!fs.existsSync(path.join(src, 'connections.json'))) return [];
  fs.mkdirSync(userData, { recursive: true });
  const copied = [];
  for (const f of FILES) {
    if (!fs.existsSync(path.join(src, f))) continue;
    fs.copyFileSync(path.join(src, f), path.join(userData, f));
    fs.chmodSync(path.join(userData, f), 0o600);
    copied.push(f);
  }
  return copied;
}

module.exports = { migrateFromMacMount };
