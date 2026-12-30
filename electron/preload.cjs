const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mark5', {
  loadKey: () => ipcRenderer.invoke('key:load'),
  saveKey: (key) => ipcRenderer.invoke('key:save', key),
  saveCall: (id, call, text) => ipcRenderer.invoke('calls:save', id, call, text),
  listCalls: (query) => ipcRenderer.invoke('calls:list', query),
  readCall: (id) => ipcRenderer.invoke('calls:read', id),
  trashCall: (id) => ipcRenderer.invoke('calls:trash', id),
  openCallFolder: () => ipcRenderer.invoke('calls:open-folder'),
  appendRecording: (name, bytes) => ipcRenderer.invoke('recording:append', name, bytes),
  readRecording: (name) => ipcRenderer.invoke('recording:read', name),
  saveExport: (name, bytes) => ipcRenderer.invoke('export:save', name, bytes),
  isHiddenFromCapture: () => ipcRenderer.invoke('capture:get'),
  setHiddenFromCapture: (hidden) => ipcRenderer.invoke('capture:set', hidden),
  watchTalkKey: (name) => ipcRenderer.invoke('talk-key:watch', name),
  onTalkKey: (callback) => {
    const listener = (_event, held) => callback(held);
    ipcRenderer.on('talk-key', listener);
    return () => ipcRenderer.removeListener('talk-key', listener);
  },
  watchPeekKey: (name) => ipcRenderer.invoke('peek-key:watch', name),
  listAppWindows: () => ipcRenderer.invoke('app-windows:list'),
  watchAppMeter: (on) => ipcRenderer.invoke('app-meter:watch', on),
  onAppMeter: (callback) => {
    const listener = (_event, apps) => callback(apps);
    ipcRenderer.on('app-meter', listener);
    return () => ipcRenderer.removeListener('app-meter', listener);
  },
  listAudioApps: () => ipcRenderer.invoke('app-audio:list'),
  startAppAudio: (exe) => ipcRenderer.invoke('app-audio:start', exe),
  stopAppAudio: (id) => ipcRenderer.invoke('app-audio:stop', id),
  onAppAudio: (callback) => {
    const listener = (_event, id, event) => callback(id, event);
    ipcRenderer.on('app-audio', listener);
    return () => ipcRenderer.removeListener('app-audio', listener);
  },
  getUpdate: () => ipcRenderer.invoke('update:get'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('update', listener);
    return () => ipcRenderer.removeListener('update', listener);
  },
  setCompact: (on) => ipcRenderer.invoke('window:compact', on),
  writeLog: (line) => ipcRenderer.invoke('log:write', line),
  getHotkey: () => ipcRenderer.invoke('hotkey:get'),
  getRunHotkey: () => ipcRenderer.invoke('run-hotkey:get'),
  setBadge: (state) => ipcRenderer.invoke('badge:set', state),
  onToggleMute: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('toggle-mute', listener);
    return () => ipcRenderer.removeListener('toggle-mute', listener);
  },
});
