'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workpulse', {
  getState: () => ipcRenderer.invoke('state:get'),
  login: (body) => ipcRenderer.invoke('auth:login', body),
  logout: () => ipcRenderer.invoke('auth:logout'),
  acceptConsent: () => ipcRenderer.invoke('consent:accept'),
  start: () => ipcRenderer.invoke('tracking:start'),
  stop: () => ipcRenderer.invoke('tracking:stop'),
  openDashboard: () => ipcRenderer.invoke('open:dashboard'),
  onState: (cb) => {
    const fn = (_e, s) => cb(s);
    ipcRenderer.on('state', fn);
    return () => ipcRenderer.removeListener('state', fn);
  },
});
