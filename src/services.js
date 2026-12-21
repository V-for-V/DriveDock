// Servizi supportati: campi del modulo e traduzione nei parametri di rclone.
// Campo: { key, label, type: text|password|number|select|file|check, options, placeholder, required, help, showIf: {campo: valore} }

const ROOT_FIELD = { key: 'root', label: 'Cartella remota', placeholder: 'Vuoto = cartella principale', help: 'Monta solo questa sottocartella, es. Documenti/Lavoro' };

// Completa l'URL WebDAV: aggiunge https:// e, per Nextcloud/ownCloud, il percorso standard.
function webdavUrl(v) {
  let url = String(v.url || '').trim();
  if (!url) return url;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  url = url.replace(/\/+$/, '');
  // ncUser è l'ID interno di Nextcloud, che può essere diverso dal nome di login (es. l'email)
  const user = encodeURIComponent(String(v.ncUser || v.user || '').trim());
  if (v.vendor === 'nextcloud' && !/\/remote\.php\/dav\/files\//.test(url)) {
    // Accetta anche l'indirizzo vecchio .../remote.php/webdav
    const base = nextcloudBase(url);
    if (user) url = `${base}/remote.php/dav/files/${user}`;
  } else if (v.vendor === 'owncloud' && !/\/remote\.php\//.test(url)) {
    url = `${url}/remote.php/webdav`;
  }
  return url;
}

const nextcloudBase = (url) => url.replace(/\/remote\.php(\/(web)?dav)?$/, '');

// Chiede a Nextcloud l'ID dell'utente con cui si accede (una sola richiesta, così un errore
// non moltiplica i tentativi falliti che fanno scattare la protezione anti-forzatura).
// Restituisce null se il server non risponde come Nextcloud: si usa allora il nome di login.
async function nextcloudUserId(v) {
  let url = String(v.url || '').trim();
  if (!url || !v.user || !v.pass || /\/remote\.php\/dav\/files\//.test(url)) return null;
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const base = nextcloudBase(url.replace(/\/+$/, ''));
  let r;
  try {
    r = await fetch(`${base}/ocs/v2.php/cloud/user?format=json`, {
      headers: { 'OCS-APIRequest': 'true', Accept: 'application/json', Authorization: 'Basic ' + Buffer.from(`${v.user}:${v.pass}`).toString('base64') },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    return null;
  }
  if (r.status === 429) throw new Error('429 Too Many Requests');
  if (r.status === 401) throw new Error('nextcloud login failed: 401');
  if (!r.ok) return null;
  try {
    return (await r.json())?.ocs?.data?.id || null;
  } catch {
    return null;
  }
}

const oauthFields = (extra = []) => [...extra, ROOT_FIELD];

const SERVICES = [
  {
    id: 'ftp',
    label: 'FTP & SFTP',
    group: 1,
    fields: [
      {
        key: 'protocol',
        label: 'Protocollo',
        type: 'select',
        default: 'sftp',
        options: [
          ['sftp', 'SFTP (SSH)'],
          ['ftp', 'FTP'],
          ['ftpes', 'FTP con TLS esplicito'],
          ['ftps', 'FTP con TLS implicito'],
        ],
      },
      { key: 'host', label: 'Server', placeholder: 'es. ftp.esempio.it', required: true },
      { key: 'port', label: 'Porta', type: 'number', placeholder: 'predefinita' },
      { key: 'user', label: 'Utente' },
      { key: 'pass', label: 'Password', type: 'password' },
      { key: 'key_file', label: 'Chiave privata', type: 'file', placeholder: 'facoltativa, es. ~/.ssh/id_ed25519', showIf: { protocol: 'sftp' } },
      ROOT_FIELD,
    ],
    toRclone(v) {
      if (v.protocol === 'sftp') {
        return { type: 'sftp', params: { host: v.host, port: v.port || '', user: v.user, pass: v.pass, key_file: v.key_file || '', shell_type: 'unix' }, secrets: ['pass'] };
      }
      const p = { host: v.host, port: v.port || '', user: v.user || 'anonymous', pass: v.pass };
      if (v.protocol === 'ftpes') p.explicit_tls = 'true';
      if (v.protocol === 'ftps') p.tls = 'true';
      return { type: 'ftp', params: p, secrets: ['pass'] };
    },
    describe: (v) => `${(v.protocol || 'sftp').toUpperCase().replace('FTPES', 'FTPS')} · ${v.host || ''}`,
  },
  {
    id: 'smb',
    label: 'NAS (SMB)',
    group: 1,
    fields: [
      { key: 'host', label: 'Server', placeholder: 'es. 192.168.1.10 oppure nas.local', required: true },
      { key: 'user', label: 'Utente', required: true },
      { key: 'pass', label: 'Password', type: 'password', required: true },
      { key: 'domain', label: 'Dominio', placeholder: 'WORKGROUP', advanced: true },
      { key: 'port', label: 'Porta', type: 'number', placeholder: '445', advanced: true },
      { key: 'root', label: 'Cartella condivisa', placeholder: 'Vuoto = tutte le condivisioni', help: 'Nome della condivisione, anche con sottocartella: es. Public oppure Public/Foto' },
    ],
    // L'accesso ospite non è supportato da rclone: servono utente e password del NAS
    toRclone: (v) => ({
      type: 'smb',
      params: { host: v.host, user: v.user, pass: v.pass, domain: v.domain || '', port: v.port || '', hide_special_share: 'true' },
      secrets: ['pass'],
    }),
    describe: (v) => `SMB · ${v.host || ''}`,
  },
  {
    id: 's3',
    label: 'Amazon S3',
    group: 1,
    fields: [
      { key: 'access_key_id', label: 'Access Key ID', required: true },
      { key: 'secret_access_key', label: 'Secret Access Key', type: 'password', required: true },
      { key: 'region', label: 'Regione', placeholder: 'es. eu-south-1', default: 'eu-west-1' },
      { key: 'endpoint', label: 'Endpoint personalizzato', placeholder: 'facoltativo, per servizi compatibili S3 (Wasabi, MinIO…)' },
      { key: 'root', label: 'Bucket / cartella', placeholder: 'Vuoto = tutti i bucket', help: 'es. mio-bucket oppure mio-bucket/backup' },
    ],
    toRclone: (v) => ({
      type: 's3',
      params: {
        provider: v.endpoint ? 'Other' : 'AWS',
        access_key_id: v.access_key_id,
        secret_access_key: v.secret_access_key,
        region: v.region || '',
        endpoint: v.endpoint || '',
        env_auth: 'false',
      },
      secrets: [],
    }),
    describe: () => 'Amazon S3',
  },
  {
    id: 'b2',
    label: 'Backblaze',
    group: 1,
    fields: [
      { key: 'account', label: 'Key ID', required: true },
      { key: 'key', label: 'Application Key', type: 'password', required: true },
      { key: 'root', label: 'Bucket / cartella', placeholder: 'Vuoto = tutti i bucket' },
    ],
    toRclone: (v) => ({ type: 'b2', params: { account: v.account, key: v.key }, secrets: [] }),
    describe: () => 'Backblaze B2',
  },
  {
    id: 'swift',
    label: 'OpenStack Swift',
    group: 1,
    fields: [
      { key: 'auth', label: 'URL di autenticazione', placeholder: 'https://auth.cloud.ovh.net/v3', required: true },
      { key: 'user', label: 'Utente', required: true },
      { key: 'key', label: 'Password / API key', type: 'password', required: true },
      { key: 'tenant', label: 'Tenant / progetto' },
      { key: 'domain', label: 'Dominio utente', placeholder: 'es. Default' },
      { key: 'region', label: 'Regione' },
      { key: 'auth_version', label: 'Versione autenticazione', type: 'select', default: '3', options: [['3', 'v3'], ['2', 'v2'], ['1', 'v1']] },
      { key: 'root', label: 'Container / cartella', placeholder: 'Vuoto = tutti i container' },
    ],
    toRclone: (v) => ({
      type: 'swift',
      params: { auth: v.auth, user: v.user, key: v.key, tenant: v.tenant || '', domain: v.domain || '', region: v.region || '', auth_version: v.auth_version || '3', env_auth: 'false' },
      secrets: [],
    }),
    describe: () => 'OpenStack Swift',
  },
  {
    id: 'dropbox',
    label: 'Dropbox',
    group: 2,
    oauth: true,
    fields: oauthFields(),
    toRclone: () => ({ type: 'dropbox', params: {}, secrets: [] }),
    describe: () => 'Dropbox',
  },
  {
    id: 'drive',
    label: 'Google Drive',
    group: 2,
    oauth: true,
    fields: oauthFields([
      { key: 'client_id', label: 'Client ID (facoltativo)', advanced: true, help: 'Consigliato: il client ID condiviso di rclone per Google viene ritirato nel 2026. Crea il tuo su console.cloud.google.com e pubblica l\'app "In produzione": in modalità "Test" Google fa scadere l\'accesso dopo 7 giorni.' },
      { key: 'client_secret', label: 'Client secret (facoltativo)', type: 'password', advanced: true },
      { key: 'shared', label: 'Includi "Condivisi con me" al posto di "Il mio Drive"', type: 'check', advanced: true },
    ]),
    toRclone: (v) => ({
      type: 'drive',
      params: { scope: 'drive', client_id: v.client_id || '', client_secret: v.client_secret || '', shared_with_me: v.shared ? 'true' : '' },
      secrets: [],
    }),
    describe: () => 'Google Drive',
  },
  {
    id: 'onedrive',
    label: 'OneDrive',
    group: 2,
    oauth: true,
    fields: oauthFields(),
    toRclone: () => ({ type: 'onedrive', params: {}, secrets: [] }),
    describe: () => 'OneDrive',
  },
  {
    id: 'box',
    label: 'Box',
    group: 2,
    oauth: true,
    fields: oauthFields(),
    toRclone: () => ({ type: 'box', params: {}, secrets: [] }),
    describe: () => 'Box',
  },
  {
    id: 'mega',
    label: 'Mega',
    group: 2,
    fields: [
      { key: 'user', label: 'Email', required: true },
      { key: 'pass', label: 'Password', type: 'password', required: true },
      ROOT_FIELD,
    ],
    toRclone: (v) => ({ type: 'mega', params: { user: v.user, pass: v.pass }, secrets: ['pass'] }),
    describe: () => 'Mega',
  },
  {
    id: 'webdav',
    label: 'WebDAV',
    group: 2,
    fields: [
      { key: 'url', label: 'URL', placeholder: 'es. cloud.esempio.it', required: true, help: 'Per Nextcloud e ownCloud basta l\'indirizzo del server: il percorso WebDAV viene completato da solo.' },
      {
        key: 'vendor',
        label: 'Tipo di server',
        type: 'select',
        default: 'other',
        options: [
          ['other', 'Generico'],
          ['nextcloud', 'Nextcloud'],
          ['owncloud', 'ownCloud'],
          ['sharepoint', 'SharePoint'],
          ['fastmail', 'Fastmail'],
        ],
      },
      { key: 'user', label: 'Utente' },
      { key: 'pass', label: 'Password', type: 'password' },
      ROOT_FIELD,
    ],
    toRclone: (v) => ({ type: 'webdav', params: { url: webdavUrl(v), vendor: v.vendor || 'other', user: v.user || '', pass: v.pass }, secrets: ['pass'] }),
    describe: (v) => {
      try {
        return new URL(webdavUrl(v)).host;
      } catch {
        return 'WebDAV';
      }
    },
  },
  {
    id: 'pcloud',
    label: 'pCloud',
    group: 2,
    oauth: true,
    fields: oauthFields(),
    toRclone: () => ({ type: 'pcloud', params: {}, secrets: [] }),
    describe: () => 'pCloud',
  },
];

const byId = Object.fromEntries(SERVICES.map((s) => [s.id, s]));

// Versione serializzabile da mandare all'interfaccia.
function publicServices() {
  return SERVICES.map((s) => ({ id: s.id, label: s.label, group: s.group, oauth: !!s.oauth, fields: s.fields }));
}

module.exports = { SERVICES, byId, publicServices, webdavUrl, nextcloudUserId };
