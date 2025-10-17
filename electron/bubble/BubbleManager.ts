import { BrowserWindow, app } from 'electron';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Position, DragState } from '../types/index';
import { WindowError } from '../types/index';
import { getConfig } from '../config/app-config';
import { PositionManager } from '../core/PositionManager';
import { PersistenceManager } from '../core/PersistenceManager';
import { VisibilityManager } from '../core/VisibilityManager';
import { buildBubbleHTML } from './HTMLBuilder';
import { optimizeForSystemOverlay } from './OverlayOptimizer';
import { safeWriteFileSync, safeDeleteFileSync } from './FileUtils';
// import { throttle } from '../utils/throttle'; // Currently unused

// ES module compatibility
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Manages the floating bubble window
 * Handles bubble creation, positioning, dragging, and HTML content
 */
export class BubbleManager {
  private config = getConfig();
  private positionManager: PositionManager;
  private persistenceManager: PersistenceManager;
  private visibilityManager: VisibilityManager;
  
  private bubbleWindow: BrowserWindow | null = null;
  private bubbleHTML: string;
  private tempBubbleHtmlPath: string;
  private currentBubblePosition: { x: number; y: number; size: number } | null = null;

  // Drag state
  private dragState: DragState = {
    isActive: false,
    startPosition: { x: 0, y: 0 },
    startTime: 0,
    mode: 'bubble',
  };

  // Removed complex coalescing logic - using direct movement like old code

  // Event callbacks
  private onPositionChangeCallbacks: ((position: Position) => void)[] = [];
  private onDragStateChangeCallbacks: ((dragState: DragState) => void)[] = [];

  constructor(
    positionManager: PositionManager, 
    persistenceManager: PersistenceManager,
    visibilityManager: VisibilityManager
  ) {
    this.positionManager = positionManager;
    this.persistenceManager = persistenceManager;
    this.visibilityManager = visibilityManager;
    
    this.bubbleHTML = this.generateBubbleHTML();
    // Use system temp directory for production builds (asar files are read-only)
    const tempDir = app.isPackaged ? os.tmpdir() : __dirname;
    this.tempBubbleHtmlPath = path.join(tempDir, 'bubble-temp.html');
  }

  /**
   * Create and show the floating bubble window
   */
  public async createBubble(): Promise<void> {
    try {
      if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
        return;
      }

      // Get saved position or use default
      const position = await this.persistenceManager.loadBubblePosition() || 
        this.positionManager.getDefaultBubblePosition();

      //console.log('BubbleManager: Creating bubble at position:', position);

      // Create webPreferences with proper security settings
      const webPrefs = {
        nodeIntegration: false,
        contextIsolation: true,
        enableRemoteModule: false,
        webSecurity: true,
        preload: path.join(__dirname, 'preload.mjs'),
        backgroundThrottling: false,
        offscreen: false,
      };

      //console.log('Bubble webPreferences:', webPrefs);

      this.bubbleWindow = new BrowserWindow({
        width: this.config.bubble.size,
        height: this.config.bubble.size,
        x: position.x,
        y: position.y,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        transparent: this.config.bubble.transparent,
        hasShadow: false,
        useContentSize: true,
        minimizable: false,
        maximizable: false,
        closable: true,
        focusable: false,  // Prevent focus to avoid premature destruction
        webPreferences: webPrefs,
      });

      //console.log('BubbleManager: Bubble window created at', position);
        
      // Force initial size enforcement to fix Windows border issues
      this.enforceBubbleSize();

      // Platform-specific system overlay enhancements
      optimizeForSystemOverlay(this.bubbleWindow);

      // Load bubble HTML content
      await this.loadBubbleContent();
      //console.log('BubbleManager: Bubble content loaded');

      // Set up event handlers
      this.setupBubbleEventHandlers();
      //console.log('BubbleManager: Bubble event handlers set');
      
      // Check if window is still valid after setup
      //console.log('BubbleManager: Window valid after setup:', !this.bubbleWindow?.isDestroyed());

      // Force correct size after creation to handle DPI scaling issues
      this.enforceBubbleSize();
      //console.log('BubbleManager: Bubble size enforced');
      
      // Register and show the bubble window
      //console.log('BubbleManager: About to register window, valid:', !this.bubbleWindow?.isDestroyed());
      this.visibilityManager.registerWindow('bubble', this.bubbleWindow);
      //console.log('BubbleManager: Window registered, valid:', !this.bubbleWindow?.isDestroyed());
      this.visibilityManager.show('bubble');
      //console.log('BubbleManager: Window shown, valid:', !this.bubbleWindow?.isDestroyed());

      // Update current position
      this.updateCurrentBubblePosition();

      // Window created successfully

    } catch (error) {
      console.error('BubbleManager: Failed to create bubble window:', error);
      throw new WindowError('Failed to create bubble window', { originalError: error });
    }
  }

  /**
   * Show the bubble window
   */
  public showBubble(): void {
    this.visibilityManager.show('bubble');
  }

  /**
   * Hide the bubble window
   */
  public hideBubble(): void {
    this.visibilityManager.hide('bubble');
  }

  /**
   * Get current bubble position and size
   */
  public getCurrentBubblePosition(): { x: number; y: number; size: number } | null {
    // Always get live position from window if available and update cache
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      const livePosition = { x, y, size: this.config.bubble.size };
      
      // Check if cached position differs from live position
      if (this.currentBubblePosition) {
        const deltaX = Math.abs(this.currentBubblePosition.x - x);
        const deltaY = Math.abs(this.currentBubblePosition.y - y);
        if (deltaX > 1 || deltaY > 1) {
          //console.log('🎯 [BubbleManager] WARNING: Cached position was stale! Updating...');
          //console.log('🎯 [BubbleManager] Old cached:', this.currentBubblePosition);
          //console.log('🎯 [BubbleManager] New live:', livePosition);
          
          // Update cached position to match live position
          this.currentBubblePosition = livePosition;
        }
      } else {
        // No cached position, use live position
        this.currentBubblePosition = livePosition;
      }
      
      //console.log('🎯 [BubbleManager] getCurrentBubblePosition() returning:', this.currentBubblePosition);
      return this.currentBubblePosition;
    } else {
      //console.log('🎯 [BubbleManager] No bubble window available, returning cached:', this.currentBubblePosition);
      return this.currentBubblePosition;
    }
  }

  /**
   * Get the bubble window instance
   */
  public getBubbleWindow(): BrowserWindow | null {
    return this.bubbleWindow;
  }

  /**
   * Check if bubble is visible
   */
  public isBubbleVisible(): boolean {
    return this.visibilityManager.isVisible('bubble');
  }

  /**
   * Start drag operation
   */
  public startDrag(startPosition: Position): void {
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

    //console.log('BubbleManager: Drag started at', startPosition);
    this.notifyDragStateChange();
  }

  /**
   * Handle drag move - simplified approach like the old working code
   */
  public handleDragMove(currentPosition: Position): void {
    if (!this.dragState.isActive || !this.bubbleWindow || this.bubbleWindow.isDestroyed()) {
      return;
    }

    // Direct movement like the old code - calculate bubble position from mouse
    const bubblePosition = this.positionManager.getBubblePositionFromMouse(currentPosition, {
      width: this.config.bubble.size,
      height: this.config.bubble.size
    });

    // Move bubble directly using setBounds (like old code)
    this.bubbleWindow.setBounds({
      x: bubblePosition.x,
      y: bubblePosition.y,
      width: this.config.bubble.size,
      height: this.config.bubble.size
    }, false);

    // Update current position tracking
    this.updateCurrentBubblePosition();
    
    // Notify listeners of position change
    this.notifyPositionChange();
    
    // Save position
    this.persistenceManager.saveBubblePosition(bubblePosition);
  }

  /**
   * End drag operation
   */
  public endDrag(): void {
    if (!this.dragState.isActive) return;

    const dragDuration = Date.now() - this.dragState.startTime;
    //console.log('BubbleManager: Drag ended, duration:', dragDuration, 'ms');

    this.resetDragState();
    
    // Save final position
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      this.persistenceManager.saveBubblePosition({ x, y });
      this.updateCurrentBubblePosition();
    }
  }

  /**
   * Set the bubble's position.
   */
  public setPosition(position: Position): void {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.setPosition(position.x, position.y, false);
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    }
  }

  /**
   * Register callback for position changes
   */
  public onPositionChange(callback: (position: Position) => void): void {
    this.onPositionChangeCallbacks.push(callback);
  }

  /**
   * Register callback for drag state changes
   */
  public onDragStateChange(callback: (dragState: DragState) => void): void {
    this.onDragStateChangeCallbacks.push(callback);
  }

  /**
   * Get icon path for bubble
   */
  public getIconPath(): string {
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

  /**
   * Cleanup and destroy bubble window
   */
  public destroy(): void {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.destroy();
    }

    this.cleanupTempFiles();
    this.bubbleWindow = null;
    this.currentBubblePosition = null;
  }

  // Private methods

  private generateBubbleHTML(): string {
    return buildBubbleHTML({
      bubbleSize: this.config.bubble.size,
      iconPath: this.getIconPath(),
      clickCooldown: 300 // Default click cooldown in ms
    });
  }

  private async loadBubbleContent(): Promise<void> {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      // Write HTML to temp file
      safeWriteFileSync(this.tempBubbleHtmlPath, this.bubbleHTML);
      
      // Load the temp HTML file
      await this.bubbleWindow.loadFile(this.tempBubbleHtmlPath);
    } catch (error) {
      console.error('BubbleManager: Failed to load bubble content:', error);
      throw error;
    }
  }

  private setupBubbleEventHandlers(): void {
    if (!this.bubbleWindow) return;

    this.bubbleWindow.on('closed', () => {
      // console.log('🚨 [BubbleManager] Bubble window CLOSED event fired!');
      //console.trace('Stack trace for bubble window closure:');
      this.bubbleWindow = null;
      this.currentBubblePosition = null;
    });

    this.bubbleWindow.on('moved', () => {
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    });

    this.bubbleWindow.on('focus', () => {
      //console.log('BubbleManager: Bubble gained focus (should not happen)');
    });

    this.bubbleWindow.on('blur', () => {
      this.resetDragState();
    });
  }

  private enforceBubbleSize(): void {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      const targetSize = this.config.bubble.size;
      this.bubbleWindow.setSize(targetSize, targetSize, false);
      this.bubbleWindow.setMinimumSize(targetSize, targetSize);
      this.bubbleWindow.setMaximumSize(targetSize, targetSize);
    } catch (error) {
      console.warn('BubbleManager: Failed to enforce bubble size:', error);
    }
  }

  // Removed moveBubbleToPosition - using direct setBounds in handleDragMove like old code

  private updateCurrentBubblePosition(): void {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;

    try {
      const [x, y] = this.bubbleWindow.getPosition();
      this.currentBubblePosition = {
        x,
        y,
        size: this.config.bubble.size
      };
    } catch (error) {
      console.warn('BubbleManager: Failed to update current position:', error);
    }
  }

  private resetDragState(): void {
    this.dragState = {
      isActive: false,
      startPosition: { x: 0, y: 0 },
      startTime: 0,
      mode: 'bubble',
    };
    this.notifyDragStateChange();
  }

  private notifyPositionChange(): void {
    if (!this.currentBubblePosition) return;
    
    const position: Position = {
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

  private notifyDragStateChange(): void {
    this.onDragStateChangeCallbacks.forEach(callback => {
      try {
        callback({ ...this.dragState });
      } catch (error) {
        console.error('BubbleManager: Error in drag state change callback:', error);
      }
    });
  }

  private cleanupTempFiles(): void {
    try {
      if (fs.existsSync(this.tempBubbleHtmlPath)) {
        safeDeleteFileSync(this.tempBubbleHtmlPath);
      }
    } catch (error) {
      console.warn('BubbleManager: Failed to cleanup temp files:', error);
    }
  }
}
