import { Tray, Menu, app, nativeImage, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class TrayManager {
  constructor() {
    this.windowManager = null;
    this.tray = null;
    this.trayEnabled = true;
  }

  setWindowManager(windowManager) {
    this.windowManager = windowManager;
  }

  createTray() {
    if (this.tray || !this.trayEnabled) {
      return;
    }

    try {
      const iconPath = this.getIconPath();
      
      let trayIcon;

      if (iconPath) {
        trayIcon = nativeImage.createFromPath(iconPath);

        if (!trayIcon.isEmpty()) {
          const scaleFactor = process.platform === 'win32' ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
          const targetSize = process.platform === 'win32'
            ? (scaleFactor >= 2 ? 32 : scaleFactor >= 1.5 ? 24 : scaleFactor >= 1.25 ? 20 : 16)
            : 16;
          trayIcon = trayIcon.resize({ width: targetSize, height: targetSize, quality: 'best' });
        } else {
          trayIcon = nativeImage.createFromDataURL(this.createFallbackIcon());
        }
      } else {
        trayIcon = nativeImage.createFromDataURL(this.createFallbackIcon());
      }

      this.tray = new Tray(trayIcon);
      
      this.setupTrayMenu();
      this.setupTrayEvents();

      this.tray.setToolTip('Doffa');

    } catch (error) {
      console.error('TrayManager: Failed to create system tray:', error);
      console.error('TrayManager: Error details:', error);
      throw new Error('Failed to create system tray', { cause: error });
    }
  }

  setupTrayMenu() {
    if (!this.tray) return;

    const openIcon = (() => {
      try {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path fill="#FFFFFF" d="M2 3.5A1.5 1.5 0 0 1 3.5 2H9v2H3.5a.5.5 0 0 0-.5.5V12h9V8h2v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13V3.5Z"/><path fill="#FFFFFF" d="M10 2h4v4h-2V4.414L7.707 8.707l-1.414-1.414L10.586 3H10V2Z"/></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
      } catch { return undefined; }
    })();

    const quitIcon = (() => {
      try {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path fill="#FF4D4F" d="M4.222 4.222a1 1 0 0 1 1.414 0L8 6.586l2.364-2.364a1 1 0 0 1 1.414 1.414L9.414 8l2.364 2.364a1 1 0 1 1-1.414 1.414L8 9.414l-2.364 2.364a1 1 0 1 1-1.414-1.414L6.586 8 4.222 5.636a1 1 0 0 1 0-1.414Z"/></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);
      } catch { return undefined; }
    })();

    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Open',
        type: 'normal',
        icon: openIcon,
        click: () => this.togglePopup(),
      },
      {
        label: 'Toggle Bubble',
        type: 'normal',
        click: () => {
          const isVisible = this.windowManager?.getBubbleWindow()?.isVisible();
          if (isVisible) {
            this.hideBubble();
          } else {
            this.showBubble();
          }
        },
      },
      { type: 'separator' },
      {
        label: 'Open Main App',
        click: () => {
          this.windowManager?.openStandalone();
        }
      },
      {
        label: 'Quit Doffa',
        type: 'normal',
        icon: quitIcon,
        click: () => this.quitApp(),
      },
    ]);

    this.tray.setContextMenu(contextMenu);
  }

  setupTrayEvents() {
    if (!this.tray) return;

    this.tray.on('click', () => {
      this.windowManager?.openStandalone();
    });

    this.tray.on('double-click', () => {
      const bubble = this.windowManager?.getBubbleWindow();
      if (bubble && bubble.isVisible()) {
        this.hideBubble();
      } else {
        this.showBubble();
      }
    });
  }

  getIconPath() {
    try {
      if (app.isPackaged) {
        const resourcesPath = process.resourcesPath || path.dirname(process.execPath);
        const iconPath = path.join(resourcesPath, 'icon.png');
        
        if (fs.existsSync(iconPath)) {
          return iconPath;
        }
        
        const execIconPath = path.join(path.dirname(process.execPath), 'icon.png');
        if (fs.existsSync(execIconPath)) {
          return execIconPath;
        }
        
        return '';
      } else {
        const iconPath = path.join(__dirname, '../../icon.png');
        return fs.existsSync(iconPath) ? iconPath : '';
      }
    } catch (error) {
      return '';
    }
  }

  createFallbackIcon() {
    const canvas = `
      <svg width="16" height="16" xmlns="http://www.w3.org/2000/svg">
        <circle cx="8" cy="8" r="6" fill="#4F46E5" stroke="#FFFFFF" stroke-width="2"/>
        <circle cx="8" cy="8" r="3" fill="#FFFFFF"/>
      </svg>
    `;
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(canvas).toString('base64')}`;
    return dataUrl;
  }

  async showBubble() {
    try {
      const bubble = this.windowManager?.getBubbleWindow();
      if (!bubble) {
        await this.windowManager?.createBubble();
      } else {
        this.windowManager?.showBubble?.();
      }
    } catch (error) {
      console.error('Failed to show bubble from tray:', error);
    }
  }

  hideBubble() {
    try {
      this.windowManager?.hideBubble();
    } catch (error) {
      console.error('Failed to hide bubble from tray:', error);
    }
  }

  async togglePopup() {
    try {
      await this.windowManager?.togglePopup();
    } catch (error) {
      console.error('Failed to toggle popup from tray:', error);
    }
  }

  quitApp() {
    try {
      app.quit();
      setTimeout(() => {
        try { app.exit(0); } catch {}
      }, 3000);
    } catch (error) {
      try { app.exit(0); } catch {}
    }
  }

  setEnabled(enabled) {
    this.trayEnabled = enabled;
    if (!enabled && this.tray) {
      this.destroy();
    } else if (enabled && !this.tray) {
      this.createTray();
    }
  }

  isTrayEnabled() {
    return this.trayEnabled && !!this.tray;
  }

  updateMenu() {
    if (this.tray) {
      this.setupTrayMenu();
    }
  }

  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
