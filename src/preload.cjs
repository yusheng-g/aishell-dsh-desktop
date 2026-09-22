'use strict';

/**
 * Preload bridge for splash/error pages and the GUI.
 *
 * The GUI talks to the dsh host over HTTP, so the only thing it needs here
 * is a narrow status/error channel: status updates during boot, error
 * reporting on failure, and retry/quit/reveal-log actions.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onStatus: (callback) => {
    ipcRenderer.on('desktop:status', (_event, text) => callback(text));
  },
  onError: (callback) => {
    ipcRenderer.on('desktop:error', (_event, payload) => callback(payload));
  },
  retry: () => ipcRenderer.send('desktop:retry'),
  revealLog: () => ipcRenderer.send('desktop:reveal-log'),
  quit: () => ipcRenderer.send('desktop:quit'),
});
