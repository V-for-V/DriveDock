// Icone a forma di disco per ogni servizio (SVG disegnati a mano, glifi semplificati).
const ICONS = (() => {
  const drive = (id, c1, c2, glyph, light = false) => `
<svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="g-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
    <linearGradient id="l-${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9d9de"/><stop offset="1" stop-color="#8e8e95"/></linearGradient>
  </defs>
  <path d="M7 48h50v6a5 5 0 0 1-5 5H12a5 5 0 0 1-5-5z" fill="url(#l-${id})"/>
  <rect x="7" y="5" width="50" height="46" rx="7" fill="url(#g-${id})"/>
  <rect x="7.5" y="5.5" width="49" height="45" rx="6.5" fill="none" stroke="${light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.28)'}"/>
  <rect x="11" y="53" width="8" height="2" rx="1" fill="#5b5b62" opacity=".55"/>
  <g transform="translate(32 28)">${glyph}</g>
</svg>`;

  const W = '#fff';
  return {
    ftp: drive('ftp', '#f4f6fb', '#d5dbe8', `
      <circle r="15" fill="#2f7cf6"/>
      <g fill="none" stroke="${W}" stroke-width="2.2"><ellipse rx="6.5" ry="15"/><path d="M-15 0h30M-13 -7.5h26M-13 7.5h26"/></g>`, true),
    smb: drive('smb', '#4a5568', '#2d3748', `
      <g fill="${W}"><rect x="-14" y="-15" width="28" height="9" rx="2"/><rect x="-14" y="-4" width="28" height="9" rx="2"/><rect x="-14" y="7" width="28" height="9" rx="2"/></g>
      <g fill="#48bb78"><circle cx="9" cy="-10.5" r="1.8"/><circle cx="9" cy="0.5" r="1.8"/><circle cx="9" cy="11.5" r="1.8"/></g>`),
    s3: drive('s3', '#f7a12c', '#d9730d', `
      <path d="M-13 -9h26l-3 22h-20z" fill="${W}"/><ellipse cy="-9" rx="13" ry="4.2" fill="#f2c27a" stroke="${W}" stroke-width="2"/>
      <path d="M-9 4h18" stroke="#d9730d" stroke-width="2.4" stroke-linecap="round"/>`),
    b2: drive('b2', '#ef5a3c', '#c8321b', `
      <path d="M1 -16c2 7 11 11 11 20a12 12 0 0 1-24 0c0-6 4-9 6-13 1 4 3 6 5 6-1-5 0-9 2-13z" fill="${W}"/>
      <path d="M0 0c1 3 5 5 5 9a5 5 0 0 1-10 0c0-3 2-5 3-7 0 2 1 3 2 3z" fill="#e0472b"/>`),
    swift: drive('swift', '#ee4d3d', '#c42d1f', `
      <g fill="${W}"><path d="M-14 -12h28v8h-6v-2h-16v2h-6z"/><path d="M-14 12h28v-8h-6v2h-16v-2h-6z"/><rect x="-14" y="-2" width="6" height="4"/><rect x="8" y="-2" width="6" height="4"/></g>`),
    dropbox: drive('dropbox', '#2f80f7', '#1556c9', `
      <g fill="${W}"><path d="M-8 -14l-8 5 8 5 8-5z"/><path d="M8 -14l-8 5 8 5 8-5z"/><path d="M-8 6l-8-5 8-5 8 5z"/><path d="M8 6l-8-5 8-5 8 5z"/><path d="M-8 9l8 5 8-5-8-5z"/></g>`),
    drive: drive('drive', '#f7f7f9', '#d8d8de', `
      <path d="M-5 -14h10l12 21h-10z" fill="#fbbc04"/><path d="M-5 -14l-12 21 5 8 12-21z" fill="#0f9d58"/><path d="M-12 15h24l5-8h-24z" fill="#4285f4"/>`, true),
    onedrive: drive('onedrive', '#3b9cf5', '#126bd1', `
      <path d="M-16 9a7 7 0 0 1 1-14 10 10 0 0 1 19-3 8 8 0 0 1 12 6 6 6 0 0 1 0 11z" fill="${W}"/>`),
    box: drive('box', '#2f86f6', '#1259d0', `
      <text x="0" y="6" text-anchor="middle" font-family="Helvetica, Arial" font-weight="700" font-size="17" fill="${W}" letter-spacing="-1">box</text>`),
    mega: drive('mega', '#ef4b47', '#c8231f', `
      <circle r="14" fill="${W}"/><path d="M-7 7v-13l7 7 7-7v13" fill="none" stroke="#e0302b" stroke-width="3.2" stroke-linejoin="round"/>`),
    webdav: drive('webdav', '#f06292', '#c2185b', `
      <text x="0" y="7" text-anchor="middle" font-family="Helvetica, Arial" font-weight="800" font-style="italic" font-size="17" fill="${W}" letter-spacing="-1.5">DAV</text>`),
    pcloud: drive('pcloud', '#33c5c0', '#14928e', `
      <path d="M-16 9a7 7 0 0 1 1-14 10 10 0 0 1 19-3 8 8 0 0 1 12 6 6 6 0 0 1 0 11z" fill="${W}"/>
      <circle cx="1" cy="1" r="7" fill="none" stroke="#14928e" stroke-width="2.4"/><path d="M-2 6v-9h4a3 3 0 0 1 0 6h-4" fill="none" stroke="#14928e" stroke-width="2.2"/>`),
  };
})();
