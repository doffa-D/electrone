import { contextBridge, ipcRenderer } from 'electron';

console.log('✅ [Main Preload] Script loaded successfully.');

// Import specialized preload APIs (note: we can't actually import them in preload context,
// so we'll recreate the combined API here for backward compatibility)

// Bubble API from BubblePreload.ts
interface BubbleAPI {
  startDrag: (screenX: number, screenY: number) => Promise<{ success: boolean; error?: string }>;
  dragMove: (screenX: number, screenY: number) => Promise<{ success: boolean; error?: string }>;
  endDrag: (screenX: number, screenY: number) => Promise<{ success: boolean; wasClick: boolean; error?: string }>;
  openMain: () => Promise<{ success: boolean; error?: string }>;
  getBubblePosition: () => Promise<{ success: boolean; position?: { x: number; y: number }; error?: string }>;
  logToTerminal: (message: string, data?: any) => void;
  print: (data: any) => Promise<{ success: boolean; error?: string }>;
}

// Popup API from PopupPreload.ts
interface PopupAPI {
  closeWindow: () => Promise<{ success: boolean; error?: string }>;
  setSize: (width: number, height: number) => Promise<{ success: boolean; error?: string }>;
  getPopupSize: () => Promise<{ success: boolean; size?: { width: number; height: number }; error?: string }>;
  spawnPopup: (options: any) => Promise<{ success: boolean; error?: string }>;
  getConfig: () => Promise<{ success: boolean; config?: any; error?: string }>;
  quit: () => Promise<{ success: boolean; error?: string }>;
  getDisplays: () => Promise<{ success: boolean; displays?: any[]; error?: string }>;
  getPlatform: () => Promise<{ success: boolean; platform?: string; error?: string }>;
  onPopupVisibilityChanged: (callback: (isVisible: boolean) => void) => () => void;
  onTailPositionUpdate: (callback: (data: any) => void) => () => void;
  onPopupReady: (callback: () => void) => () => void;
  onSystemThemeChanged: (callback: () => void) => void;
  reportDebugPositions: (data: {
    windowX: number;
    windowY: number;
    windowWidth: number;
    windowHeight: number;
    attachmentSide: 'above' | 'below';
    tailTop?: number;
    tailBottom?: number;
  }) => void;
  sendDebugLog: (data: any) => Promise<{ success: boolean; error?: string }>;
}

// Standalone API from StandalonePreload.ts
interface StandaloneAPI {
  openStandalone: (route?: string) => Promise<{ success: boolean; error?: string }>;
  standalone: {
    minimize: () => Promise<{ success: boolean; error?: string }>;
    maximizeToggle: () => Promise<{ success: boolean; maximized?: boolean; error?: string }>;
    close: () => Promise<{ success: boolean; error?: string }>;
  };
  isStandalone: () => Promise<boolean>;
}

// Combined API for backward compatibility
interface ElectronAPI extends BubbleAPI, PopupAPI, StandaloneAPI {}

/**
 * Create bubble API implementation
 */
const createBubbleAPI = (): BubbleAPI => ({
  startDrag: (screenX: number, screenY: number) => ipcRenderer.invoke('drag:start', screenX, screenY),
  dragMove: (screenX: number, screenY: number) => ipcRenderer.invoke('drag:move', screenX, screenY),
  endDrag: (screenX: number, screenY: number) => ipcRenderer.invoke('drag:end', screenX, screenY),
  openMain: () => ipcRenderer.invoke('window:open-main'),
  getBubblePosition: () => ipcRenderer.invoke('system:get-bubble-position'),
  logToTerminal: (message: string, data?: any) => {
    ipcRenderer.send('debug:log', message, data);
  },
  print: (data: any) => ipcRenderer.invoke('debug:print', data),
});

/**
 * Create popup API implementation
 */
const createPopupAPI = (): PopupAPI => ({
  closeWindow: () => ipcRenderer.invoke('window:close'),
  setSize: (width, height) => ipcRenderer.invoke('window:set-size', width, height),
  getPopupSize: () => ipcRenderer.invoke('window:get-popup-size'),
  spawnPopup: (options) => ipcRenderer.invoke('window:spawn-popup', options),
  getConfig: () => ipcRenderer.invoke('app:get-config'),
  quit: () => ipcRenderer.invoke('app:quit'),
  getDisplays: () => ipcRenderer.invoke('system:get-displays'),
  getPlatform: () => ipcRenderer.invoke('system:get-platform'),
  onPopupVisibilityChanged: (callback: (isVisible: boolean) => void) => {
    const handler = (_event: any, isVisible: boolean) => callback(isVisible);
    ipcRenderer.on('popup-visibility-changed', handler);
    return () => {
      ipcRenderer.removeListener('popup-visibility-changed', handler);
    };
  },
  onTailPositionUpdate: (callback) => {
    const handler = (_event: any, data: any) => callback(data);
    ipcRenderer.on('tail-position-update', handler);
    return () => {
      ipcRenderer.removeListener('tail-position-update', handler);
    };
  },
  onPopupReady: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('popup-is-ready', handler);
    return () => {
      ipcRenderer.removeListener('popup-is-ready', handler);
    };
  },
  onSystemThemeChanged: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('system-theme-changed', handler);
    return () => {
      ipcRenderer.removeListener('system-theme-changed', handler);
    };
  },
  reportDebugPositions: (data: {
    windowX: number;
    windowY: number;
    windowWidth: number;
    windowHeight: number;
    attachmentSide: 'above' | 'below';
    tailTop?: number;
    tailBottom?: number;
  }) => {
    ipcRenderer.send('debug:positions', data);
  },
  sendDebugLog: (data: any) => ipcRenderer.invoke('debug:send-log', data),
});

/**
 * Create standalone API implementation
 */
const createStandaloneAPI = (): StandaloneAPI => ({
  openStandalone: (route?: string) => ipcRenderer.invoke('window:open-standalone', route),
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
const electronAPI: ElectronAPI = {
  ...createBubbleAPI(),
  ...createPopupAPI(),
  ...createStandaloneAPI(),
};

console.log('[Main Preload] electronAPI object created successfully.');

// Add development helpers in development mode
if (process.env.NODE_ENV === 'development') {
  (electronAPI as any).dev = {
    reloadBubble: () => ipcRenderer.invoke('dev:reload-bubble'),
    toggleDevTools: (windowType: 'bubble' | 'popup' = 'popup') => 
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


