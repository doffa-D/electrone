import { BrowserWindow, app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildBubbleHTML } from './HTMLBuilder.js';
import { optimizeForSystemOverlay } from './OverlayOptimizer.js';
import { safeWriteFileSync, safeDeleteFileSync } from './FileUtils.js';

// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class BubbleManager {
  
  constructor(
    positionManager, 
    persistenceManager,
    visibilityManager
  ) {
    this.positionManager = positionManager;
    this.persistenceManager = persistenceManager;
    this.visibilityManager = visibilityManager;
    
    this.bubbleWindow = null;
    this.currentBubblePosition = null;

    // Drag state
    this.dragState = {
      isActive: false,
      startPosition: { x: 0, y: 0 },
      startTime: 0,
      mode: 'bubble',
    };

    // Event callbacks
    this.onPositionChangeCallbacks = [];
    this.onDragStateChangeCallbacks = [];
    
    this.bubbleHTML = this.generateBubbleHTML();
    // Use system temp directory for production builds (asar files are read-only)
    const tempDir = app.isPackaged ? os.tmpdir() : __dirname;
    this.tempBubbleHtmlPath = path.join(tempDir, 'bubble-temp.html');
  }

  async createBubble() {
    try {
      if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
        return;
      }

      // Get saved position or use default
      const position = await this.persistenceManager.loadBubblePosition() || 
        this.positionManager.getDefaultBubblePosition();

      // Create webPreferences with proper security settings
      const webPrefs = {
        nodeIntegration: false,
        contextIsolation: true,
        enableRemoteModule: false,
        webSecurity: true,
        preload: path.join(app.getAppPath(), 'dist-electron/bubble.mjs'),
        backgroundThrottling: false,
        offscreen: false,
      };

      this.bubbleWindow = new BrowserWindow({
        width: 48,
        height: 48,
        x: position.x,
        y: position.y,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        transparent: true,
        hasShadow: false,
        useContentSize: true,
        minimizable: false,
        maximizable: false,
        closable: true,
        focusable: false,  // Prevent focus to avoid premature destruction
        webPreferences: webPrefs,
      });
        
      // Force initial size enforcement to fix Windows border issues
      this.enforceBubbleSize();

      // Platform-specific system overlay enhancements
      optimizeForSystemOverlay(this.bubbleWindow);

      // Load bubble HTML content
      await this.loadBubbleContent();

      if (process.env.NODE_ENV === 'development') {
        this.bubbleWindow.webContents.openDevTools({ mode: 'detach' });
      }

      // Set up event handlers
      this.setupBubbleEventHandlers();
      
      // Force correct size after creation to handle DPI scaling issues
      this.enforceBubbleSize();
      
      // Register and show the bubble window
      this.visibilityManager.registerWindow('bubble', this.bubbleWindow);
      this.visibilityManager.show('bubble');

      // Update current position
      this.updateCurrentBubblePosition();

    } catch (error) {
      console.error('BubbleManager: Failed to create bubble window:', error);
      throw new Error('Failed to create bubble window', { cause: error });
    }
  }

  showBubble() {
    this.visibilityManager.show('bubble');
  }

  hideBubble() {
    this.visibilityManager.hide('bubble');
  }

  getCurrentBubblePosition() {
    // Always get live position from window if available and update cache
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      const livePosition = { x, y, size: 48 };
      
      if (this.currentBubblePosition) {
        const deltaX = Math.abs(this.currentBubblePosition.x - x);
        const deltaY = Math.abs(this.currentBubblePosition.y - y);
        if (deltaX > 1 || deltaY > 1) {
          this.currentBubblePosition = livePosition;
        }
      } else {
        this.currentBubblePosition = livePosition;
      }
      
      return this.currentBubblePosition;
    } else {
      return this.currentBubblePosition;
    }
  }

  getBubbleWindow() {
    return this.bubbleWindow;
  }

  isBubbleVisible() {
    return this.visibilityManager.isVisible('bubble');
  }

  startDrag(startPosition) {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) {
      console.log(`[BubbleManager] startDrag - no bubble window, returning early`);
      return;
    }

    this.dragState = {
      isActive: true,
      startPosition,
      startTime: Date.now(),
      mode: 'bubble',
    };

    this.notifyDragStateChange();
  }

  handleDragMove(currentPosition) {
    if (!this.dragState.isActive || !this.bubbleWindow || this.bubbleWindow.isDestroyed()) {
      return;
    }

    const bubblePosition = this.positionManager.getBubblePositionFromMouse(currentPosition, {
      width: 48,
      height: 48
    });

    this.bubbleWindow.setBounds({
      x: bubblePosition.x,
      y: bubblePosition.y,
      width: 48,
      height: 48
    }, false);

    this.updateCurrentBubblePosition();
    this.notifyPositionChange();
    this.persistenceManager.saveBubblePosition(bubblePosition);
  }

  endDrag() {
    if (!this.dragState.isActive) return;

    this.resetDragState();
    
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      this.persistenceManager.saveBubblePosition({ x, y });
      this.updateCurrentBubblePosition();
    }
  }

  setPosition(position) {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.setPosition(position.x, position.y, false);
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    }
  }

  onPositionChange(callback) {
    this.onPositionChangeCallbacks.push(callback);
  }

  onDragStateChange(callback) {
    this.onDragStateChangeCallbacks.push(callback);
  }

  getIconPath() {
    try {
      if (app.isPackaged) {
        const resourcesPath = process.resourcesPath || path.dirname(process.execPath);
        const iconPath = path.join(resourcesPath, 'icon.png');
        if (fs.existsSync(iconPath)) return iconPath;
        const execIconPath = path.join(path.dirname(process.execPath), 'icon.png');
        if (fs.existsSync(execIconPath)) return execIconPath;
        return '';
      } else {
        const devIconPath = path.join(__dirname, '../../icon.png');
        return fs.existsSync(devIconPath) ? devIconPath : '';
      }
    } catch {
      return '';
    }
  }

  destroy() {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.destroy();
    }

    this.cleanupTempFiles();
    this.bubbleWindow = null;
    this.currentBubblePosition = null;
  }

  generateBubbleHTML() {
    return buildBubbleHTML({
      bubbleSize: 48,
      iconPath: this.getIconPath(),
      clickCooldown: 300 // Default click cooldown in ms
    });
  }

  async loadBubbleContent() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      safeWriteFileSync(this.tempBubbleHtmlPath, this.bubbleHTML);
      await this.bubbleWindow.loadFile(this.tempBubbleHtmlPath);
    } catch (error) {
      console.error('BubbleManager: Failed to load bubble content:', error);
      throw error;
    }
  }

  setupBubbleEventHandlers() {
    if (!this.bubbleWindow) return;

    this.bubbleWindow.on('closed', () => {
      this.bubbleWindow = null;
      this.currentBubblePosition = null;
    });

    this.bubbleWindow.on('moved', () => {
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    });

    this.bubbleWindow.on('focus', () => {
    });

    this.bubbleWindow.on('blur', () => {
      this.resetDragState();
    });
  }

  enforceBubbleSize() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      const targetSize = 48;
      this.bubbleWindow.setSize(targetSize, targetSize, false);
      this.bubbleWindow.setMinimumSize(targetSize, targetSize);
      this.bubbleWindow.setMaximumSize(targetSize, targetSize);
    } catch (error) {
      console.warn('BubbleManager: Failed to enforce bubble size:', error);
    }
  }

  updateCurrentBubblePosition() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      const [x, y] = this.bubbleWindow.getPosition();
      this.currentBubblePosition = {
        x,
        y,
        size: 48
      };
    } catch (error) {
      console.warn('BubbleManager: Failed to update current position:', error);
    }
  }

  resetDragState() {
    this.dragState = {
      isActive: false,
      startPosition: { x: 0, y: 0 },
      startTime: 0,
      mode: 'bubble',
    };
    this.notifyDragStateChange();
  }

  notifyPositionChange() {
    if (!this.currentBubblePosition) return;
    
    const position = {
      x: this.currentBubblePosition.x,
      y: this.currentBubblePosition.y
    };

    this.onPositionChangeCallbacks.forEach(callback => {
      try {
        callback(position);
      } catch (error) {
        console.error('BubbleManager: Error in position change callback:', error);
      }
    });
  }

  notifyDragStateChange() {
    this.onDragStateChangeCallbacks.forEach(callback => {
      try {
        callback({ ...this.dragState });
      } catch (error) {
        console.error('BubbleManager: Error in drag state change callback:', error);
      }
    });
  }

  cleanupTempFiles() {
    try {
      if (fs.existsSync(this.tempBubbleHtmlPath)) {
        safeDeleteFileSync(this.tempBubbleHtmlPath);
      }
    } catch (error) {
      console.warn('BubbleManager: Failed to cleanup temp files:', error);
    }
  }
}
