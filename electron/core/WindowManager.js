import { app, BrowserWindow } from 'electron';
import { PositionManager } from './PositionManager.js';
import { PersistenceManager } from './PersistenceManager.js';
import { VisibilityManager } from './VisibilityManager.js';
import { BubbleManager } from '../bubble/BubbleManager.js';
import { PopupManager } from '../popup/PopupManager.js';
import { StandaloneManager } from '../standalone/StandaloneManager.js';

export class WindowManager {
  
  constructor(positionManager, persistenceManager, _trayManager) {
    
    this.positionManager = positionManager;
    this.persistenceManager = persistenceManager;
    this.visibilityManager = new VisibilityManager();
    
    this.bubbleManager = new BubbleManager(
      this.positionManager,
      this.persistenceManager,
      this.visibilityManager
    );
    
    this.popupManager = new PopupManager(
      this.positionManager,
      this.visibilityManager
    );
    
    this.standaloneManager = new StandaloneManager();
    
    this.setupAppEventHandlers();
    this.setupVisibilityCallbacks();
    this.setupBubbleCallbacks();
  }

  async createBubble() {
    return this.bubbleManager.createBubble();
  }

  showBubble() {
    this.bubbleManager.showBubble();
  }

  hideBubble() {
    this.bubbleManager.hideBubble();
  }

  isBubbleVisible() {
    return this.bubbleManager.isBubbleVisible();
  }

  getBubbleWindow() {
    return this.bubbleManager.getBubbleWindow();
  }

  getCurrentBubblePosition() {
    return this.bubbleManager.getCurrentBubblePosition();
  }
  
  onBubblePositionChange(callback) {
    this.bubbleManager.onPositionChange(callback);
  }

  onDragStateChange(callback) {
    this.bubbleManager.onDragStateChange(callback);
  }

  async createPopup() {
    const bubblePosition = this.bubbleManager.getCurrentBubblePosition();
    if (!bubblePosition) {
      throw new Error('Cannot create popup: bubble position not available');
    }
    
    return this.popupManager.createPopup({ x: bubblePosition.x, y: bubblePosition.y });
  }

  showPopup() {
    this.popupManager.showPopup();
  }

  hidePopup() {
    this.popupManager.hidePopup();
  }

  isPopupVisible() {
    return this.popupManager.isPopupVisible();
  }

  async togglePopup() {
    if (this.popupManager.isPopupVisible()) {
      this.popupManager.hidePopup();
    } else {
      if (!this.bubbleManager.isBubbleVisible()) {
        await this.bubbleManager.createBubble();
      }
      
      let bubblePosition = this.bubbleManager.getCurrentBubblePosition();
      
      if (!bubblePosition) {
        const bubbleWindow = this.bubbleManager.getBubbleWindow();
        if (bubbleWindow && !bubbleWindow.isDestroyed()) {
          const [x, y] = bubbleWindow.getPosition();
          bubblePosition = { x, y };
        }
      }
      
      if (!bubblePosition) {
        throw new Error('Cannot create popup: bubble position not available');
      }
      
      await this.popupManager.createPopup({ x: bubblePosition.x, y: bubblePosition.y });
    }
  }

  setPopupSize(width, height) {
    const bubblePosition = this.bubbleManager.getCurrentBubblePosition();
    this.popupManager.setSize(width, height, bubblePosition);
  }

  getPopupWindowSize() {
    return this.popupManager.getWindowSize();
  }

  async openStandalone(route) {
    return this.standaloneManager.openStandalone(route);
  }

  minimizeStandalone() {
    this.standaloneManager.minimizeStandalone();
  }

  toggleMaximizeStandalone() {
    this.standaloneManager.toggleMaximizeStandalone();
  }

  closeStandalone() {
    this.standaloneManager.closeStandalone();
  }

  isStandaloneVisible() {
    return this.standaloneManager.isStandaloneVisible();
  }

  startDrag(startPosition) {
    this.bubbleManager.startDrag(startPosition);
  }

  handleDragMove(currentPosition) {
    this.bubbleManager.handleDragMove(currentPosition);
    
    if (this.popupManager.isPopupVisible()) {
      const bubblePos = this.bubbleManager.getCurrentBubblePosition();
      if (bubblePos) {
        this.popupManager.movePopupWithBubble({ x: bubblePos.x, y: bubblePos.y });
      }
    }
  }

  dragMove(currentPosition) {
    this.handleDragMove(currentPosition);
  }

  endDrag() {
    this.bubbleManager.endDrag();
  }

  async placeBubbleByBoundingBox(box, click) {
    const newPosition = await this.positionManager.placeBubbleByBoundingBox(box, click);
    this.bubbleManager.setPosition(newPosition);
  }

  getPopupWindow() {
    return this.popupManager.getPopupWindow();
  }

  getStandaloneWindow() {
    return this.standaloneManager.getStandaloneWindow();
  }

  getIconPath() {
    return this.bubbleManager.getIconPath();
  }

  printVisibilityStatus() {
  }

  destroy() {
    this.visibilityManager.destroy();
    this.bubbleManager.destroy();
    this.popupManager.destroy();
    this.standaloneManager.destroy();
  }

  setupAppEventHandlers() {
    app.on('before-quit', () => {
      this.destroy();
    });

    app.on('window-all-closed', () => {
      if (!true) {
        app.quit();
      }
    });
  }

  setupVisibilityCallbacks() {
    this.visibilityManager.onHide('popup', () => {
    });

    this.visibilityManager.onShow('popup', () => {
    });

    this.visibilityManager.onHide('bubble', () => {
      this.popupManager.hidePopup();
    });

    this.visibilityManager.onShow('bubble', () => {
    });
  }

  setupBubbleCallbacks() {
    this.bubbleManager.onPositionChange((position) => {
      if (this.popupManager.isPopupVisible()) {
        this.popupManager.movePopupWithBubble(position);
      }
    });
  }
}
