const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  init: () => ipcRenderer.invoke('init'),
  save: (d) => ipcRenderer.invoke('conn:save', d),
  remove: (id) => ipcRenderer.invoke('conn:delete', id),
  mount: (id) => ipcRenderer.invoke('conn:mount', id),
  unmount: (id) => ipcRenderer.invoke('conn:unmount', id),
  open: (id) => ipcRenderer.invoke('conn:open', id),
  about: (id) => ipcRenderer.invoke('conn:about', id),
  showLog: (id) => ipcRenderer.invoke('conn:log', id),
  cancelAuth: () => ipcRenderer.invoke('auth:cancel'),
  openAuth: (link) => ipcRenderer.invoke('auth:open', link),
  pickFile: () => ipcRenderer.invoke('dialog:file'),
  setLogin: (on) => ipcRenderer.invoke('app:login', on),
  installWinfsp: () => ipcRenderer.invoke('winfsp:install'),
  usedDrives: () => ipcRenderer.invoke('drives:used'),
  onConnections: (fn) => ipcRenderer.on('connections', (_e, d) => fn(d)),
  onAuth: (fn) => ipcRenderer.on('auth', (_e, d) => fn(d)),
});
