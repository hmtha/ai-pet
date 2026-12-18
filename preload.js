'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (partial) => ipcRenderer.invoke('settings:set', partial),
  listExpressions: () => ipcRenderer.invoke('expression:list'),
  dragStart: () => ipcRenderer.invoke('window:dragStart'),
  dragMove: (dx, dy) => ipcRenderer.invoke('window:dragMove', dx, dy),
  resizeWindow: (scale) => ipcRenderer.invoke('window:resize', scale),
  chat: (history) => ipcRenderer.invoke('chat', history),
  cancelChat: () => ipcRenderer.invoke('chat:cancel'),
  quit: () => ipcRenderer.invoke('app:quit'),

  onChatChunk: (cb) => ipcRenderer.on('chat:chunk', (_e, d) => cb(d)),
  onUiAction: (cb) => ipcRenderer.on('ui:action', (_e, d) => cb(d)),
  reportReady: (info) => ipcRenderer.send('renderer:ready', info)
});
