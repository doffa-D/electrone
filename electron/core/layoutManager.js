import { BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
import Store from 'electron-store';
import { getBubblePositionFromMouse, clampToVirtualDesktop } from './positionManager.js';
import { applyAdaptiveZoom, applyBubbleZoom } from './zoomManager.js';
import * as debugManager from './debugManager.js';
import { BUBBLE_SIZE } from './constants.js';

const store = new Store();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let bubbleWindow;
let contentWindow; // Single window for both bubble and content
let dragState = {
    isActive: false,
    startMouse: { x: 0, y: 0 },
    startWindow: { x: 0, y: 0 },
};

// Consolidated state
let bubbleState = {
    position: { x: 100, y: 100 },
    size: BUBBLE_SIZE,
    visible: true,
};

// Create single window containing bubble and content
export function createWindow() {
    const lastPosition = store.get('bubble-position');
    const display = lastPosition ? screen.getDisplayNearestPoint(lastPosition) : screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const scaleFactor = display.scaleFactor || 1;
    const bubblePhysicalSize = Math.round(BUBBLE_SIZE * scaleFactor);

    const initialX = lastPosition ? lastPosition.x : bounds.x + bounds.width - (bubblePhysicalSize + 20);
    const initialY = lastPosition ? lastPosition.y : bounds.y + bounds.height - (bubblePhysicalSize + 20);

    // Update consolidated state
    bubbleState.position = { x: initialX, y: initialY };
    bubbleState.size = BUBBLE_SIZE;
    bubbleState.visible = true;

    bubbleWindow = new BrowserWindow({
        width: bubblePhysicalSize,
        height: bubblePhysicalSize,
        x: initialX,
        y: initialY,
        frame: true,
        alwaysOnTop: true,
        transparent: true,
        resizable: false,
        hasShadow: false,
        skipTaskbar: true,
        focusable: false,
        type: process.platform === 'darwin' ? 'panel' : 'toolbar',
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            preload: path.join(__dirname, '../preload.js'),
        }
    });

    // Set "always on top" to float over taskbar
    bubbleWindow.setAlwaysOnTop(true, 'screen-saver');

    // Load the unified window from Vite dev server or built dist
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
        bubbleWindow.loadURL(`${devServerUrl}/#/floating`);
        // Open devtools in development
        bubbleWindow.webContents.once('dom-ready', () => {
            bubbleWindow.webContents.openDevTools({ mode: 'detach' });
        });
    } else {
        // Handle production loading
        bubbleWindow.loadFile(path.join(__dirname, '../../dist/index.html'), { hash: 'floating' });
    }
    
    applyBubbleZoom(bubbleWindow);
    bubbleWindow.on('move', () => {
        applyBubbleZoom(bubbleWindow);
        const bounds = bubbleWindow.getBounds();
        // Update consolidated state
        bubbleState.position = { x: bounds.x, y: bounds.y };
        debugManager.updateBubblePosition(bounds.x, bounds.y, BUBBLE_SIZE);
        // Emit unified layout state change
        emitLayoutStateChange();
    });

    // Send initial position to debug overlay
    setTimeout(() => {
        const bounds = bubbleWindow.getBounds();
        bubbleState.position = { x: bounds.x, y: bounds.y };
        debugManager.updateBubblePosition(bounds.x, bounds.y, BUBBLE_SIZE);
        emitLayoutStateChange();
    }, 100);
    
    // Prevent bubble from being closed accidentally
    bubbleWindow.on('close', (event) => {
        event.preventDefault();
        bubbleWindow.hide();
        bubbleState.visible = false;
        emitLayoutStateChange();
    });

    bubbleWindow.on('show', () => {
        bubbleState.visible = true;
        emitLayoutStateChange();
    });

    contentWindow = bubbleWindow;
}

// Emit unified layout state change to all windows
function emitLayoutStateChange() {
    BrowserWindow.getAllWindows().forEach(window => {
        if (window && !window.isDestroyed()) {
            window.webContents.send('layout-state-change', {
                mode: 'floating',
                bubblePosition: bubbleState.position,
                popupVisible: false,
                tailPosition: 50,
                timestamp: Date.now()
            });
        }
    });
}

export function getWindow() {
    return bubbleWindow;
}

export function getBubblePosition() {
    return bubbleState.position;
}

export function getBubbleState() {
    return { ...bubbleState };
}

export function isWindowDestroyed() {
    return !bubbleWindow || bubbleWindow.isDestroyed();
}

export function showWindow() {
    if (bubbleWindow) {
        bubbleWindow.show();
        bubbleState.visible = true;
        emitLayoutStateChange();
    }
}

export function hideWindow() {
    if (bubbleWindow) {
        bubbleWindow.hide();
        bubbleState.visible = false;
        emitLayoutStateChange();
    }
}

// Initialize unified IPC handlers
export function initializeIPC(mainWindow) {
    // Bubble click handler - toggle popup visibility
    ipcMain.on('bubble-clicked', () => {
        console.log('[LayoutManager] Bubble clicked - toggling popup visibility');
        // In unified window, this will be handled by LayoutContext
        if (contentWindow && !contentWindow.isDestroyed()) {
            contentWindow.webContents.send('toggle-popup-visibility');
        }
    });

    // Handle drag start
    ipcMain.handle('start-drag', (event, pos) => {
        if (!bubbleWindow) return;
        dragState.isActive = true;
        dragState.startMouse = { x: pos.x, y: pos.y };
        dragState.startWindow = bubbleWindow.getBounds();
    });

    // Handle drag move
    ipcMain.handle('drag-move', (event, pos) => {
        if (!bubbleWindow || !dragState.isActive) return;

        const newBubblePosition = getBubblePositionFromMouse(pos);
        bubbleWindow.setPosition(newBubblePosition.x, newBubblePosition.y);
        
        // Update consolidated state
        bubbleState.position = { x: newBubblePosition.x, y: newBubblePosition.y };
        
        // Update debug overlay
        debugManager.updateBubblePosition(newBubblePosition.x, newBubblePosition.y, BUBBLE_SIZE);
        
        // Emit unified layout state change
        emitLayoutStateChange();
    });

    // Handle drag end
    ipcMain.handle('end-drag', () => {
        dragState.isActive = false;
        if (bubbleWindow) {
            const finalPosition = bubbleWindow.getBounds();
            bubbleState.position = { x: finalPosition.x, y: finalPosition.y };
            store.set('bubble-position', { x: finalPosition.x, y: finalPosition.y });
            debugManager.updateBubblePosition(finalPosition.x, finalPosition.y, BUBBLE_SIZE);
            emitLayoutStateChange();
        }
    });

    // Handle window resize from React component
    ipcMain.on('resize-window', (event, { width, height }) => {
        if (bubbleWindow && !bubbleWindow.isDestroyed()) {
            console.log(`[LayoutManager] Resizing window to ${width}x${height}`);
            // Use setContentSize for web content, setSize for full window
            bubbleWindow.setContentSize(width, height, false);
            // Also ensure window stays visible
            const display = screen.getDisplayNearestPoint(bubbleWindow.getBounds());
            const bounds = display.bounds;
            const currentPos = bubbleWindow.getPosition();
            
            // Keep window in bounds
            let newX = currentPos[0];
            let newY = currentPos[1];
            
            if (newX + width > bounds.x + bounds.width) {
                newX = bounds.x + bounds.width - width - 20;
            }
            if (newY + height > bounds.y + bounds.height) {
                newY = bounds.y + bounds.height - height - 20;
            }
            
            bubbleWindow.setPosition(newX, newY);
        }
    });

    // Update layout mode
    ipcMain.on('update-layout-mode', (event, newMode) => {
        console.log(`[LayoutManager] Layout mode changed to: ${newMode}`);
        if (contentWindow && !contentWindow.isDestroyed()) {
            contentWindow.webContents.send('layout-mode-updated', { mode: newMode });
        }
    });

    // Logging
    ipcMain.on('log', (event, message) => {
        console.log('[Renderer]', message);
    });

    // Debug toggle
    ipcMain.on('toggle-debug', () => {
        const isEnabled = debugManager.toggleDebug();
        console.log(`[Debug] Debug overlay ${isEnabled ? 'enabled' : 'disabled'}`);
    });

    // Open main window
    ipcMain.on('open-main-app', () => {
        if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
        }
    });

    console.log('[LayoutManager] IPC handlers initialized');
}
