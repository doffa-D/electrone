import { ipcMain } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import type { AppConfig, PythonProcessState, PythonProcessStatus } from '../types/index';
import { BubbleError } from '../types/index';
import { getConfig } from '../config/app-config';
import { WindowManager } from '../core/WindowManager';
import { PositionManager } from '../core/PositionManager';
import { PythonProcessManager } from './PythonProcessManager';

/**
 * Manages IPC communication between main and renderer processes
 * Provides type-safe, error-handled communication channels
 */
export class IPCManager {
  private config: AppConfig;
  private windowManager: WindowManager;
  private positionManager: PositionManager;
  private pythonProcessManager?: PythonProcessManager;

  constructor(windowManager: WindowManager, positionManager: PositionManager, pythonProcessManager?: PythonProcessManager) {
    this.config = getConfig();
    this.windowManager = windowManager;
    this.positionManager = positionManager;
    this.pythonProcessManager = pythonProcessManager;
    this.setupIPCHandlers();
  }

  /**
   * Setup all IPC handlers with error handling
   */
  private setupIPCHandlers(): void {
    // Window management
    ipcMain.handle('window:open-main', this.handleOpenMain.bind(this));
    ipcMain.handle('window:open-standalone', this.handleOpenStandalone.bind(this));
    ipcMain.handle('window:spawn-popup', this.handleSpawnPopup.bind(this));
    ipcMain.handle('window:set-size', this.handleSetSize.bind(this));
    ipcMain.handle('window:get-popup-size', this.handleGetPopupSize.bind(this));
    ipcMain.handle('window:standalone:minimize', this.handleStandaloneMinimize.bind(this));
    ipcMain.handle('window:standalone:maximize-toggle', this.handleStandaloneMaximizeToggle.bind(this));
    ipcMain.handle('window:standalone:close', this.handleStandaloneClose.bind(this));
    ipcMain.handle('window:close', this.handleCloseWindow.bind(this));

    // Drag operations
    ipcMain.handle('drag:start', this.handleDragStart.bind(this));
    ipcMain.handle('drag:move', this.handleDragMove.bind(this));
    ipcMain.handle('drag:end', this.handleDragEnd.bind(this));

    // App configuration
    ipcMain.handle('app:get-config', this.handleGetConfig.bind(this));
    ipcMain.handle('app:quit', this.handleQuit.bind(this));

    // System information
    ipcMain.handle('system:get-displays', this.handleGetDisplays.bind(this));
    ipcMain.handle('system:get-platform', this.handleGetPlatform.bind(this));

    // Python process management
    ipcMain.handle('python:get-status', this.handleGetPythonStatus.bind(this));
    ipcMain.handle('python:get-state', this.handleGetPythonState.bind(this));
    ipcMain.handle('python:restart', this.handleRestartPython.bind(this));

    // Debug listeners
    ipcMain.on('debug:positions', this.handleDebugPositions.bind(this));

    // Development helpers
    if (process.env.NODE_ENV === 'development') {
      ipcMain.handle('dev:reload-bubble', this.handleReloadBubble.bind(this));
      ipcMain.handle('dev:toggle-devtools', this.handleToggleDevTools.bind(this));
    }

    // Debug logging
    ipcMain.on('debug:log', this.handleDebugLog.bind(this));
    ipcMain.handle('debug:send-log', this.handleSendDebugLog.bind(this));
    ipcMain.handle('debug:print', this.handlePrint.bind(this));

    // This is the modern replacement for the deprecated `remote` module
    ipcMain.handle('is-popup-visible', async (): Promise<boolean> => {
      return this.windowManager?.isPopupVisible() ?? false;
    });

    // Simplified handler: no arguments are passed from the renderer.
    ipcMain.handle('end-drag', this.handleDragEnd.bind(this));

    ipcMain.handle('get-initial-popup-state', async () => {
      return this.windowManager?.getInitialPopupState() ?? {};
    });

    ipcMain.handle('window:is-standalone', (event) => {
      const webContents = event.sender;
      const standalone = this.windowManager.getStandaloneWindow();
      
      // Check if the current webContents belongs to the standalone window
      if (standalone && !standalone.isDestroyed()) {
        return webContents === standalone.webContents;
      }
      
      return false;
    });
  }

  /**
   * Setup app-related handlers
   */
  private setupAppHandlers(): void {
    ipcMain.handle('app:get-config', this.handleGetConfig.bind(this));
    ipcMain.handle('app:quit', this.handleQuit.bind(this));
  }

  /**
   * Setup system-related handlers
   */
  private setupSystemHandlers(): void {
    ipcMain.handle('system:get-displays', this.handleGetDisplays.bind(this));
    ipcMain.handle('system:get-platform', this.handleGetPlatform.bind(this));
  }

  /**
   * Setup debug-related handlers
   */
  private setupDebugHandlers(): void {
    ipcMain.on('debug:positions', this.handleDebugPositions.bind(this));
    ipcMain.on('debug:log', this.handleDebugLog.bind(this));
    ipcMain.handle('debug:send-log', this.handleSendDebugLog.bind(this));
  }

  /**
   * Spawn popup at arbitrary coordinates and size, optionally with tail settings
   */
  private async handleSpawnPopup(
    _event: IpcMainInvokeEvent,
    options: {
      x: number; y: number; width: number; height: number;
      tailPosition?: 'top' | 'bottom' | 'left' | 'right';
      tailOffset?: number;
    }
  ): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.isValidNumber(options?.x) || !this.isValidNumber(options?.y) ||
          !this.isValidNumber(options?.width) || !this.isValidNumber(options?.height)) {
        throw new BubbleError('Invalid spawn options', 'INVALID_ARGUMENTS');
      }
      await this.windowManager.spawnPopupAt(options);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to spawn popup:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Resize the popup window based on content size from renderer.
   */
  private async handleSetSize(
    _event: IpcMainInvokeEvent,
    width: number,
    height: number
  ): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.isValidNumber(width) || !this.isValidNumber(height)) {
        throw new BubbleError('Invalid size arguments', 'INVALID_ARGUMENTS');
      }
      this.windowManager.setPopupSize(width, height);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to set popup size:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Get the current size of the popup window
   */
  private async handleGetPopupSize(_event: IpcMainInvokeEvent): Promise<{ success: boolean; size?: { width: number; height: number }; error?: string }> {
    try {
      console.log('[IPCManager] Handling getPopupSize...');
      const size = this.windowManager.getPopupWindowSize();
      if (!size) {
        console.error('[IPCManager] getPopupWindowSize returned null.');
        throw new BubbleError('Popup window not available', 'WINDOW_NOT_AVAILABLE');
      }
      return { success: true, size };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get popup size:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Fast path: allow Python manager (or renderer) to request bubble placement via bounding box.
   */
  public placeBubbleFromBoundingBox(
    box: { left: number; top: number; width: number; height: number },
    click?: { x: number; y: number }
  ) {
    try {
      this.windowManager.placeBubbleByBoundingBox(box, click);
    } catch (e) {
      // no-op
    }
  }

  /**
   * Handle opening/toggling main window
   */
  private async handleOpenMain(_event: IpcMainInvokeEvent): Promise<{ success: boolean; error?: string }> {
    try {
      if (this.config.debug) {
        //console.log('===========================================');
        //console.log('[IPCManager] USER CLICKED BUBBLE');
        //console.log('===========================================');
        //this.windowManager.printVisibilityStatus();
      }
      await this.windowManager.togglePopup();
      if (this.config.debug) {
        //console.log('[IPCManager] After toggle:');
        //this.windowManager.printVisibilityStatus();
      }
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to open main window:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle opening standalone window
   */
  private async handleOpenStandalone(_event: IpcMainInvokeEvent, route?: string): Promise<{ success: boolean; error?: string }> {
    try {
      await this.windowManager.openStandalone(route);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to open standalone window:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Minimize standalone window
   */
  private async handleStandaloneMinimize(): Promise<{ success: boolean; error?: string }> {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new BubbleError('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
      win.minimize();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  /**
   * Toggle maximize/restore standalone window
   */
  private async handleStandaloneMaximizeToggle(): Promise<{ success: boolean; maximized?: boolean; error?: string }> {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new BubbleError('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
      if (win.isMaximized()) {
        win.unmaximize();
        return { success: true, maximized: false };
      } else {
        win.maximize();
        return { success: true, maximized: true };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  /**
   * Close standalone window
   */
  private async handleStandaloneClose(): Promise<{ success: boolean; error?: string }> {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new BubbleError('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
      win.close();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  /**
   * Handle closing focused window
   */
  private async handleCloseWindow(_event: IpcMainInvokeEvent): Promise<{ success: boolean; error?: string }> {
    try {
      this.windowManager.hidePopup();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to close window:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle drag start
   */
  private async handleDragStart(
    _event: IpcMainInvokeEvent, 
    screenX: number, 
    screenY: number
  ): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new BubbleError('Invalid drag coordinates', 'INVALID_COORDINATES');
      }

      //if (this.config.debug) console.log(`[IPCManager] USER STARTED DRAGGING BUBBLE at (${screenX}, ${screenY})`);
      this.windowManager.startDrag({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to start drag:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle drag move
   */
  private async handleDragMove(
    _event: IpcMainInvokeEvent, 
    screenX: number, 
    screenY: number
  ): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new BubbleError('Invalid drag coordinates', 'INVALID_COORDINATES');
      }

      // console.log(`[IPC] Received drag:move at (${screenX}, ${screenY})`);
      this.windowManager.handleDragMove({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to handle drag move:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle drag end from renderer.
   */
  private handleDragEnd(): void {
    try {
      this.windowManager.endDrag();
    } catch (error) {
      console.error('Failed to handle drag end:', error);
      // We log the error but don't re-throw, as we don't want to crash the main process.
    }
  }

  /**
   * Handle app configuration request
   */
  private async handleGetConfig(_event: IpcMainInvokeEvent): Promise<{ success: boolean; config?: AppConfig; error?: string }> {
    try {
      const configWithIcon = {
        ...this.config,
        bubble: {
          ...this.config.bubble,
          iconPath: this.windowManager.getIconPath(),
        },
      };
      return { success: true, config: configWithIcon };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get config:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle app quit request
   */
  private async handleQuit(_event: IpcMainInvokeEvent): Promise<{ success: boolean; error?: string }> {
    try {
      // Allow renderer to request app quit
      const { app } = await import('electron');
      app.quit();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to quit app:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle display information request
   */
  private async handleGetDisplays(_event: IpcMainInvokeEvent): Promise<{ success: boolean; displays?: any[]; error?: string }> {
    try {
      // Use PositionManager to get display information instead of direct screen API
      const displays = this.positionManager.getAllDisplays();
      return { success: true, displays };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get displays:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle platform information request
   */
  private async handleGetPlatform(_event: IpcMainInvokeEvent): Promise<{ success: boolean; platform?: string; error?: string }> {
    try {
      return { success: true, platform: process.platform };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get platform:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle bubble position request for tail tracking
   */
  private async handleGetBubblePosition(_event: IpcMainInvokeEvent): Promise<{ success: boolean; position?: { x: number; y: number }; error?: string }> {
    try {
      const bubbleWindow = this.windowManager.getBubbleWindow();
      if (!bubbleWindow || bubbleWindow.isDestroyed()) {
        throw new BubbleError('Bubble window not available', 'WINDOW_NOT_AVAILABLE');
      }

      const position = bubbleWindow.getPosition();
      return { success: true, position: { x: position[0], y: position[1] } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get bubble position:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Development helper: Reload bubble
   */
  private async handleReloadBubble(_event: IpcMainInvokeEvent): Promise<{ success: boolean; error?: string }> {
    try {
      const bubble = this.windowManager.getBubbleWindow();
      if (bubble && !bubble.isDestroyed()) {
        bubble.reload();
        return { success: true };
      } else {
        throw new BubbleError('Bubble window not available', 'WINDOW_NOT_AVAILABLE');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to reload bubble:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Development helper: Toggle dev tools
   */
  private async handleToggleDevTools(
    _event: IpcMainInvokeEvent,
    windowType: 'bubble' | 'popup' = 'popup'
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const window = windowType === 'bubble' 
        ? this.windowManager.getBubbleWindow()
        : this.windowManager.getPopupWindow();
      
      if (window && !window.isDestroyed()) {
        window.webContents.toggleDevTools();
        return { success: true };
      } else {
        throw new BubbleError(`${windowType} window not available`, 'WINDOW_NOT_AVAILABLE');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to toggle dev tools:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Debug logging from renderer to terminal
   */
  private handleDebugLog(_event: Electron.IpcMainEvent, message: string, data?: any): void {
    if (!this.config.debug) return;
    if (data !== undefined) {
      //console.log(`[RENDERER] ${message}`, data);
    } else {
      //console.log(`[RENDERER] ${message}`);
    }
  }

  /**
   * Send debug log to server and print to terminal
   */
  private async handleSendDebugLog(_event: IpcMainInvokeEvent, data: any): Promise<{ success: boolean; error?: string }> {
    if (!this.config.debug) return { success: true };
    try {
      // Print to terminal with formatted output
      //console.log('\n🔍 ===== DEBUG POSITIONING =====');
      //console.log(`⏰ Time: ${data.timestamp}`);
      //console.log(`🫧 Bubble: ${data.bubble.isAbove ? 'ABOVE' : 'BELOW'} popup`);
      //console.log(`   Position: (${data.bubble.position.x}, ${data.bubble.position.y})`);
      //console.log(`   Center: (${data.bubble.center.x}, ${data.bubble.center.y})`);
      //console.log(`🪟 Popup Window:`);
      //console.log(`   Screen: (${data.popup.screen.x}, ${data.popup.screen.y})`);
      //console.log(`   Window: (${data.popup.window.x}, ${data.popup.window.y})`);
      //console.log(`   Size: ${data.popup.rect.width}x${data.popup.rect.height}`);
      //console.log(`   Center: (${data.popup.center.x}, ${data.popup.center.y})`);
      //console.log(`🔺 Tail:`);
      //console.log(`   Attachment: ${data.tail.attachmentSide}`);
      //console.log(`   Position: ${data.tail.position} (raw: ${data.tail.rawPosition})`);
      //console.log(`   Direction: ${data.tail.facingDirection}`);
      //console.log(`   Render: ${data.tail.renderPosition}`);
      //console.log(`🃏 Card:`);
      //console.log(`   Position: ${data.card.positionRelativeToTail}`);
      //console.log(`   JSX Order: ${data.card.jsxOrder}`);
      //console.log(`   Flex: ${data.card.flexDirection}`);
      //console.log('================================\n');

      // TODO: Send to server endpoint when available
      // await fetch('http://localhost:8000/api/debug/positioning', {
      //   method: 'POST',
      //   headers: { 'Content-Type': 'application/json' },
      //   body: JSON.stringify(data)
      // });

      return { success: true };
    } catch (error) {
      console.error('Failed to send debug log:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  /**
   * Handle Python process status request
   */
  private async handleGetPythonStatus(_event: IpcMainInvokeEvent): Promise<{ 
    success: boolean; 
    status?: PythonProcessStatus; 
    error?: string 
  }> {
    try {
      if (!this.pythonProcessManager) {
        throw new BubbleError('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      const status = this.pythonProcessManager.getStatus();
      return { success: true, status };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get Python process status:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle Python process state request
   */
  private async handleGetPythonState(_event: IpcMainInvokeEvent): Promise<{ 
    success: boolean; 
    state?: PythonProcessState; 
    error?: string 
  }> {
    try {
      if (!this.pythonProcessManager) {
        throw new BubbleError('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      const state = this.pythonProcessManager.getState();
      return { success: true, state };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get Python process state:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Handle Python process restart request
   */
  private async handleRestartPython(_event: IpcMainInvokeEvent): Promise<{ 
    success: boolean; 
    error?: string 
  }> {
    try {
      if (!this.pythonProcessManager) {
        throw new BubbleError('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      await this.pythonProcessManager.restart();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to restart Python process:', error);
      return { success: false, error: message };
    }
  }

  /**
   * Validate that a value is a finite number
   */
  private isValidNumber(value: any): value is number {
    return typeof value === 'number' && isFinite(value);
  }


  /**
   * Cleanup IPC handlers
   */
  public destroy(): void {
    // Remove all handlers to prevent memory leaks
    const handlers = [
      'window:open-main',
      'window:close',
      'drag:start',
      'drag:move',
      'drag:end',
      'app:get-config',
      'app:quit',
      'system:get-displays',
      'system:get-platform',
      'system:get-bubble-position',
      'python:get-status',
      'python:get-state',
      'python:restart',
    ];

    // Development handlers
    if (process.env.NODE_ENV === 'development') {
      handlers.push('dev:reload-bubble', 'dev:toggle-devtools');
    }

    handlers.forEach(handler => {
      ipcMain.removeHandler(handler);
    });

    // Remove debug listeners
    ipcMain.removeAllListeners('debug:positions');
    ipcMain.removeAllListeners('debug:send-log');
  }

  /**
   * Handle debug position reports from Layout component
   */
  private handleDebugPositions(
    _event: Electron.IpcMainEvent,
    data: {
      windowX: number;
      windowY: number;
      windowWidth: number;
      windowHeight: number;
      attachmentSide: 'above' | 'below';
      tailTop?: number;
      tailBottom?: number;
    }
  ): void {
    if (!this.config.debug) return;
    // Get current bubble position for unified logging
    const bubblePos = this.windowManager.getCurrentBubblePosition();
    
    //console.log('\n=== POSITION DEBUG (FROM RENDERER) ===');
    if (bubblePos) {
      //console.log('Bubble:');
      //console.log(`  - Position: { x: ${bubblePos.x}, y: ${bubblePos.y} }`);
      //console.log(`  - Size: ${bubblePos.size}x${bubblePos.size}px`);
    }
    
    //console.log('Popup Window (bounds):');
    //console.log(`  - Position: { x: ${data.windowX}, y: ${data.windowY} }`);
    //console.log(`  - Size: ${data.windowWidth}x${data.windowHeight}px`);
    
    if (data.tailTop !== undefined && data.tailBottom !== undefined) {
      //console.log('Tail Position:');
      //console.log(`  - Attachment: ${data.attachmentSide}`);
      //console.log(`  - Top:    Y=${data.tailTop}`);
      //console.log(`  - Bottom: Y=${data.tailBottom}`);
    }
    
    //console.log('=======================================\n');
  }

  /**
   * Handle print to terminal request from renderer
   */
  private async handlePrint(_event: IpcMainInvokeEvent, data: any): Promise<{ success: boolean; error?: string }> {
    try {
      console.info(data);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to print to terminal:', error);
      return { success: false, error: message };
    }
  }
}
