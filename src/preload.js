'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (fn) => {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('api', {
  notes: {
    list: invoke('notes:list'),
    get: invoke('notes:get'),
    create: invoke('notes:create'),
    update: invoke('notes:update'),
    remove: invoke('notes:delete'),
    emptyTrash: invoke('notes:emptyTrash'),
    exportFile: invoke('notes:export'),
  },
  folders: {
    list: invoke('folders:list'),
    create: invoke('folders:create'),
    rename: invoke('folders:rename'),
    remove: invoke('folders:delete'),
  },
  settings: {
    get: invoke('settings:get'),
    set: invoke('settings:set'),
    setApiKey: invoke('settings:setApiKey'),
  },
  models: {
    list: invoke('models:list'),
    install: invoke('models:install'),
    cancel: invoke('models:cancel'),
    remove: invoke('models:remove'),
    onProgress: on('models:progress'),
  },
  rec: {
    start: invoke('rec:start'),
    stop: invoke('rec:stop'),
    state: invoke('rec:state'),
    sendAudio: (buffer) => ipcRenderer.send('rec:audio', buffer),
    onSegments: on('rec:segments'),
    onError: on('rec:error'),
  },
  meeting: {
    detect: invoke('meeting:detect'),
    onDetected: on('meeting:detected'),
    onState: on('meeting:state'),
  },
  ai: { summarize: invoke('ai:summarize') },
  app: {
    openExternal: invoke('app:openExternal'),
    openPrivacySettings: invoke('app:openPrivacySettings'),
    onMenu: on('menu'),
  },
});
