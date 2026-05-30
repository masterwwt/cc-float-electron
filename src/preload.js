const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ccAPI', {
  getState: () => ipcRenderer.invoke('get-state'),
  moveWindow: (dx, dy) => ipcRenderer.invoke('move-window', dx, dy),
  togglePopup: (show) => ipcRenderer.invoke('toggle-popup', show),
  onStateChanged: (callback) => {
    ipcRenderer.on('state-changed', (_event, state) => callback(state));
  },
  onPopupClosed: (callback) => {
    ipcRenderer.on('popup-closed', () => callback());
  },
});
