import { BrowserWindow, app, Menu } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class StandaloneManager {
  constructor() {
      this.standaloneWindow = null;
  }

  async openStandalone(route) {
    try {
      const normalizedRoute = (route || '').replace(/^#?\/?/, '');
      const pageConfig = { width: 800, height: 600, resizable: true };

      if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
        if (!this.standaloneWindow.isVisible()) {
          this.standaloneWindow.show();
        }
        this.standaloneWindow.focus();
        
        await this.updateWindowConfiguration(pageConfig);
        
        if (normalizedRoute) {
          await this.navigateToRoute(normalizedRoute);
        }
        return;
      }

      this.standaloneWindow = new BrowserWindow({
        width: Math.round(pageConfig.width),
        height: Math.round(pageConfig.height),
        minWidth: pageConfig.minWidth || 100,
        minHeight: pageConfig.minHeight || 100,
        maxWidth: pageConfig.maxWidth,
        maxHeight: pageConfig.maxHeight,
        frame: pageConfig.frame !== false,
        alwaysOnTop: false,
        skipTaskbar: false,
        resizable: Boolean(pageConfig.resizable),
        transparent: false,
        hasShadow: true,
        useContentSize: false,
        minimizable: true,
        maximizable: Boolean(pageConfig.resizable),
        closable: true,
        focusable: true,
        show: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(app.getAppPath(), 'dist-electron/standalone.mjs'),
          backgroundThrottling: false,
          offscreen: false,
        },
      });

      this.setupStandaloneEventHandlers();

      await this.loadStandaloneContent(normalizedRoute);
      
      if (pageConfig.frame === false) {
        this.standaloneWindow.setMenuBarVisibility(false);
      }

      this.standaloneWindow.once('ready-to-show', () => {
        this.standaloneWindow?.show();
        this.standaloneWindow?.focus();
      });

    } catch (error) {
      console.error('StandaloneManager: Failed to open standalone window:', error);
      throw new Error('Failed to open standalone window', { cause: error });
    }
  }

  minimizeStandalone() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.minimize();
    }
  }

  toggleMaximizeStandalone() {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;

    if (this.standaloneWindow.isMaximized()) {
      this.standaloneWindow.restore();
    } else {
      this.standaloneWindow.maximize();
    }
  }

  closeStandalone() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.close();
    }
  }

  getStandaloneWindow() {
    return this.standaloneWindow;
  }

  isStandaloneVisible() {
    return this.standaloneWindow && 
           !this.standaloneWindow.isDestroyed() && 
           this.standaloneWindow.isVisible();
  }

  async navigateToRoute(route) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) {
      throw new Error('Cannot navigate: standalone window does not exist');
    }

    try {
      const normalizedRoute = route.replace(/^#?\/?/, '');
      const finalURL = new URL(
        `#/${normalizedRoute}`,
        process.env.VITE_DEV_SERVER_URL || `file://${path.join(app.getAppPath(), 'dist/index.html')}`
      ).toString();

      await this.standaloneWindow.loadURL(finalURL);
      
    } catch (error) {
      console.error('StandaloneManager: Failed to navigate to route:', route, error);
      throw error;
    }
  }

  destroy() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.destroy();
    }
    this.standaloneWindow = null;
  }

  async loadStandaloneContent(route) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;

    try {
      const finalURL = new URL(
        `#/${normalizedRoute}`,
        process.env.VITE_DEV_SERVER_URL || `file://${path.join(app.getAppPath(), 'dist/index.html')}`
      ).toString();

      await this.standaloneWindow.loadURL(finalURL);
      
    } catch (error) {
      console.error('StandaloneManager: Failed to load content:', error);
      throw error;
    }
  }

  setupStandaloneEventHandlers() {
    if (!this.standaloneWindow) return;

    this.standaloneWindow.on('closed', () => {
      this.standaloneWindow = null;
    });

    this.standaloneWindow.on('focus', () => {
    });

    this.standaloneWindow.on('blur', () => {
    });

    this.standaloneWindow.on('maximize', () => {
    });

    this.standaloneWindow.on('unmaximize', () => {
    });

    this.standaloneWindow.on('minimize', () => {
    });

    this.standaloneWindow.on('restore', () => {
    });

    this.standaloneWindow.webContents.on('did-finish-load', () => {
    });

    this.standaloneWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
      console.error('StandaloneManager: Failed to load content:', errorCode, errorDescription);
    });
  }

  async updateWindowConfiguration(pageConfig) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;

    try {
      const bounds = this.standaloneWindow.getBounds();
      
      if (pageConfig.frame === false) {
        this.standaloneWindow.setMenuBarVisibility(false);
      }
      
      if (bounds.width !== Math.round(pageConfig.width) || bounds.height !== Math.round(pageConfig.height)) {
        this.standaloneWindow.setMinimumSize(pageConfig.minWidth || 100, pageConfig.minHeight || 100);
        
        if (pageConfig.maxWidth || pageConfig.maxHeight) {
          this.standaloneWindow.setMaximumSize(
            pageConfig.maxWidth || 100000, 
            pageConfig.maxHeight || 100000
          );
        }
        
        this.standaloneWindow.setResizable(Boolean(pageConfig.resizable));
        this.standaloneWindow.setBounds({
          x: bounds.x,
          y: bounds.y,
          width: Math.round(pageConfig.width),
          height: Math.round(pageConfig.height),
        }, false);
      }
      
    } catch (error) {
      console.warn('StandaloneManager: Failed to update window configuration:', error);
    }
  }
}
