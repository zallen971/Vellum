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
    graph: invoke('notes:graph'),
    renameLinks: invoke('notes:renameLinks'),
    exportFile: invoke('notes:export'),
    editSegment: invoke('notes:editSegment'),
    deleteAudio: invoke('notes:deleteAudio'),
  },
  folders: {
    list: invoke('folders:list'),
    create: invoke('folders:create'),
    rename: invoke('folders:rename'),
    remove: invoke('folders:delete'),
  },
  tags: { list: invoke('tags:list') },
  data: {
    choose: invoke('data:choose'),
    reset: invoke('data:reset'),
    reveal: invoke('data:reveal'),
    markdown: invoke('data:markdown'),
    onChanged: on('data:changed'),
  },
  drive: {
    status: invoke('drive:status'),
    signIn: invoke('drive:signIn'),
    cancel: invoke('drive:cancel'),
    signOut: invoke('drive:signOut'),
    syncNow: invoke('drive:syncNow'),
    onStatus: on('drive:status'),
  },
  calendar: { signIn: invoke('calendar:signIn'), signOut: invoke('calendar:signOut') },
  update: { status: invoke('update:status'), check: invoke('update:check'), install: invoke('update:install'), onStatus: on('update:status') },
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
    sendAudio: (payload) => ipcRenderer.send('rec:audio', payload),
    onSegments: on('rec:segments'),
    onError: on('rec:error'),
  },
  meeting: {
    detect: invoke('meeting:detect'),
    onDetected: on('meeting:detected'),
    onState: on('meeting:state'),
  },
  ai: { summarize: invoke('ai:summarize'), ask: invoke('ai:ask'), clearQuestions: invoke('ai:clearQuestions') },
  app: {
    openExternal: invoke('app:openExternal'),
    openPrivacySettings: invoke('app:openPrivacySettings'),
    onMenu: on('menu'),
  },
});
