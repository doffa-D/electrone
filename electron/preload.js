const { contextBridge, ipcRenderer } = require('electron');

console.log('✅ [Main Preload] Script loaded successfully.');

/**
 * Create bubble API implementation
 */
const createBubbleAPI = () => ({
  startDrag: (screenX, screenY) => ipcRenderer.invoke('drag:start', screenX, screenY),
  dragMove: (screenX, screenY) => ipcRenderer.invoke('drag:move', screenX, screenY),
  endDrag: (screenX, screenY) => ipcRenderer.invoke('drag:end', screenX, screenY),
  openMain: () => ipcRenderer.invoke('window:open-main'),
  getBubblePosition: () => ipcRenderer.invoke('system:get-bubble-position'),
  logToTerminal: (message, data) => {
    ipcRenderer.send('debug:log', message, data);
  },
  print: (data) => ipcRenderer.invoke('debug:print', data),
});

/**
 * Create popup API implementation
 */
const createPopupAPI = () => ({
  closeWindow: () => ipcRenderer.invoke('window:close'),
  setSize: (width, height) => ipcRenderer.invoke('window:set-size', width, height),
  getPopupSize: () => ipcRenderer.invoke('window:get-popup-size'),
  getPopupPosition: () => ipcRenderer.invoke('window:get-popup-position'),
  spawnPopup: (options) => ipcRenderer.invoke('window:spawn-popup', options),
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  quit: () => ipcRenderer.invoke('app:quit'),
  getDisplays: () => ipcRenderer.invoke('system:get-displays'),
  getPlatform: () => ipcRenderer.invoke('system:get-platform'),
  getDisplayInfo: (position) => ipcRenderer.invoke('system:get-display-info', position),
  log: (...args) => ipcRenderer.send('log', ...args),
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
  onPopupReady: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('popup-is-ready', handler);
    return () => {
      ipcRenderer.removeListener('popup-is-ready', handler);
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
  sendDebugLog: (data) => ipcRenderer.invoke('debug:send-log', data),
});

/**
 * Create standalone API implementation
 */
const createStandaloneAPI = () => ({
  openStandalone: (route) => ipcRenderer.invoke('window:open-standalone', route),
  standalone: {
    minimize: () => ipcRenderer.invoke('window:standalone:minimize'),
    maximizeToggle: () => ipcRenderer.invoke('window:standalone:maximize-toggle'),
    close: () => ipcRenderer.invoke('window:standalone:close'),
  },
  isStandalone: () => ipcRenderer.invoke('window:is-standalone'),
});

/**
 * Combined electron API with all specialized APIs merged
 */
const electronAPI = {
  ...createBubbleAPI(),
  ...createPopupAPI(),
  ...createStandaloneAPI(),
};

console.log('[Main Preload] electronAPI object created successfully.');

// Add development helpers in development mode
if (process.env.NODE_ENV === 'development') {
  electronAPI.dev = {
    reloadBubble: () => ipcRenderer.invoke('dev:reload-bubble'),
    toggleDevTools: (windowType = 'popup') => 
      ipcRenderer.invoke('dev:toggle-devtools', windowType),
  };
  console.log('[Main Preload] Development helpers added.');
}

// Expose the API to the renderer process
try {
  contextBridge.exposeInMainWorld('electronAPI', electronAPI);
  console.log('✅ [Main Preload] contextBridge.exposeInMainWorld completed successfully.');
  console.log('[Main Preload] electronAPI exposed to renderer.');
} catch (error) {
  console.error('❌ [Main Preload] Failed to expose electronAPI:', error);
}

// Final confirmation
console.log('🎉 [Main Preload] Script execution completed.');
