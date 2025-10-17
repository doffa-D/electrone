import { BrowserWindow, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAdaptiveZoom } from './ZoomManager.js';
import { app } from 'electron';

// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class PopupManager {
  constructor(
    positionManager,
    visibilityManager
  ) {
    this.positionManager = positionManager;
    this.visibilityManager = visibilityManager;
    
    this.popupWindow = null;
    this.isPopupInitialized = false;
    this.autoHideTimer = null;
    
    this.lastAttachmentSide = null;
    this.lastPlacedPosition = null;
  }

  async createPopup(bubblePosition) {
    try {
      if (!this.popupWindow || this.popupWindow.isDestroyed()) {
        this.isPopupInitialized = false;
        
        const initialSize = {
          width: 1,
          height: 1
        };
        
        const { position: initialPos, side: initialSide } = this.positionManager.calculatePopupPositionFixed(
          bubblePosition, 
          initialSize, 
          null
        );
        this.lastAttachmentSide = initialSide;

        this.popupWindow = new BrowserWindow({
          width: initialSize.width,
          height: initialSize.height,
          x: initialPos.x,
          y: initialPos.y,
          show: false,
          frame: false,
          alwaysOnTop: true,
          resizable: false,
          transparent: true,
          hasShadow: false,
          useContentSize: true,
          skipTaskbar: true,
          minimizable: false,
          maximizable: false,
          focusable: true,
          webPreferences: {
            preload: path.join(app.getAppPath(), 'dist-electron/main.mjs'),
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            backgroundThrottling: false,
          },
        });
        
        if (process.env.NODE_ENV === 'development') {
          this.popupWindow.webContents.openDevTools({ mode: 'detach' });
        }
        
        await this.loadPopupContent();
        this.setupPopupEventHandlers();
        this.visibilityManager.registerWindow('popup', this.popupWindow);
      }

      const currentBounds = this.popupWindow.getBounds();
      const { position: newPosition, side: newSide } = this.positionManager.calculatePopupPositionFixed(
        bubblePosition,
        { width: currentBounds.width, height: currentBounds.height },
        null
      );
      this.lastAttachmentSide = newSide;
      this.popupWindow.setPosition(newPosition.x, newPosition.y, false);

      this.visibilityManager.show('popup');
      
      if (!this.isPopupInitialized) {
        this.popupWindow.focus();
        this.isPopupInitialized = true;
      }
      
      this.sendTailPositionUpdate(bubblePosition);
      this.applyAdaptiveZoom();

    } catch (error) {
      console.error('PopupManager: Failed to create popup window:', error);
      throw new Error('Failed to create popup window', { cause: error });
    }
  }

  showPopup() {
    this.visibilityManager.show('popup');
    this.clearAutoHide();
  }

  hidePopup() {
    this.visibilityManager.hide('popup');
    this.clearAutoHide();
  }

  isPopupVisible() {
    return this.visibilityManager.isVisible('popup');
  }

  getPopupWindow() {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      return this.popupWindow;
    }
    console.log('[PopupManager] getPopupWindow returning NULL. Window destroyed or not set.');
    return null;
  }

  getWindowSize() {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      const [width, height] = this.popupWindow.getSize();
      return { width, height };
    }
    console.log('[PopupManager] getWindowSize returning NULL. Window destroyed or not set.');
    return null;
  }

  movePopupWithBubble(bubblePosition) {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      const popupSize = this.popupWindow.getSize();
      const currentPopupBounds = this.popupWindow.getBounds();
      const bubbleSize = 24; // Hardcoded default value
      const bubbleCenterX = bubblePosition.x + bubbleSize / 2;

      const { position: tempPosition, side: newSide } = this.positionManager.calculatePopupPositionFixed(
        bubblePosition,
        { width: popupSize[0], height: popupSize[1] },
        this.lastAttachmentSide
      );

      const newPopupY = tempPosition.y;
      let newPopupX = currentPopupBounds.x;

      const minTailPosition = this.positionManager.getPositioningConfig().minTailPosition;
      const maxTailPosition = popupSize[0] - this.positionManager.getPositioningConfig().minTailPosition;
      const relativeTailPosition = bubbleCenterX - newPopupX;
      const tailOutOfBounds = relativeTailPosition < minTailPosition || relativeTailPosition > maxTailPosition;

      if (tailOutOfBounds) {
        if (relativeTailPosition < minTailPosition) {
          newPopupX = bubbleCenterX - minTailPosition;
        } else {
          newPopupX = bubbleCenterX - maxTailPosition;
        }
      }

      const allDisplays = screen.getAllDisplays();
      let minX = Infinity;
      let maxX = -Infinity;
      allDisplays.forEach(d => {
        minX = Math.min(minX, d.bounds.x);
        maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
      });
      const finalMaxX = maxX - popupSize[0];
      newPopupX = Math.round(Math.max(minX, Math.min(newPopupX, finalMaxX)));

      this.popupWindow.setPosition(newPopupX, newPopupY, false);
      this.lastAttachmentSide = newSide;
      this.sendTailPositionUpdate(bubblePosition);
    }
  }

  setSize(width, height, bubblePosition) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;

    try {
      const intWidth = Math.round(width);
      const intHeight = Math.round(height);
      
      console.log(`[PopupManager] Setting window size to: ${intWidth}px width, ${intHeight}px height`);
      this.popupWindow.setSize(intWidth, intHeight, false);
      
      if (bubblePosition) {
        const { position: newPosition } = this.positionManager.calculatePopupPositionFixed(
          bubblePosition,
          { width: intWidth, height: intHeight },
          this.lastAttachmentSide
        );
        this.popupWindow.setPosition(newPosition.x, newPosition.y, false);

        const popupBounds = this.popupWindow.getBounds();
        const bubbleSize = 24; // A default/fallback size for the bubble
        
        const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
        const bubbleCenterY = bubblePosition.y + bubbleSize / 2;
        
        const popupCenterX = popupBounds.x + popupBounds.width / 2;
        const popupCenterY = popupBounds.y + popupBounds.height / 2;
        
        const distance = Math.sqrt(
          Math.pow(popupCenterX - bubbleCenterX, 2) + Math.pow(popupCenterY - bubbleCenterY, 2)
        );
        
        console.log(`[PopupManager] Distance between bubble and popup centers: ${distance.toFixed(2)}px`);
        
        // Calculate accurate edge-to-edge gap between popup and bubble
        // Find the closest edges in both directions
        const bubbleLeft = bubblePosition.x;
        const bubbleRight = bubblePosition.x + bubbleSize;
        const bubbleTop = bubblePosition.y;
        const bubbleBottom = bubblePosition.y + bubbleSize;
        
        const popupLeft = popupBounds.x;
        const popupRight = popupBounds.x + popupBounds.width;
        const popupTop = popupBounds.y;
        const popupBottom = popupBounds.y + popupBounds.height;
        
        // Calculate minimum distances between closest edges
        // Horizontal gap: distance between closest vertical edges
        const horizontalGap = Math.max(
          bubbleLeft - popupRight,  // bubble left to popup right
          popupLeft - bubbleRight   // popup left to bubble right
        );
        
        // Vertical gap: distance between closest horizontal edges
        const verticalGap = Math.max(
          bubbleTop - popupBottom,  // bubble top to popup bottom
          popupTop - bubbleBottom   // popup top to bubble bottom
        );
        
        // The actual gap is the maximum of the two (if positive) or indicates overlap
        const actualGap = Math.max(horizontalGap, verticalGap);
        
        console.log(`[PopupManager] === GAP ANALYSIS ===`);
        console.log(`[PopupManager] Bubble: x=${bubblePosition.x}, y=${bubblePosition.y}, size=${bubbleSize}px`);
        console.log(`[PopupManager] Popup: x=${popupBounds.x}, y=${popupBounds.y}, size=${popupBounds.width}x${popupBounds.height}px`);
        console.log(`[PopupManager] Horizontal gap: ${horizontalGap.toFixed(2)}px`);
        console.log(`[PopupManager] Vertical gap: ${verticalGap.toFixed(2)}px`);
        console.log(`[PopupManager] Minimum edge-to-edge gap: ${actualGap.toFixed(2)}px`);
        console.log(`[PopupManager] Center-to-center distance: ${distance.toFixed(2)}px`);
      }
    } catch (error) {
      console.warn('PopupManager: Failed to set popup size:', error);
    }
  }

  handlePopupResize(newSize) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;

    try {
      this.popupWindow.setSize(newSize.width, newSize.height, false);
    } catch (error) {
      console.warn('PopupManager: Failed to handle popup resize:', error);
    }
  }

  setAutoHide(delay = 10000) {
    this.clearAutoHide();
    
    this.autoHideTimer = setTimeout(() => {
      this.hidePopup();
    }, delay);
  }

  clearAutoHide() {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
  }

  destroy() {
    this.clearAutoHide();

    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      this.popupWindow.destroy();
    }

    this.popupWindow = null;
    this.isPopupInitialized = false;
    this.lastAttachmentSide = null;
    this.lastPlacedPosition = null;
  }

  async loadPopupContent() {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;

    try {
      if (process.env.VITE_DEV_SERVER_URL) {
        const popupUrl = new URL('popup', process.env.VITE_DEV_SERVER_URL).href;
        await this.popupWindow.loadURL(popupUrl);
      } else {
        await this.popupWindow.loadFile(path.join(app.getAppPath(), 'dist/index.html'), { hash: '/popup' });
      }
      console.log('PopupManager: Popup content loaded successfully');
    } catch (error) {
      console.error('PopupManager: Failed to load popup content:', error);
      throw error;
    }
  }

  setupPopupEventHandlers() {
    if (!this.popupWindow) return;

    this.popupWindow.on('closed', () => {
      this.popupWindow = null;
      this.isPopupInitialized = false;
    });

    this.popupWindow.on('ready-to-show', () => {
      this.isPopupInitialized = true;
    });

    this.popupWindow.on('focus', () => {
      this.clearAutoHide();
    });

    this.popupWindow.webContents.on('did-finish-load', () => {
      console.log('[PopupManager] Event: did-finish-load. Sending popup-is-ready.');
      this.isPopupInitialized = true;
      this.popupWindow?.webContents.send('popup-is-ready');
    });
  }

  sendTailPositionUpdate(bubblePosition) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;

    const popupBounds = this.popupWindow.getBounds();
    const bubbleSize = 24; // Hardcoded default value
    const bubbleCenterX = bubblePosition.x + bubbleSize / 2;

    const tailPosition = Math.max(
      24,
      Math.min(popupBounds.width - 24, bubbleCenterX - popupBounds.x)
    );

    if (!this.lastAttachmentSide) return;

    const rendererSide = this.lastAttachmentSide === 'above' ? 'below' : 'above';

    const data = {
      attachmentSide: rendererSide,
      tailPosition,
      tailHeight: 10, // Hardcoded default value
    };

    this.popupWindow.webContents.send('tail-position-update', data);
  }

  applyAdaptiveZoom() {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;

    try {
      applyAdaptiveZoom(this.popupWindow);
    } catch (error) {
      console.warn('PopupManager: Failed to apply adaptive zoom:', error);
    }
  }
}
