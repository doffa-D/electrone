const { contextBridge, ipcRenderer } = require('electron');

console.log('✅ [Popup Preload] Script loaded successfully.');

const popupAPI = {
  closeWindow: () => ipcRenderer.invoke('window:close'),
  setSize: (width, height) => ipcRenderer.invoke('window:set-size', width, height),
  spawnPopup: (options) => ipcRenderer.invoke('window:spawn-popup', options),

  getConfig: () => ipcRenderer.invoke('app:get-config'),
  quit: () => ipcRenderer.invoke('app:quit'),

  getDisplays: () => ipcRenderer.invoke('system:get-displays'),
  getPlatform: () => ipcRenderer.invoke('system:get-platform'),
  getBubblePosition: () => ipcRenderer.invoke('system:get-bubble-position'),

  onPopupVisibilityChanged: (callback) => {
    const handler = (_event, isVisible) => callback(isVisible);
    ipcRenderer.on('popup-visibility-changed', handler);
    return () => {
      ipcRenderer.removeListener('popup-visibility-changed', handler);
    };
  },

  onTailPositionUpdate: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('tail-position-update', handler);
    return () => {
      ipcRenderer.removeListener('tail-position-update', handler);
    };
  },

  onSystemThemeChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('system-theme-changed', handler);
    return () => {
      ipcRenderer.removeListener('system-theme-changed', handler);
    };
  },

  reportDebugPositions: (data) => {
    ipcRenderer.send('debug:positions', data);
  },
  logToTerminal: (message, data) => {
    ipcRenderer.send('debug:log', message, data);
  },
  sendDebugLog: (data) => ipcRenderer.invoke('debug:send-log', data),
  log: (...args) => ipcRenderer.send('log', ...args),
};

try {
  contextBridge.exposeInMainWorld('popupAPI', popupAPI);
  console.log('✅ [Popup Preload] contextBridge.exposeInMainWorld completed successfully.');
  console.log('[Popup Preload] popupAPI exposed to renderer.');
} catch (error) {
  console.error('❌ [Popup Preload] Failed to expose popupAPI:', error);
}

// Final confirmation
console.log('🎉 [Popup Preload] Script execution completed.');
