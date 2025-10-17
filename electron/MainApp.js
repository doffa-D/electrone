import { app } from 'electron';
import { PositionManager } from './core/PositionManager.js';
import { PersistenceManager } from './core/PersistenceManager.js';
import { VisibilityManager } from './core/VisibilityManager.js';
import { WindowManager } from './core/WindowManager.js';
import { IPCManager } from './services/IPCManager.js';
import { TrayManager } from './services/TrayManager.js';
import { PythonProcessManager } from './services/PythonProcessManager.js';
import { PopupManager } from './popup/PopupManager.js';
import { StandaloneManager } from './standalone/StandaloneManager.js';

export class MainApp {
  
  static BUBBLE_AUTOHIDE_DELAY_MS = 300;

  constructor() {
    
    // Initialize core managers
    this.positionManager = new PositionManager();
    this.persistenceManager = new PersistenceManager();
    this.visibilityManager = new VisibilityManager();
    
    // Initialize window managers
    this.popupManager = new PopupManager(
      this.positionManager,
      this.visibilityManager
    );
    
    this.standaloneManager = new StandaloneManager();
    
    // Initialize window manager which orchestrates bubble and popup
    this.windowManager = new WindowManager(
      this.positionManager,
      this.persistenceManager
    );
    
    // Initialize service managers
    this.trayManager = new TrayManager();
    this.pythonProcessManager = new PythonProcessManager();
    this.ipcManager = new IPCManager(
      this.windowManager,
      this.positionManager,
      this.pythonProcessManager
    );
    
    this.isInitialized = false;
    this.isDestroyed = false;

    // Wire up dependencies
    this.trayManager.setWindowManager(this.windowManager);
    
    // Setup inter-manager communication
    this.setupBubbleCallbacks();
    this.setupPythonMessageHandler();
    
    // Setup lifecycle hooks
    app.on('before-quit', () => {
      this.shutdown().catch(() => {});
    });
  }

  async initialize() {
    if (this.isInitialized) return;

    if (!app.isReady()) {
      await app.whenReady();
    }

    // Create the bubble window
    await this.windowManager.createBubble();
    
    // Create tray
    this.trayManager.createTray();
    
    // Open standalone window
    // await this.standaloneManager.openStandalone();

    // Start Python process
    try {
      await this.pythonProcessManager.start();
    } catch (e) {
      console.warn('Failed to start Python process, continuing without it');
    }

    this.isInitialized = true;
  }

  async shutdown() {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    
    console.log('MainApp: Shutting down...');
    
    try {
      if (this.pythonProcessManager) {
        await this.pythonProcessManager.stop();
      }
    } catch (e) {}
    
    // Clean up managers
    try { this.trayManager.destroy(); } catch {}
    try { this.ipcManager.destroy(); } catch {}
    try { this.windowManager.destroy(); } catch {}
    
    app.quit();
  }

  setupBubbleCallbacks() {
    // When bubble position changes, inform Python process
    this.windowManager.onBubblePositionChange((position) => {
      if (this.pythonProcessManager?.isHealthy()) {
        this.pythonProcessManager.send({
          type: 'bubble_position_changed',
          payload: {
            x: position.x,
            y: position.y,
            width: 48, // Bubble size is fixed for now
            height: 48,
          },
        });
      }
    });

    // Handle drag state changes
    this.windowManager.onDragStateChange((dragState) => {
      if (dragState.isActive) {
        // Hide popup during drag for better performance
        if (this.popupManager.isPopupVisible()) {
          this.popupManager.hidePopup();
        }
      }
    });
  }

  setupPythonMessageHandler() {
    this.pythonProcessManager.setMessageHandler((message) => {
      this.handlePythonMessage(message);
    });
  }

  handlePythonMessage(message) {
    if (!message || !message.type) return;

    switch (message.type) {
      case 'show_bubble':
        this.handleShowBubble(message.payload);
        break;
      case 'hide_bubble':
        this.windowManager.hideBubble();
        break;
      case 'activate_and_position_bubble':
        this.handleActivateAndPosition(message.payload);
        break;
    }
  }
  
  handleShowBubble(payload) {
    const isEditable = payload?.is_editable ?? false;
    if (false) {
      console.log(`[MainApp] Element ${isEditable ? 'editable' : 'non-editable'} detected -> updating bubble (auto-hide ${false ? 'enabled' : 'disabled'})`);
      this.printVisibilityStatus();
    }

    if (false) {
      if (isEditable) {
        // For editable fields, hide the bubble after a short delay
        this.scheduleBubbleHide(MainApp.BUBBLE_AUTOHIDE_DELAY_MS);
      } else {
        // For non-editable fields, cancel any pending hide and show the bubble
        this.cancelScheduledBubbleHide();
      }
    } else {
      // If auto-hide is disabled, just ensure the bubble is visible
      if (!this.windowManager.isBubbleVisible()) {
        this.windowManager.showBubble();
      }
    }
  }
  
  async handleActivateAndPosition(payload) {
    try {
      const bb = payload.bounding_box;
      const click = payload.click_coordinates;
      
      // Check if click is on our bubble
      const bubbleWindow = this.windowManager.getBubbleWindow();
      const isClickOnBubble = bubbleWindow && !bubbleWindow.isDestroyed() &&
        click.x >= bubbleWindow.getBounds().x && click.x <= bubbleWindow.getBounds().x + bubbleWindow.getBounds().width &&
        click.y >= bubbleWindow.getBounds().y && click.y <= bubbleWindow.getBounds().y + bubbleWindow.getBounds().height;

      if (isClickOnBubble) {
        console.log('[MainApp] Click on bubble detected, ignoring activation.');
        return;
      }
      
      if (this.popupManager.isPopupVisible()) {
        console.log('[MainApp] Click on Electron window (bubble/popup) -> ignoring');
        return;
      }

      await this.windowManager.placeBubbleByBoundingBox(bb, click);
    } catch (error) {
      console.error('Failed to activate and position bubble:', error);
    }
  }
  
  scheduleBubbleHide(delayMs) {
    // Implementation would schedule bubble hide after delay
    setTimeout(() => {
      this.windowManager.hideBubble();
    }, delayMs);
  }

  cancelScheduledBubbleHide() {
    // Implementation would clear any scheduled hide operations
    // For now, just ensure bubble is visible
    if (!this.windowManager.isBubbleVisible()) {
      this.windowManager.showBubble();
    }
  }

  printVisibilityStatus() {
    console.log('[MainApp] Visibility Status:', {
      bubbleVisible: this.windowManager.isBubbleVisible(),
      popupVisible: this.popupManager.isPopupVisible(),
      // standaloneVisible: this.standaloneManager.isStandaloneVisible(),
    });
  }
}
