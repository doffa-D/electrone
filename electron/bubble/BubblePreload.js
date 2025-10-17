const { contextBridge, ipcRenderer } = require('electron');

console.log('✅ [Bubble Preload] Script loaded successfully.');

const bubbleAPI = {
  // Drag operations
  startDrag: (screenX, screenY) => ipcRenderer.invoke('drag:start', screenX, screenY),
  dragMove: (screenX, screenY) => ipcRenderer.invoke('drag:move', screenX, screenY),
  endDrag: (screenX, screenY) => ipcRenderer.invoke('drag:end', screenX, screenY),

  // Bubble operations
  openMain: () => ipcRenderer.invoke('window:open-main'),
  
  // System information
  getBubblePosition: () => ipcRenderer.invoke('system:get-bubble-position'),
  
  // Debug operations
  logToTerminal: (message, data) => {
    ipcRenderer.send('debug:log', message, data);
  },
};

// Add development helpers in development mode
if (process.env.NODE_ENV === 'development') {
  bubbleAPI.dev = {
    reloadBubble: () => ipcRenderer.invoke('dev:reload-bubble'),
    toggleDevTools: () => ipcRenderer.invoke('dev:toggle-devtools', 'bubble'),
  };
  console.log('[Bubble Preload] Development helpers added.');
}

// Expose the API to the renderer process
try {
  contextBridge.exposeInMainWorld('bubbleAPI', bubbleAPI);
  console.log('✅ [Bubble Preload] contextBridge.exposeInMainWorld completed successfully.');
} catch (error) {
  console.error('❌ [Bubble Preload] Failed to expose bubbleAPI:', error);
}

console.log('🎉 [Bubble Preload] Script execution completed.');
