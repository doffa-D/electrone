import { ipcMain } from 'electron';

export class IPCManager {
  constructor(windowManager, positionManager, pythonProcessManager) {
    this.windowManager = windowManager;
    this.positionManager = positionManager;
    this.pythonProcessManager = pythonProcessManager;
    this.setupIPCHandlers();
  }

  setupIPCHandlers() {
    ipcMain.handle('window:open-main', this.handleOpenMain.bind(this));
    ipcMain.handle('window:open-standalone', this.handleOpenStandalone.bind(this));
    ipcMain.handle('window:spawn-popup', this.handleSpawnPopup.bind(this));
    ipcMain.handle('window:set-size', this.handleSetSize.bind(this));
    ipcMain.handle('window:get-popup-size', this.handleGetPopupSize.bind(this));
    ipcMain.handle('window:standalone:minimize', this.handleStandaloneMinimize.bind(this));
    ipcMain.handle('window:standalone:maximize-toggle', this.handleStandaloneMaximizeToggle.bind(this));
    ipcMain.handle('window:standalone:close', this.handleStandaloneClose.bind(this));
    ipcMain.handle('window:close', this.handleCloseWindow.bind(this));
    ipcMain.handle('window:get-popup-position', this.handleGetPopupPosition.bind(this));

    ipcMain.on('log', this.handleLog.bind(this));

    ipcMain.handle('drag:start', this.handleDragStart.bind(this));
    ipcMain.handle('drag:move', this.handleDragMove.bind(this));
    ipcMain.handle('drag:end', this.handleDragEnd.bind(this));

    ipcMain.handle('app:get-config', this.handleGetConfig.bind(this));
    ipcMain.handle('app:quit', this.handleQuit.bind(this));

    ipcMain.handle('system:get-displays', this.handleGetDisplays.bind(this));
    ipcMain.handle('system:get-platform', this.handleGetPlatform.bind(this));
    ipcMain.handle('system:get-bubble-position', this.handleGetBubblePosition.bind(this));
    ipcMain.handle('system:get-display-info', this.handleGetDisplayInfo.bind(this));

    ipcMain.handle('python:get-status', this.handleGetPythonStatus.bind(this));
    ipcMain.handle('python:get-state', this.handleGetPythonState.bind(this));
    ipcMain.handle('python:restart', this.handleRestartPython.bind(this));

    ipcMain.on('debug:positions', this.handleDebugPositions.bind(this));

    if (process.env.NODE_ENV === 'development') {
      ipcMain.handle('dev:reload-bubble', this.handleReloadBubble.bind(this));
      ipcMain.handle('dev:toggle-devtools', this.handleToggleDevTools.bind(this));
    }

    ipcMain.on('debug:log', this.handleDebugLog.bind(this));
    ipcMain.handle('debug:send-log', this.handleSendDebugLog.bind(this));
    ipcMain.handle('debug:print', this.handlePrint.bind(this));

    ipcMain.handle('is-popup-visible', async () => {
      return this.windowManager?.isPopupVisible() ?? false;
    });

    ipcMain.handle('end-drag', this.handleDragEnd.bind(this));

    ipcMain.handle('get-initial-popup-state', async () => {
      return this.windowManager?.getInitialPopupState() ?? {};
    });

    ipcMain.handle('window:is-standalone', (event) => {
      const webContents = event.sender;
      const standalone = this.windowManager.getStandaloneWindow();
      
      if (standalone && !standalone.isDestroyed()) {
        return webContents === standalone.webContents;
      }
      
      return false;
    });
  }

  setupAppHandlers() {
    ipcMain.handle('app:get-config', this.handleGetConfig.bind(this));
    ipcMain.handle('app:quit', this.handleQuit.bind(this));
  }

  setupSystemHandlers() {
    ipcMain.handle('system:get-displays', this.handleGetDisplays.bind(this));
    ipcMain.handle('system:get-platform', this.handleGetPlatform.bind(this));
  }

  setupDebugHandlers() {
    ipcMain.on('debug:positions', this.handleDebugPositions.bind(this));
    ipcMain.on('debug:log', this.handleDebugLog.bind(this));
    ipcMain.handle('debug:send-log', this.handleSendDebugLog.bind(this));
  }

  async handleSpawnPopup(
    _event,
    options
  ) {
    try {
      if (!this.isValidNumber(options?.x) || !this.isValidNumber(options?.y) ||
          !this.isValidNumber(options?.width) || !this.isValidNumber(options?.height)) {
        throw new Error('Invalid spawn options', 'INVALID_ARGUMENTS');
      }
      await this.windowManager.spawnPopupAt(options);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to spawn popup:', error);
      return { success: false, error: message };
    }
  }

  async handleSetSize(
    _event,
    width,
    height
  ) {
    try {
      if (!this.isValidNumber(width) || !this.isValidNumber(height)) {
        throw new Error('Invalid size arguments', 'INVALID_ARGUMENTS');
      }
      this.windowManager.setPopupSize(width, height);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to set popup size:', error);
      return { success: false, error: message };
    }
  }

  async handleGetPopupSize(_event) {
    try {
      console.log('[IPCManager] Handling getPopupSize...');
      const size = this.windowManager.getPopupWindowSize();
      if (!size) {
        console.error('[IPCManager] getPopupWindowSize returned null.');
        throw new Error('Popup window not available', 'WINDOW_NOT_AVAILABLE');
      }
      return { success: true, size };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get popup size:', error);
      return { success: false, error: message };
    }
  }

  placeBubbleFromBoundingBox(
    box,
    click
  ) {
    try {
      this.windowManager.placeBubbleByBoundingBox(box, click);
    } catch (e) {
    }
  }

  async handleOpenMain(_event) {
    try {
      await this.windowManager.togglePopup();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to open main window:', error);
      return { success: false, error: message };
    }
  }

  async handleOpenStandalone(_event, route) {
    try {
      await this.windowManager.openStandalone(route);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to open standalone window:', error);
      return { success: false, error: message };
    }
  }

  async handleStandaloneMinimize() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
      win.minimize();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  async handleStandaloneMaximizeToggle() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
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

  async handleStandaloneClose() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error('Standalone window not available', 'WINDOW_NOT_AVAILABLE');
      win.close();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  async handleCloseWindow(_event) {
    try {
      this.windowManager.hidePopup();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to close window:', error);
      return { success: false, error: message };
    }
  }

  async handleDragStart(
    _event, 
    screenX, 
    screenY
  ) {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new Error('Invalid drag coordinates', 'INVALID_COORDINATES');
      }

      this.windowManager.startDrag({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to start drag:', error);
      return { success: false, error: message };
    }
  }

  async handleDragMove(
    _event, 
    screenX, 
    screenY
  ) {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new Error('Invalid drag coordinates', 'INVALID_COORDINATES');
      }

      this.windowManager.handleDragMove({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to handle drag move:', error);
      return { success: false, error: message };
    }
  }

  handleDragEnd() {
    try {
      this.windowManager.endDrag();
    } catch (error) {
      console.error('Failed to handle drag end:', error);
    }
  }

  async handleGetConfig(_event) {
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

  async handleQuit(_event) {
    try {
      const { app } = await import('electron');
      app.quit();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to quit app:', error);
      return { success: false, error: message };
    }
  }

  async handleGetDisplays(_event) {
    try {
      const displays = this.positionManager.getAllDisplays();
      return { success: true, displays };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get displays:', error);
      return { success: false, error: message };
    }
  }

  async handleGetPlatform(_event) {
    try {
      return { success: true, platform: process.platform };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get platform:', error);
      return { success: false, error: message };
    }
  }

  async handleGetBubblePosition(_event) {
    try {
      const bubbleWindow = this.windowManager.getBubbleWindow();
      if (!bubbleWindow || bubbleWindow.isDestroyed()) {
        throw new Error('Bubble window not available', 'WINDOW_NOT_AVAILABLE');
      }

      const position = bubbleWindow.getPosition();
      return { success: true, position: { x: position[0], y: position[1] } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get bubble position:', error);
      return { success: false, error: message };
    }
  }

  async handleReloadBubble(_event) {
    try {
      const bubble = this.windowManager.getBubbleWindow();
      if (bubble && !bubble.isDestroyed()) {
        bubble.reload();
        return { success: true };
      } else {
        throw new Error('Bubble window not available', 'WINDOW_NOT_AVAILABLE');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to reload bubble:', error);
      return { success: false, error: message };
    }
  }

  async handleToggleDevTools(
    _event,
    windowType = 'popup'
  ) {
    try {
      const window = windowType === 'bubble' 
        ? this.windowManager.getBubbleWindow()
        : this.windowManager.getPopupWindow();
      
      if (window && !window.isDestroyed()) {
        window.webContents.toggleDevTools();
        return { success: true };
      } else {
        throw new Error(`${windowType} window not available`, 'WINDOW_NOT_AVAILABLE');
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to toggle dev tools:', error);
      return { success: false, error: message };
    }
  }

  handleDebugLog(_event, message, data) {
    if (!true) return;
  }

  async handleSendDebugLog(_event, data) {
    if (!true) return { success: true };
    try {
      return { success: true };
    } catch (error) {
      console.error('Failed to send debug log:', error);
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' };
    }
  }

  async handleGetPythonStatus(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      const status = this.pythonProcessManager.getStatus();
      return { success: true, status };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get Python process status:', error);
      return { success: false, error: message };
    }
  }

  async handleGetPythonState(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      const state = this.pythonProcessManager.getState();
      return { success: true, state };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to get Python process state:', error);
      return { success: false, error: message };
    }
  }

  async handleRestartPython(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error('Python process manager not available', 'MANAGER_NOT_AVAILABLE');
      }

      await this.pythonProcessManager.restart();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to restart Python process:', error);
      return { success: false, error: message };
    }
  }

  isValidNumber(value) {
    return typeof value === 'number' && isFinite(value);
  }

  destroy() {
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

    if (process.env.NODE_ENV === 'development') {
      handlers.push('dev:reload-bubble', 'dev:toggle-devtools');
    }

    handlers.forEach(handler => {
      ipcMain.removeHandler(handler);
    });

    ipcMain.removeAllListeners('debug:positions');
    ipcMain.removeAllListeners('debug:send-log');
  }

  handleDebugPositions(
    _event,
    data
  ) {
    if (!true) return;
    const bubblePos = this.windowManager.getCurrentBubblePosition();
  }

  async handlePrint(_event, data) {
    try {
      console.info(data);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      console.error('Failed to print to terminal:', error);
      return { success: false, error: message };
    }
  }

  handleLog(_event, ...args) {
    console.log('[Renderer]', ...args);
  }

  async handleGetPopupPosition(_event) {
    try {
      const popup = this.windowManager.getPopupWindow();
      if (!popup || popup.isDestroyed()) {
        throw new Error('Popup window not available');
      }
      const [x, y] = popup.getPosition();
      return { success: true, position: { x, y } };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }

  async handleGetDisplayInfo(_event, position) {
    try {
      const display = this.positionManager.getDisplayAtPosition(position);
      return { success: true, display };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return { success: false, error: message };
    }
  }
}
