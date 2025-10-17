const SYSTEM_OVERLAY_CONFIG = {
  windowLevel: {
    darwin: 'screen-saver',
    win32: undefined,
    linux: undefined,
  },
  webSecurity: true,
  backgroundThrottling: false,
  enableRemoteModule: false,
  nodeIntegration: false,
  contextIsolation: true,
};

export function optimizeForSystemOverlay(window) {
  if (!window || window.isDestroyed()) return;

  const platform = process.platform;
  try {
    if (platform === 'darwin') {
      const level = SYSTEM_OVERLAY_CONFIG.windowLevel.darwin;
      if (level) {
        window.setWindowButtonVisibility(false);
        (window).setAlwaysOnTop(true, level);
      }
    }

    if (platform === 'win32') {
      window.setAlwaysOnTop(true, 'screen-saver');
      window.setSkipTaskbar(true);
    }

    if (platform === 'linux') {
      window.setAlwaysOnTop(true);
    }
  } catch {}
}
