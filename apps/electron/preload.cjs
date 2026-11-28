const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshElectron', {
  messages: {
    post: message => ipcRenderer.invoke('dsh:desktop', message),
    listen: callback => { ipcRenderer.on('dsh:event', (_event, data) => callback(data)); },
  },
  play: url => ipcRenderer.invoke('dsh:play', url),
  companion: (action, value) => ipcRenderer.invoke('dsh:companion', action, value),
});
