const { contextBridge, ipcRenderer } = require('electron');

console.log('✅ [Standalone Preload] Script loaded successfully.');

const standaloneAPI = {
  openStandalone: (route) => ipcRenderer.invoke('window:open-standalone', route),
  standalone: {
    minimize: () => ipcRenderer.invoke('window:standalone:minimize'),
    maximizeToggle: () => ipcRenderer.invoke('window:standalone:maximize-toggle'),
    close: () => ipcRenderer.invoke('window:standalone:close'),
  },

  getConfig: () => ipcRenderer.invoke('app:get-config'),
  quit: () => ipcRenderer.invoke('app:quit'),

  getDisplays: () => ipcRenderer.invoke('system:get-displays'),
  getPlatform: () => ipcRenderer.invoke('system:get-platform'),
  isStandalone: () => ipcRenderer.invoke('window:is-standalone'),

  onSystemThemeChanged: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('system-theme-changed', handler);
    return () => {
      ipcRenderer.removeListener('system-theme-changed', handler);
    };
  },

  logToTerminal: (message, data) => {
    ipcRenderer.send('debug:log', message, data);
  },
};

if (process.env.NODE_ENV === 'development') {
  standaloneAPI.dev = {
    toggleDevTools: () => ipcRenderer.invoke('dev:toggle-devtools', 'popup'),
  };
  console.log('[Standalone Preload] Development helpers added.');
}

try {
  contextBridge.exposeInMainWorld('standaloneAPI', standaloneAPI);
  console.log('✅ [Standalone Preload] contextBridge.exposeInMainWorld completed successfully.');
} catch (error) {
  console.error('❌ [Standalone Preload] Failed to expose standaloneAPI:', error);
}

console.log('🎉 [Standalone Preload] Script execution completed.');
