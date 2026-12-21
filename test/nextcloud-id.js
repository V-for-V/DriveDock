// Nextcloud con login via email: l'ID utente va chiesto al server (OCS) e usato nel percorso WebDAV.
const http = require('http');
const { webdavUrl, nextcloudUserId } = require('../src/services');

let ok = true;
const check = (n, c, x = '') => { console.log((c ? 'OK   ' : 'FAIL ') + n + (c ? '' : '  ' + x)); ok = ok && c; };

const LOGIN = 'mario.rossi@esempio.it';
let requests = 0;
const srv = http.createServer((req, res) => {
  requests++;
  const auth = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
  if (!req.url.startsWith('/ocs/v2.php/cloud/user')) return res.writeHead(404).end();
  if (auth === `${LOGIN}:troppi`) return res.writeHead(429).end();
  if (auth !== `${LOGIN}:giusta`) return res.writeHead(401).end();
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ocs: { data: { id: 'mrossi' } } }));
});

srv.listen(18096, '127.0.0.1', async () => {
  const base = { url: 'http://127.0.0.1:18096', vendor: 'nextcloud', user: LOGIN };
  try {
    const id = await nextcloudUserId({ ...base, pass: 'giusta' });
    check('ID utente letto dal server', id === 'mrossi', id);
    check('URL WebDAV con l\'ID e non con l\'email', webdavUrl({ ...base, ncUser: id }) === 'http://127.0.0.1:18096/remote.php/dav/files/mrossi', webdavUrl({ ...base, ncUser: id }));
    check('senza ID resta il login', webdavUrl(base).endsWith('/dav/files/mario.rossi%40esempio.it'));

    requests = 0;
    const e401 = await nextcloudUserId({ ...base, pass: 'sbagliata' }).catch((e) => e);
    check('password errata segnalata', /login failed/.test(e401?.message), String(e401));
    check('una sola richiesta per tentativo', requests === 1, String(requests));

    const e429 = await nextcloudUserId({ ...base, pass: 'troppi' }).catch((e) => e);
    check('blocco 429 segnalato', /429/.test(e429?.message), String(e429));

    check('URL WebDAV già completo: nessuna richiesta', (await nextcloudUserId({ ...base, url: base.url + '/remote.php/dav/files/x', pass: 'giusta' })) === null);
    check('server non raggiungibile: si usa il login', (await nextcloudUserId({ ...base, url: 'http://127.0.0.1:1', pass: 'giusta' })) === null);
  } catch (e) {
    check('eccezione inattesa', false, e.stack);
  }
  srv.close();
  console.log(ok ? '\nTUTTI I TEST OK' : '\nCI SONO ERRORI');
  process.exit(ok ? 0 : 1);
});
