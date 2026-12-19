'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel) {
  return (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };
}

const bridge = {
  ready: () => ipcRenderer.invoke('panel:ready'),
  meta: () => ipcRenderer.invoke('app:meta'),
  personal: (action) => ipcRenderer.invoke('library:personal', action),
  readForSummon: (token) => ipcRenderer.invoke('clipboard:load', token),
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  testConnection: (settings) => ipcRenderer.invoke('settings:test', settings),
  checkHotkey: (accelerator) => ipcRenderer.invoke('hotkey:check', accelerator),
  optimize: (draft, token) => ipcRenderer.invoke('opt:start', { draft, token }),
  abort: () => ipcRenderer.invoke('opt:abort'),
  copyAndCollapse: (text) => ipcRenderer.invoke('clipboard:writeAndCollapse', text),
  collapse: () => ipcRenderer.invoke('panel:collapse'),
  autoCollapse: () => ipcRenderer.invoke('panel:auto-collapse'),
  expand: (height) => ipcRenderer.invoke('panel:expand', height),
  toBar: () => ipcRenderer.invoke('panel:bar'),
  setHeight: (height, immediate) => ipcRenderer.invoke('panel:height', { height, immediate }),
  reportUi: (state) => ipcRenderer.invoke('ui:report', state),
  panelDragStart: () => ipcRenderer.invoke('panel:drag-start'),
  panelDragEnd: () => ipcRenderer.invoke('panel:drag-end'),
  panelResizeStart: (edge) => ipcRenderer.invoke('panel:resize-start', edge),
  panelResizeEnd: () => ipcRenderer.invoke('panel:resize-end'),
  ballOpen: () => ipcRenderer.invoke('ball:open'),
  ballDragStart: () => ipcRenderer.invoke('ball:drag-start'),
  ballDragEnd: (activate) => ipcRenderer.invoke('ball:drag-end', activate),
  ballMenu: () => ipcRenderer.invoke('ball:menu'),
  getUpdateState: () => ipcRenderer.invoke('update:state'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  openReleasePage: () => ipcRenderer.invoke('update:open-release'),
  revealUpdate: () => ipcRenderer.invoke('update:reveal'),
  onSummon: subscribe('app:summon'),
  onNav: subscribe('app:nav'),
  onMode: subscribe('app:mode'),
  onCollapsing: subscribe('app:collapsing'),
  onSettled: subscribe('app:settled'),
  onBallPop: subscribe('ball:pop'),
  onDelta: subscribe('opt:delta'),
  onDone: subscribe('opt:done'),
  onError: subscribe('opt:error'),
  onAborted: subscribe('opt:aborted'),
  onBallVisibility: subscribe('app:ball-visibility'),
  onTheme: subscribe('app:theme'),
  onUpdate: subscribe('update:changed')
};

const ball = process.argv.includes('--pm-ball');
const common = new Set(['meta', 'onTheme']);
contextBridge.exposeInMainWorld('pm', Object.fromEntries(Object.entries(bridge)
  .filter(([key]) => common.has(key) || ball === (key.startsWith('ball') || key === 'onBallPop'))));
